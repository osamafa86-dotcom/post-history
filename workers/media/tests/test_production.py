"""المسودة الآلية (ADR 0127): من الـ EDL إلى خطة الرسم، والرسم والجهارة والغلاف بـ FFmpeg فوق قطع بديلة، ومهمة الطابور."""

from __future__ import annotations

import copy
import hashlib
import re
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from conftest import LEAKY_TAGS
from fakes import FakeApi, FakeStorage
from media_worker.api import ApiConflict, FileRef, Session
from media_worker.circulated import OverlayError, TitleOverflow
from media_worker.ffmpeg import FFMPEG, FFPROBE, run
from media_worker.jobs import Buckets, Jobs, ScratchFull, production_keys
from media_worker.probe import Probe, probe
from media_worker import jobs as jobs_mod, production as production_mod
from media_worker.production import (EdlMismatch, ProductionJob, ProductionRenderer, TruePeakOverCeiling,
                                     caption_track, compose_graph, existing_loudness, geometry, make_production,
                                     parse_ebur128, parse_loudnorm, pieces_spec, plan_production, stills_and_pieces)
from media_worker.render import Segment
from media_worker.service import Service

MID = "4a000000-0000-4000-8000-000000000127"
PID = "9d000000-0000-4000-8000-000000000127"
TITLE = "عنوان تجريبي محايد للمادة"
FAKE = ProductionRenderer(node=sys.executable, script=Path(__file__).with_name("fake_production.py"),
                          bundle=Path("/nonexistent-bundle"), browser=Path("/nonexistent-browser"))
# العلامات كما في tools/render-bench/av_sync.py: ومضة بيضاء ونبضة 1 kHz معًا كل ثانيتين من الثانية الأولى
MARK_FIRST_S, MARK_PERIOD_S = 1, 2


def _probe(**over) -> Probe:
    base = dict(duration_ms=14_000, start_pts_us=1_500_000, container="mov", video_codec="h264", audio_codec="aac",
                width=1280, height=720, frame_rate=30.0, avg_frame_rate=30.0, vfr=False, frame_count=420,
                max_frame_gap_ms=33.4, has_gaps=False, rotation=0, hdr=False, bit_depth=8, audio_sample_rate=48000,
                audio_channels=2)
    return Probe(**{**base, **over})


def _edl(template: str = "vertical_story", warning: bool = False, speech: str = "transcript",
         clips: tuple[tuple[int, int], ...] = ((1500, 5500), (6500, 10500)), start_pts_us: int = 1_500_000) -> dict:
    aspect = "vertical" if template == "vertical_story" else "horizontal"
    before = (3000 if warning else 0) + 2000
    out, at = [], before
    for i, (a, b) in enumerate(clips):
        clip = {"index": i, "source_file_id": FakeApi.FILE_ID, "in_ms": a, "out_ms": b, "at_ms": at,
                "role": "soundbite" if i == 0 else "b_roll", "reasons": ["chronological"], "shots": [i]}
        if i == 0 and speech == "transcript":
            clip["speech"] = {"segment_from": 0, "word_from": 0, "segment_to": 1, "word_to": 3, "words": 9}
        out.append(clip)
        at += b - a
    body = at - before
    seq = ([{"kind": "warning_card", "duration_ms": 3000}] if warning else []) + [
        {"kind": "intro", "duration_ms": 2000}, {"kind": "body"}, {"kind": "outro", "duration_ms": 2000}]
    return {
        "format_version": 1, "rules_version": "assembly-v1", "status": "draft", "route": "local",
        "template": template, "aspect": aspect, "target_duration_ms": 45000 if aspect == "vertical" else 60000,
        "source_start_pts_us": start_pts_us, "speech_source": speech,
        "inputs": {"source_file_id": FakeApi.FILE_ID, "source_duration_ms": 14000,
                   "transcript_file_id": "7a000000-0000-4000-8000-000000000127" if speech == "transcript" else None,
                   "transcript_sha256": "1" * 64 if speech == "transcript" else None,
                   "shots_file_id": "7b000000-0000-4000-8000-000000000127", "shots_sha256": "2" * 64},
        "output": {"duration_ms": before + body + 2000, "body_ms": body, "sequence": seq},
        "clips": out, "excluded": [],
        "overlays": {"logo": True, "lower_third": {"at_ms": before + 500, "duration_ms": 4000, "title": "from_material",
                                                    "location": True},
                     "captions": {"burned_in": template == "vertical_story" and speech == "transcript",
                                  "source": "transcript" if template == "vertical_story" and speech == "transcript"
                                  else None},
                     "warning_card": warning},
        "cover": {"source_file_id": FakeApi.FILE_ID, "at_ms": 7500, "shot_index": 1,
                  "reasons": ["sharpest_well_exposed"]},
        "finishing": {"loudness_target_lufs": -14, "true_peak_max_dbtp": -1, "color": "normalize_only"},
        "notes": [],
    }


def _job(template: str = "vertical_story", warning: bool = False, speech: str = "transcript", **over) -> ProductionJob:
    edl = over.pop("edl", None) or _edl(template, warning, speech)
    before = (3000 if warning else 0) + 2000
    d = dict(production_id=PID, material_id=MID, source_file_id=FakeApi.FILE_ID, state="requested",
             template=template, aspect=edl["aspect"], edl=edl, title_text=TITLE, location_text="مدينة، محافظة",
             warning_card=warning, loudness_target_lufs=-14, true_peak_max_dbtp=-1,
             captions=[{"start_ms": before + 200, "end_ms": before + 2600, "lines": ["جملة أولى", "سطرها الثاني"]},
                       {"start_ms": before + 2600, "end_ms": before + 3800, "lines": ["جملة ثانية"]},
                       {"start_ms": before + 6000, "end_ms": before + 7000, "lines": ["جملة أولى", "سطرها الثاني"]}]
             if template == "vertical_story" else [])
    return ProductionJob.from_api({**d, **over})


# ------------------------------------------------------------------------------------------------------------ الخطة


def test_plan_maps_the_edl_to_absolute_cuts_and_output_frames():
    plan = plan_production(_job(warning=True), _probe())
    # الأزمنة على خط الأصل (صفره start_pts) ← نقاط قص مطلقة بالميكروثانية
    assert plan.segments == (Segment(3_000_000, 7_000_000), Segment(8_000_000, 12_000_000))
    assert plan.sequence == (("warning_card", 90), ("intro", 60), ("body", 240), ("outro", 60))
    assert plan.total_frames == 450 and plan.body_start_ms == 5000
    # الشريط عند body+500 ms لأربع ثوانٍ، بزمن الجسم
    assert (plan.lower_third.first, plan.lower_third.end) == (15, 135)
    assert [(w.first, w.end, lines) for w, lines in plan.captions] == [
        (6, 78, ("جملة أولى", "سطرها الثاني")), (78, 114, ("جملة ثانية",)), (180, 210, ("جملة أولى", "سطرها الثاني"))]
    assert plan.cover_at_ms == 7500 and plan.location and plan.aspect == "vertical"
    assert (plan.loudness_target_lufs, plan.true_peak_max_dbtp) == (-14.0, -1.0)
    # 25 للمصدر 25
    p25 = plan_production(_job(), _probe(avg_frame_rate=25.0, frame_rate=25.0))
    assert p25.fps == 25 and p25.sequence == (("intro", 50), ("body", 200), ("outro", 50))


def test_captions_are_burned_only_into_the_vertical_story_from_the_transcript():
    assert plan_production(_job(speech="audio_energy"), _probe()).captions == ()
    report = _job("news_report")
    assert plan_production(replace(report, captions=_job().captions), _probe()).captions == ()
    # بلا مكان لا كبسولة، ولو طلبها الـ EDL
    assert not plan_production(replace(_job(), location_text=None), _probe()).location


@pytest.mark.parametrize("mutate", [
    lambda e: e["clips"][1].update(at_ms=e["clips"][1]["at_ms"] + 40),  # موضعه في الناتج لا يطابق ما قبله
    lambda e: e["clips"][1].update(in_ms=5000),  # تداخل
    lambda e: e["clips"][1].update(out_ms=16_000),  # بعد نهاية الأصل
    lambda e: e.update(template="news_report"),  # القالب يخالف المهمة
    lambda e: e["output"]["sequence"][0].update(duration_ms=2500),  # مدة قطعة ثابتة لا تعرفها الصورة
    lambda e: e["output"]["sequence"].insert(0, {"kind": "warning_card", "duration_ms": 3000}),  # البطاقة بلا علمها
    lambda e: e.update(clips=[]),
    lambda e: e["clips"][0].update(source_file_id="f0000000-0000-4000-8000-000000000999"),  # أصل ثانٍ
    lambda e: e["finishing"].update(color="conservative"),  # تصحيح لون لم يُقس ولا تنفّذه الصورة
])
def test_an_inconsistent_edl_is_not_rendered(mutate):
    edl = _edl()
    mutate(edl)
    with pytest.raises(EdlMismatch):
        plan_production(_job(edl=edl), _probe())


def test_geometry_crops_the_story_from_the_centre_and_fits_the_report():
    story = plan_production(_job(), _probe())
    assert geometry(_probe(width=1920, height=1080), story, "[i]", "[o]") == [
        "[i]crop=606:1080:656:0,scale=1080:1920,setsar=1[o]"]
    # المصدر العمودي المسجَّل بدوران: يُحجَّم وحده
    assert geometry(_probe(width=1920, height=1080, rotation=90), story, "[i]", "[o]") == [
        "[i]scale=1080:1920,setsar=1[o]"]
    # أضيق من 9:16: قصّ الطول
    assert geometry(_probe(width=1080, height=2400), story, "[i]", "[o]")[0].startswith("[i]crop=1080:1920:0:240,")
    report = plan_production(_job("news_report"), _probe())
    assert geometry(_probe(), report, "[i]", "[o]") == ["[i]scale=1920:1080,setsar=1[o]"]
    fill = geometry(_probe(width=1440, height=1080), report, "[i]", "[o]")
    assert fill[0] == "[i]split=2[gbg][gfg]" and "gblur" in fill[1] and fill[-1].endswith("[o]")


def test_graph_normalises_with_the_measured_values_and_keeps_silence_silent():
    plan = plan_production(_job(warning=True), _probe())
    _, rel = pieces_spec(_job(warning=True), plan)
    ins = {"src": 0, "intro": 1, "outro": 2, "logo": 3, "lower": 4, "captions": 5, "warning": 6}
    measured = {"input_i": "-27.61", "input_tp": "-4.47", "input_lra": "6.06", "input_thresh": "-38.20",
                "target_offset": "0.58"}
    g = compose_graph(_probe(), plan, rel, measured, ins)
    assert ("loudnorm=I=-14:TP=-2:LRA=11:measured_I=-27.61:measured_TP=-4.47:measured_LRA=6.06:"
            "measured_thresh=-38.20:offset=0.58:linear=true:print_format=none,aresample=48000") in g
    # تلاشٍ 10 ms عند كل قطع، وطول الجسم بالعيّنات = إطاراته × 1600
    assert "afade=t=in:st=0:d=0.010" in g and "apad=whole_len=384000,atrim=end_sample=384000[abody]" in g
    assert "anullsrc=r=48000:cl=stereo,atrim=end_sample=144000" in g  # البطاقة 90 إطارًا
    assert "[warning_card][intro][body][outro]concat=n=4:v=1:a=0" in g
    assert "[awarning_card][aintro][abody][aoutro]concat=n=4:v=0:a=1[a]" in g
    # الصور RGBA بمصفوفة BT.709 صراحةً، والشريط في نافذته، والترجمة مسار بمعدل الناتج
    assert g.count("scale=out_color_matrix=bt709:out_range=tv") == 4
    # كل صورة تُحوَّل مرة ثم تُكرَّر: الشعار طوال الجسم، والشريط 120 إطارًا بطوابع تبدأ عند نافذته
    assert "format=yuva420p,loop=loop=239:size=1:start=0,setpts=N/30/TB[logo]" in g
    assert "loop=loop=119:size=1:start=0,setpts=N/30/TB+0.500000/TB,fade=t=in:st=0.500000:d=0.300:alpha=1" in g
    assert "format=yuv420p,setsar=1,loop=loop=89:size=1:start=0,setpts=N/30/TB[warning_card]" in g
    assert "[5:v]format=rgba,scale=out_color_matrix=bt709:out_range=tv,format=yuva420p,fps=30:start_time=0" in g
    # بلا قياس (أخفت من الحد): لا تطبيع. وبلا صوت: مسار صامت
    assert "loudnorm" not in compose_graph(_probe(), plan, rel, None, ins)
    silent = compose_graph(_probe(audio_codec=None), plan, rel, None, ins)
    assert "[0:a" not in silent and "anullsrc=r=48000:cl=stereo,atrim=end_sample=384000" in silent
    # خفض الذروة بعد الترميز: كسب ثابت بعد loudnorm وإعادة التشكيل، ومع الجسم غير المطبَّع أيضًا؛ ولا كسب بلا خفض
    assert "aresample=48000,volume=-1.60dB,aformat=" in compose_graph(_probe(), plan, rel, measured, ins, -1.6)
    assert "[c]volume=-0.50dB,aformat=" in compose_graph(_probe(), plan, rel, None, ins, -0.5)
    assert "volume=" not in g


def test_caption_track_fills_gaps_with_the_spacer_and_counts_frames():
    plan = plan_production(_job(), _probe())
    _, rel = pieces_spec(_job(), plan)
    # الجملتان المتطابقتان تُرسمان مرة واحدة
    assert [p.name for p in rel.captions] == ["caption-0000.png", "caption-0001.png", "caption-0000.png"]
    text = caption_track(plan, rel)
    entries = re.findall(r"file '([^']+)'\noption framerate 30\n(?:duration (\S+))?", text)
    assert entries == [("spacer.png", "0.200000"), ("caption-0000.png", "2.400000"), ("caption-0001.png", "1.200000"),
                       ("spacer.png", "2.200000"), ("caption-0000.png", "1.000000"), ("spacer.png", "1.000000"),
                       ("spacer.png", "")]
    assert text.startswith("ffconcat version 1.0\n")


def test_loudness_logs_are_parsed_including_silence():
    log = ('[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "-27.61",\n\t"input_tp" : "-4.47",\n\t"input_lra" : "6.06",\n'
           '\t"input_thresh" : "-38.20",\n\t"output_i" : "-14.10",\n\t"normalization_type" : "dynamic",\n'
           '\t"target_offset" : "0.10"\n}\n')
    assert parse_loudnorm("noise " + log) == {"input_i": "-27.61", "input_tp": "-4.47", "input_lra": "6.06",
                                              "input_thresh": "-38.20", "target_offset": "0.10",
                                              "normalization_type": "dynamic"}
    summary = ("[Parsed_ebur128_0 @ 0x2] Summary:\n\n  Integrated loudness:\n    I:         -14.1 LUFS\n"
               "    Threshold: -24.4 LUFS\n\n  Loudness range:\n    LRA:         5.3 LU\n    Threshold: -34.4 LUFS\n"
               "\n  True peak:\n    Peak:       -1.3 dBFS\n")
    assert parse_ebur128("t: 1 M: -20\n" + summary) == {"integrated_lufs": -14.1, "true_peak_dbtp": -1.3,
                                                         "loudness_range_lu": 5.3}
    silent = summary.replace("-14.1 LUFS", "-70.0 LUFS").replace("-1.3 dBFS", "-inf dBFS").replace("5.3 LU", "0.0 LU")
    # الصمت لا يُقاس: null كما في العقد
    assert parse_ebur128(silent) == {"integrated_lufs": None, "true_peak_dbtp": None, "loudness_range_lu": None}


def test_job_text_never_reaches_repr_or_renderer_errors(tmp_path: Path):
    job = _job()
    assert TITLE not in repr(job) and "جملة" not in repr(job)
    plan = plan_production(replace(job, title_text="CRASH"), _probe())
    with pytest.raises(OverlayError) as err:
        stills_and_pieces(replace(job, title_text="CRASH"), plan, FAKE, tmp_path, 60)
    assert "CRASH" not in str(err.value) and not (tmp_path / "production.json").exists()
    with pytest.raises(TitleOverflow):
        stills_and_pieces(replace(job, title_text="OVERFLOW"), plan, FAKE, tmp_path, 60)


# --------------------------------------------------------------------------------------------- الرسم بـ FFmpeg فعلًا


def _ff(*args: str) -> None:
    run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *args], timeout_s=180)


@pytest.fixture(scope="module")
def marker_clip(tmp_path_factory) -> Path:
    """1280x720 عند 30 لمدة 14 ث، تبدأ عند 1.5 ث، بعلامات تزامن ووسوم كاشفة، وصوت ستيريو."""
    d = tmp_path_factory.mktemp("prod")
    on = f"lt(mod(t-{MARK_FIRST_S}\\,{MARK_PERIOD_S})\\,{{d}})*gte(t\\,{MARK_FIRST_S})"
    video = (f"color=black:s=1280x720:r=30:d=14[b];color=white:s=1280x720:r=30:d=14[w];"
             f"[b][w]overlay=enable='{on.format(d=2 / 30 - 0.001)}'")
    audio = f"aevalsrc='{on.format(d=0.02)}*0.8*sin(2*PI*1000*t)|{on.format(d=0.02)}*0.8*sin(2*PI*1000*t)':s=48000:d=14"
    out = d / "markers.mov"
    args = ["-f", "lavfi", "-i", video, "-f", "lavfi", "-i", audio, "-c:v", "libx264", "-preset", "ultrafast",
            "-pix_fmt", "yuv420p", "-g", "30", "-c:a", "aac", "-b:a", "128k", "-output_ts_offset", "1.5",
            "-movflags", "use_metadata_tags"]
    for k, v in LEAKY_TAGS.items():
        args += ["-metadata", f"{k}={v}"]
    _ff(*args, str(out))
    return out


@pytest.fixture(scope="module")
def speech_clip(tmp_path_factory) -> Path:
    """صوت يشبه الكلام بالجهارة: ضجيج وردي بتعديل اتساع بطيء، عند نحو −30 LUFS، 1280x720 بلا علامات."""
    d = tmp_path_factory.mktemp("prod-speech")
    out = d / "speech.mov"
    _ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=14",
        "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.12:seed=7:duration=14:sample_rate=48000,"
        "volume='0.35+0.65*abs(sin(2*PI*0.7*t))':eval=frame,aformat=channel_layouts=stereo",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", str(out))
    return out


def _streams(path: Path) -> str:
    return run([FFPROBE, "-v", "error", "-show_entries",
                "stream=codec_name,profile,pix_fmt,color_range,color_space,color_primaries,color_transfer,"
                "r_frame_rate,nb_frames,sample_rate,channels", "-of", "compact", str(path)], timeout_s=60).decode()


def _yuv(path: Path, frame: int, x: int, y: int, w: int = 8, h: int = 8) -> tuple[float, float, float]:
    """متوسط Y وU وV الخام (بلا تحويل) لصندوق في إطار، بالنطاق المحدود كما رُمِّز."""
    raw = run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(path), "-vf",
               f"select=eq(n\\,{frame}),crop={w}:{h}:{x}:{y},format=yuv444p", "-frames:v", "1", "-f", "rawvideo", "-"],
              timeout_s=60)
    n = w * h
    return tuple(sum(raw[i * n:(i + 1) * n]) / n for i in range(3))  # type: ignore[return-value]


def _marks(path: Path) -> tuple[list[float], list[float]]:
    """أزمنة الومضات وبدايات النبضات في الناتج (ثوانٍ من بدايته)."""
    log = subprocess.run([FFMPEG, "-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-i", str(path),
                          "-filter_complex", "[0:v]signalstats,metadata=print:key=lavfi.signalstats.YAVG;"
                          "[0:a]silencedetect=noise=-30dB:d=0.3", "-f", "null", "-"],
                         capture_output=True, timeout=180, check=True).stderr.decode()
    video, lit, pts = [], False, None
    for line in log.splitlines():
        if m := re.search(r"pts_time:(\d+(?:\.\d+)?)", line):
            pts = float(m.group(1))
        elif (m := re.search(r"lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)", line)) and pts is not None:
            bright = float(m.group(1)) > 128
            if bright and not lit:
                video.append(pts)
            lit = bright
    audio = [float(m.group(1)) for m in re.finditer(r"silence_end: (\d+(?:\.\d+)?)", log)]
    return video, audio


def test_story_is_frame_exact_in_sync_tagless_bt709_with_its_pieces(marker_clip: Path, tmp_path: Path):
    info = probe(marker_clip)
    job = _job(warning=True)
    video, cover = tmp_path / "vertical_story-vertical.mp4", tmp_path / "cover-vertical.jpg"
    made = make_production(marker_clip, video, cover, info, job, FAKE, tmp_path)
    s = _streams(video)
    assert "codec_name=h264|profile=High|pix_fmt=yuv420p|color_range=tv|color_space=bt709|color_transfer=bt709|" \
           "color_primaries=bt709" in s
    assert "r_frame_rate=30/1|nb_frames=450" in s and "sample_rate=48000|channels=2" in s
    assert (made.video.width, made.video.height, made.video.frame_count) == (1080, 1920, 450)
    assert abs(made.video.duration_ms - 15_000) <= 34
    blob = video.read_bytes()
    for value in [*LEAKY_TAGS.values(), "x264 - core", "Lavf"]:
        assert value.encode() not in blob
    # القطع بترتيبها: البطاقة الصفراء، ثم المقدّمة، ثم الجسم بالشعار، ثم الخاتمة
    assert _yuv(video, 10, 500, 900)[0] > 180  # أصفر معتم: Y عالٍ
    assert abs(_yuv(video, 120, 500, 900)[0] - _yuv(video, 449, 500, 900)[0]) > 3  # المقدّمة غير الخاتمة
    # الشعار الأحمر في الجسم بمصفوفة BT.709 (Y≈63، و601 كان يعطي 81)، والشريط الأخضر في نافذته وحدها
    y, u, v = _yuv(video, 200, 80, 60)
    assert abs(y - 63) <= 4 and v > 225 and u < 115
    assert _yuv(video, 150 + 60, 100, 420)[0] > 140 and _yuv(video, 150 + 200, 100, 420)[0] < 40
    # الترجمة في نوافذها: الجملة الأولى ظاهرة والفجوة بعد الثانية خالية
    assert _yuv(video, 150 + 30, 380, 1030)[1] > 200 and _yuv(video, 150 + 150, 380, 1030)[1] < 140
    # التزامن: كل ومضة معها نبضتها ≤ 40 ms، ومواضعها في الناتج كما في الـ EDL ± إطار
    flashes, beeps = _marks(video)
    # البطاقة الصفراء والخاتمة الفاتحة خارج الجسم (5–13 ث) ليستا ومضتين
    flashes = [f for f in flashes if 5.0 <= f < 13.0]
    expected = [6.5, 8.5, 9.5, 11.5]  # 3 و5 من المقطع [1.5، 5.5)، و7 و9 من [6.5، 10.5)، بعد 5 ث من البطاقة والمقدّمة
    assert len(flashes) == 4 and all(abs(f - e) <= 1 / 30 + 0.002 for f, e in zip(flashes, expected))
    for f in flashes:
        assert min(abs(b - f) for b in beeps) <= 0.040
    # الجهارة مقيسة من الناتج، والغلاف JPEG بلا EXIF بمقاس القالب
    assert made.loudness["normalized"] and made.loudness["true_peak_dbtp"] <= -1.0
    jpg = cover.read_bytes()
    assert made.cover == (1080, 1920) and jpg[:2] == b"\xff\xd8" and b"Exif" not in jpg and b"Lavc" not in jpg
    # طبقة الغلاف الأرجوانية بلونها بعد BT.601 بنطاق كامل (كما تفترض قارئات JPEG)
    rgb = run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(cover), "-vf",
               "crop=8:8:150:650,format=rgb24", "-f", "rawvideo", "-"], timeout_s=60)
    r, g, b = (sum(rgb[i::3]) / 64 for i in range(3))
    assert r > 235 and g < 20 and b > 235
    # الأصل لم يُمس، ومجلد المهمة بلا قطع
    assert probe(marker_clip) == info
    assert not list(tmp_path.glob("*.png")) and not list(tmp_path.glob("*.mov"))


def test_report_is_normalised_to_the_target_and_fits_16x9(speech_clip: Path, tmp_path: Path):
    info = probe(speech_clip)
    job = _job("news_report", edl=_edl("news_report", start_pts_us=info.start_pts_us))
    made = make_production(speech_clip, tmp_path / "r.mp4", tmp_path / "c.jpg", info, job, FAKE, tmp_path)
    assert (made.video.width, made.video.height) == (1920, 1080) and made.video.frame_count == 360
    loud = made.loudness
    assert loud["normalized"] and abs(loud["integrated_lufs"] + 14) <= 1.0 and loud["true_peak_dbtp"] <= -1.0
    assert loud["loudness_range_lu"] >= 0 and made.cover == (1920, 1080)
    # المقيس من ملف مرفوع سابقًا يطابق
    again = existing_loudness(tmp_path / "r.mp4", tmp_path)
    assert again == loud


def test_quiet_or_silent_bodies_are_not_normalised(tmp_path: Path):
    quiet = tmp_path / "quiet.mov"
    _ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=12", "-f", "lavfi",
        "-i", "sine=frequency=300:sample_rate=48000:duration=12,volume=0.02", "-c:v", "libx264",
        "-preset", "ultrafast", "-c:a", "aac", "-ac", "1", str(quiet))
    info = probe(quiet)
    job = _job("news_report", edl=_edl("news_report", start_pts_us=info.start_pts_us))
    made = make_production(quiet, tmp_path / "q.mp4", tmp_path / "q.jpg", info, job, FAKE, tmp_path)
    assert not made.loudness["normalized"] and -70 < made.loudness["integrated_lufs"] < -50
    assert made.video.audio_channels == 1 and made.video.frame_count == 300  # 25 إطارًا/ث
    mute = tmp_path / "mute.mov"
    _ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=12", "-c:v", "libx264", "-preset", "ultrafast",
        str(mute))
    info = probe(mute)
    made = make_production(mute, tmp_path / "m.mp4", tmp_path / "m.jpg", info,
                           _job("news_report", edl=_edl("news_report", start_pts_us=info.start_pts_us)), FAKE,
                           tmp_path)
    assert made.video.audio_codec == "aac" and made.loudness == {
        "integrated_lufs": None, "true_peak_dbtp": None, "loudness_range_lu": None, "normalized": False}


# ذروة حادّة تشبه الكلام بالجهارة: نبضات حنجرية ضيّقة 100 Hz في مقاطع 220 ms، وكلمات بفواصل 400 ms. loudnorm يحدّها عند −2 dBTP
# فلا يمسك حدّه (نحو −1.1)، وترميز AAC يرفعها فوق حدّ الملف المسلَّم (−1)، كما رفع ترميزُ كلام espeak على المعاينة ذروتَه
PEAKY = "0.9*lt(mod(t*100\\,1)\\,0.02)*lt(mod(t\\,0.3)\\,0.22)*lt(mod(t\\,1.6)\\,1.2)"


@pytest.fixture(scope="module")
def peaky_clip(tmp_path_factory) -> Path:
    out = tmp_path_factory.mktemp("prod-peaky") / "peaky.mov"
    _ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=14", "-f", "lavfi",
        "-i", f"aevalsrc='{PEAKY}':s=48000:d=14", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k", "-ac", "1", str(out))
    return out


def test_a_true_peak_over_the_ceiling_after_encoding_is_cut_once_and_never_delivered(peaky_clip: Path,
                                                                                     tmp_path: Path):
    """يعيد إنتاج تجاوز الذروة بعد الترميز، ثم يُخفَض الكسب بالفارق + 0.3 dB ويُعاد الترميز مرة واحدة: الملف المسلَّم ≤ الحدّ،
    والمرسَل قياسه هو، والقياس الأول والكسب في سطر السجل وحده."""
    start = probe(peaky_clip).start_pts_us
    api, storage, jobs = _production_setup(peaky_clip.read_bytes(), tmp_path, start)
    outcome = jobs.handle(_requested())
    m = re.fullmatch(r"production; true_peak first=(-?[\d.]+) ceiling=(-?[\d.]+) gain=(-?[\d.]+)dB "
                     r"final=(-?[\d.]+) lufs=(-?[\d.]+)", outcome)
    assert m, outcome
    first, ceiling, gain, final, lufs = map(float, m.groups())
    # التجاوز أُعيد إنتاجه، والكسب الفارق + 0.3 dB، والملف المسلَّم تحت الحدّ
    assert ceiling == -1.0 and first > ceiling and gain == -round(first - ceiling + 0.3, 2) and final <= ceiling
    (body,) = api.completions
    loud = body["loudness"]
    assert loud["true_peak_dbtp"] == final and loud["integrated_lufs"] == lufs and loud["normalized"]
    # العقد مغلق: القياس الأول لا يدخل الإكمال
    assert set(loud) == {"integrated_lufs", "true_peak_dbtp", "loudness_range_lu", "normalized"}
    # المرفوع هو المقيس: إعادة التسليم تقيسه من التخزين بالقيم نفسها وتعيد تسجيله
    api.production["state"] = "rendering"
    api.completions.clear()
    jobs.production_renderer = replace(FAKE, script=Path("/nonexistent-script"))
    assert jobs.handle(_requested()) == "production-existing"
    assert api.completions[0]["loudness"] == loud


def test_a_true_peak_still_over_the_ceiling_fails_the_draft_without_a_file(speech_clip: Path, tmp_path: Path,
                                                                          monkeypatch):
    info = probe(speech_clip)
    job = _job("news_report", edl=_edl("news_report", start_pts_us=info.start_pts_us))
    calls = []

    def stuck(path: Path, workdir: Path, timeout_s: float = 600) -> dict:
        calls.append(path)
        return {"integrated_lufs": -14.0, "true_peak_dbtp": -0.5, "loudness_range_lu": 3.0}

    monkeypatch.setattr(production_mod, "measure_output", stuck)
    video = tmp_path / "r.mp4"
    with pytest.raises(TruePeakOverCeiling) as err:
        make_production(speech_clip, video, tmp_path / "c.jpg", info, job, FAKE, tmp_path)
    # قياسان وترميزان لا أكثر، والكسب الفارق + 0.3 dB، ولا ملف يبقى للتسليم
    assert len(calls) == 2 and not video.exists()
    assert (err.value.first_dbtp, err.value.final_dbtp, err.value.gain_db) == (-0.5, -0.5, -0.8)
    assert str(err.value) == "true_peak first=-0.50 ceiling=-1.00 gain=-0.80dB final=-0.50"


def test_the_job_fails_render_failed_naming_the_true_peak_and_uploads_nothing(speech_clip: Path, tmp_path: Path,
                                                                             monkeypatch):
    api, storage, jobs = _production_setup(speech_clip.read_bytes(), tmp_path, probe(speech_clip).start_pts_us)

    def over(*_a, **_k):
        raise TruePeakOverCeiling(-0.6, -0.7, -1.0, -0.7)

    monkeypatch.setattr(jobs_mod, "make_production", over)
    outcome = jobs.handle(_requested())
    assert outcome == "production-failed:render_failed; true_peak first=-0.60 ceiling=-1.00 gain=-0.70dB final=-0.70"
    assert api.calls == ["start", "fail:render_failed"] and not api.completions and not storage.puts


def test_an_earlier_upload_over_the_ceiling_is_rendered_again_not_registered(speech_clip: Path, tmp_path: Path,
                                                                             monkeypatch):
    start = probe(speech_clip).start_pts_us
    api, storage, jobs = _production_setup(speech_clip.read_bytes(), tmp_path, start)
    video_key, _ = production_keys(ProductionJob.from_api(api.production))
    storage.objects[("media", video_key)] = speech_clip.read_bytes()  # رُفع قبل ضمان الذروة
    real = production_mod.existing_loudness
    monkeypatch.setattr(jobs_mod, "existing_loudness",
                        lambda p, w: {**real(p, w), "true_peak_dbtp": -0.4})
    assert jobs.handle(_requested()) == "production"
    (body,) = api.completions
    assert body["loudness"]["true_peak_dbtp"] <= -1.0
    assert storage.objects[("media", video_key)] != speech_clip.read_bytes()


# ------------------------------------------------------------------------------------------------------ مهمة الطابور


class ProductionApi(FakeApi):
    def __init__(self, session: Session, production: dict) -> None:
        super().__init__(session)
        self.production = production
        self.calls: list[str] = []
        self.completions: list[dict] = []

    def get_production(self, production_id: str) -> dict:
        assert production_id == self.production["production_id"]
        return copy.deepcopy(self.production)

    def start_production(self, production_id: str) -> None:
        self.calls.append("start")
        if self.production["state"] in ("ready", "failed"):
            raise ApiConflict("409")
        self.production["state"] = "rendering"

    def fail_production(self, production_id: str, reason: str) -> None:
        self.calls.append(f"fail:{reason}")
        if self.production["state"] == "ready":
            raise ApiConflict("409")
        self.production["state"] = "failed"

    def complete_production(self, production_id: str, body: dict) -> dict:
        self.calls.append("complete")
        if self.completions and self.completions[0]["video"]["sha256"] != body["video"]["sha256"]:
            raise ApiConflict("409")
        self.completions.append(body)
        self.production["state"] = "ready"
        return {"file_id": "f1000000-0000-4000-8000-000000000127", "cover_file_id": None}


def _production_setup(data: bytes, tmp_path: Path, start_pts_us: int, **production):
    storage = FakeStorage()
    storage.objects[("uploads", "orig/127")] = data
    edl = _edl("news_report", start_pts_us=start_pts_us)
    api = ProductionApi(Session(id="5e000000-0000-4000-8000-000000000127", material_id=MID, kind="original",
                                state="verified", size_bytes=len(data), storage_key="orig/127",
                                material_has_proxy=True),
                        {"production_id": PID, "material_id": MID, "source_file_id": FakeApi.FILE_ID,
                         "state": "requested", "template": "news_report", "aspect": "horizontal", "edl": edl,
                         "title_text": TITLE, "location_text": None, "warning_card": False, "captions": [],
                         "loudness_target_lufs": -14, "true_peak_max_dbtp": -1, **production})
    api.original = FileRef(file_id=FakeApi.FILE_ID, material_id=MID, storage_key="orig/127", size_bytes=len(data),
                           sha256=hashlib.sha256(data).hexdigest())
    jobs = Jobs(api, storage, Buckets(uploads="uploads", derived="media"), tmp_path, enable_productions=True,
                production_renderer=FAKE)
    jobs.production_scratch_margin = 0  # لا تتبع الاختبارات قرص المضيف؛ الميزانية نفسها في اختبار لاحق
    return api, storage, jobs


def _requested() -> dict:
    return {"type": "production.requested", "aggregate_type": "material",
            "payload": {"material_id": MID, "production_id": PID, "source_file_id": FakeApi.FILE_ID,
                        "trigger": "auto"}}


def test_production_job_starts_builds_and_completes_with_both_files(speech_clip: Path, tmp_path: Path):
    start = probe(speech_clip).start_pts_us
    api, storage, jobs = _production_setup(speech_clip.read_bytes(), tmp_path, start)
    assert jobs.handle(_requested()) == "production"
    assert api.calls == ["start", "complete"]
    (body,) = api.completions
    video_key, cover_key = production_keys(ProductionJob.from_api(api.production))
    prefix = f"derived/{MID}/{FakeApi.FILE_ID}/productions/{PID}/"
    assert (video_key, cover_key) == (prefix + "news_report-horizontal.mp4", prefix + "cover-horizontal.jpg")
    v, c = body["video"], body["cover"]
    assert v["storage_key"] == video_key and v["mime_type"] == "video/mp4"
    assert v["sha256"] == hashlib.sha256(storage.objects[("media", video_key)]).hexdigest()
    assert (v["technical"]["width"], v["technical"]["height"]) == (1920, 1080)
    assert c["storage_key"] == cover_key and c["mime_type"] == "image/jpeg" and c["technical"] == {
        "width": 1920, "height": 1080}
    assert c["sha256"] == hashlib.sha256(storage.objects[("media", cover_key)]).hexdigest()
    assert set(body["loudness"]) == {"integrated_lufs", "true_peak_dbtp", "loudness_range_lu", "normalized"}
    assert not list(tmp_path.glob("job-*"))
    # إعادة التسليم بعد الرفع وقبل الإكمال: يُسجَّل المرفوع كما هو بلا رسم، وجهارته تُقاس منه
    api.production["state"] = "rendering"
    api.completions.clear()
    jobs.production_renderer = replace(FAKE, script=Path("/nonexistent-script"))
    assert jobs.handle(_requested()) == "production-existing"
    again = api.completions[0]
    assert again["video"]["sha256"] == v["sha256"] and again["cover"]["sha256"] == c["sha256"]
    assert again["loudness"] == body["loudness"]


def test_completion_omits_the_cover_when_the_edl_has_none(speech_clip: Path, tmp_path: Path):
    start = probe(speech_clip).start_pts_us
    edl = _edl("news_report", start_pts_us=start)
    edl["cover"] = None
    api, storage, jobs = _production_setup(speech_clip.read_bytes(), tmp_path, start, edl=edl)
    assert jobs.handle(_requested()) == "production"
    (body,) = api.completions
    # `MediaProductionCompletion.cover` يغيب ولا يكون null، ولا غلاف في التخزين
    assert "cover" not in body and not any(k.endswith(".jpg") for _, k in storage.objects)


def test_production_job_codes_its_permanent_failures(speech_clip: Path, tmp_path: Path):
    data = speech_clip.read_bytes()
    start = probe(speech_clip).start_pts_us
    api, _, jobs = _production_setup(data, tmp_path, start, title_text="OVERFLOW")
    assert jobs.handle(_requested()) == "production-failed:title_overflow"
    assert api.calls == ["start", "fail:title_overflow"] and not api.completions
    api, _, jobs = _production_setup(data, tmp_path, start)
    api.original = replace(api.original, sha256="0" * 64)
    assert jobs.handle(_requested()) == "production-failed:source_unavailable"
    # EDL لا يتسق: نهائي render_failed بلا إعادة
    edl = _edl("news_report", start_pts_us=start)
    edl["clips"][1]["at_ms"] += 100
    api, _, jobs = _production_setup(data, tmp_path, start, edl=edl)
    assert jobs.handle(_requested()) == "production-failed:render_failed"
    # قالب لا تعرفه الصورة: قبل الالتقاط
    api, _, jobs = _production_setup(data, tmp_path, start, template="square_teaser")
    assert jobs.handle(_requested()) == "production-failed:render_failed" and api.calls == ["fail:render_failed"]
    # الجاهزة أو الفاشلة تُتجاوز بلا التقاط
    api, _, jobs = _production_setup(data, tmp_path, start, state="ready")
    assert jobs.handle(_requested()) == "production-skip:ready" and api.calls == []
    # ما يبقى بعد المحاولات render_failed، والجاهزة لا يقلبها فشل
    api, _, jobs = _production_setup(data, tmp_path, start)
    assert jobs.report_failure(_requested(), "storage_error") == "reported:failed"
    assert api.calls == ["fail:render_failed"]
    api.production["state"] = "ready"
    assert jobs.report_failure(_requested(), "storage_error") == "already-decided"
    assert Service._not_the_file(_requested()) == "render_failed"


def test_production_job_waits_for_scratch_and_stays_off_behind_the_flag(speech_clip: Path, tmp_path: Path,
                                                                       monkeypatch):
    api, _, jobs = _production_setup(speech_clip.read_bytes(), tmp_path, 0)
    import media_worker.jobs as jobs_mod

    monkeypatch.setattr(jobs_mod.shutil, "disk_usage", lambda _p: type("U", (), {"free": 1024})())
    with pytest.raises(ScratchFull):
        jobs.handle(_requested())
    assert api.calls == []
    jobs.enable_productions = False
    assert jobs.handle(_requested()) == "ignored"


def test_renderer_reads_the_render_image_paths_from_env():
    r = ProductionRenderer.from_env({"MEDIA_RENDER_BUNDLE": "/b", "MEDIA_RENDER_BROWSER": "/c",
                                     "MEDIA_RENDER_CONCURRENCY": "2"})
    assert (r.script, r.bundle, r.browser, r.concurrency) == (Path("/app/render/production.mjs"), Path("/b"),
                                                              Path("/c"), 2)
    assert set(r.missing()) >= {"/app/render/production.mjs", "/b", "/c"}
