"""قياس المسودة الآلية (ADR 0127) على مقاطع اصطناعية، بالمسار نفسه الذي يسلكه العامل (`media_worker.production
.make_production`): قطع Remotion (المقدّمة والخاتمة والصور) بالمتصفح المثبّت، والجهارة بمرّتين، والرسم الواحد بـ FFmpeg،
والقياس، والغلاف.

لكل حالة (قالب × دقة المصدر): مصدر بعلامات تزامن (`av_sync`: ومضة ونبضة كل ثانيتين) ووسوم كاشفة مزروعة، وEDL اصطناعي
بالشكل الذي يكتبه الخادم (مقاطع متصاعدة بفجوات، وشريط سفلي، وجمل ترجمة محايدة للقصة العمودية، وغلاف)، ونصّ محايد. المقاييس:

- الزمن مقسومًا: القطع (Remotion)، ومرّة القياس الأولى، والترميز، وقياس الناتج، والغلاف؛ والمجموع ونسبته إلى مدة الناتج،
  على مصدر العلامات (صورة سوداء تُرمَّز بلا كلفة) وعلى مصدر مزدحم بالدقة نفسها (`busy__*`: testsrc2 وصوت يشبه الكلام).
- الذاكرة: مجموع RSS لشجرة العمليات (عيّنة كل 200 ms، حدّ أعلى لأن الصفحات المشتركة تُعدّ مرتين)، وأكبر RSS لعملية فرعية،
  و`memory.peak` للحاوية حين تكون الحاوية للقياس وحده (`--own-cgroup`). وذروة القرص المؤقت (المصدر والقطع والناتج).
- الذروة بعد الترميز الأول (`true_peak_first_dbtp`) والكسب الذي خفضها إن تجاوزت الحدّ (`true_peak_gain_db`).
- الجهارة المقيسة من الناتج: الذروة ≤ −1 dBTP في كل حالة، والهدف (−14 ± 1 LU) على مصدر يشبه الكلام بالجهارة؛ صوت
  العلامات نبضات قصيرة يغلب فيها حدّ الذروة الهدفَ، فتُسجَّل جهارته ولا يُحكم بها.
- التزامن: كل ومضة في الناتج معها نبضتها ≤ 40 ms. ودقة القص: مواضع الومضات في الناتج كما يحسبها الـ EDL ± إطار.
- اللون `yuv420p` tv BT.709، وعدد الإطارات، وصفر من القيم المزروعة في بايتات الناتج، والغلاف JPEG بلا EXIF.

النتيجة `partial` دائمًا حتى تُقاس في صورة `render` على مواصفة خادم التجربة. داخل صورة `render`:

    docker run --rm --network none -v "$PWD/tools/render-bench:/bench:ro" -v /tmp/pb:/out \\
      -e PYTHONPATH=/app/src:/bench -e MEDIA_SCRATCH_DIR=/out --entrypoint python media-worker:render \\
      /bench/production_bench.py --quick --own-cgroup --out-dir /out
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import tempfile
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import av_sync
from av_sync import MARK_FIRST_S, MARK_PERIOD_S, THRESHOLD_MS, Case, make_source
from media_worker import ffmpeg
from media_worker.circulated import SIZES, output_fps
from media_worker.ffmpeg import FFMPEG, FFPROBE, run
from media_worker.probe import Probe, probe
from media_worker.production import (CRF, PRESET, ProductionJob, ProductionRenderer, TEMPLATES, make_production)

# قيم غير واقعية عمدًا كما في اختبارات العامل
PLANTED = {"com.apple.quicktime.location.ISO6709": "+00.0001+000.0001+000.000/",
           "com.apple.quicktime.make": "BenchMaker", "com.apple.quicktime.model": "BenchPhone 9"}
TITLE = "عنوان تجريبي محايد للمادة يكتبه التحرير ويلتفّ عند حدود الكلمات"
PLACE = "مدينة، محافظة"
CAPTION_LINES = (("جملة تجريبية محايدة", "في سطرين للقياس"), ("جملة تجريبية ثانية",))
FILE_ID = "00000000-0000-4000-8000-000000000002"
# المدد المستهدفة: منتصف مدى كل قالب (التقرير 60–120 ث، والقصة 30–60 ث)
TARGET_MS = {"news_report": 90_000, "vertical_story": 45_000}


@dataclass(frozen=True)
class ProdCase:
    name: str
    template: str
    source: Case
    warning: bool = False


QUICK = (
    ProdCase("news_report-1080p", "news_report", Case("src-1080p30-180", 180, start_offset=1.5)),
    ProdCase("vertical_story-1080p", "vertical_story", Case("src-1080p30-180", 180, start_offset=1.5), warning=True),
)
FULL = QUICK + (
    ProdCase("news_report-2160p", "news_report", Case("src-2160p30-120", 120, size="3840x2160")),
    ProdCase("vertical_story-2160p", "vertical_story", Case("src-2160p30-120", 120, size="3840x2160")),
)


def synthetic_edl(template: str, info: Probe, warning: bool) -> tuple[dict, list[dict]]:
    """EDL بالشكل الذي يكتبه الخادم: مقاطع متناوبة 6 ث (مقتطف) و3.5 ث (تغطية) بفجوات 1.5 ث حتى المدة المستهدفة، وجمل
    ترجمة بزمن الناتج كل 2 ث داخل المقتطفات للقصة العمودية."""
    before = (3000 if warning else 0) + 2000
    body_target = TARGET_MS[template] - before - 2000
    clips, captions, t, at, i = [], [], 500, before, 0
    while True:
        length = 6000 if i % 2 == 0 else 3500
        if t + length > info.duration_ms or at - before + length > body_target:
            break
        clip = {"index": i, "source_file_id": FILE_ID, "in_ms": t, "out_ms": t + length, "at_ms": at,
                "role": "soundbite" if i % 2 == 0 else "b_roll", "reasons": ["chronological"], "shots": [i]}
        if i % 2 == 0:
            clip["speech"] = {"segment_from": i, "word_from": 0, "segment_to": i, "word_to": 9, "words": 10}
        clips.append(clip)
        if template == "vertical_story" and i % 2 == 0:
            for k in range(0, length - 1000, 2000):
                captions.append({"start_ms": at + k + 100, "end_ms": at + min(k + 2000, length - 100),
                                 "lines": list(CAPTION_LINES[(len(captions)) % 2])})
        at += length
        t += length + 1500
        i += 1
    body = at - before
    seq = ([{"kind": "warning_card", "duration_ms": 3000}] if warning else []) + [
        {"kind": "intro", "duration_ms": 2000}, {"kind": "body"}, {"kind": "outro", "duration_ms": 2000}]
    edl = {
        "format_version": 1, "rules_version": "assembly-v1", "status": "draft", "route": "local",
        "template": template, "aspect": TEMPLATES[template], "target_duration_ms": TARGET_MS[template],
        "source_start_pts_us": info.start_pts_us,
        "speech_source": "transcript",
        "inputs": {"source_file_id": FILE_ID, "source_duration_ms": info.duration_ms,
                   "transcript_file_id": "00000000-0000-4000-8000-000000000003", "transcript_sha256": "1" * 64,
                   "shots_file_id": "00000000-0000-4000-8000-000000000004", "shots_sha256": "2" * 64},
        "output": {"duration_ms": before + body + 2000, "body_ms": body, "sequence": seq},
        "clips": clips, "excluded": [],
        "overlays": {"logo": True, "lower_third": {"at_ms": before + 500, "duration_ms": 4000, "title": "from_material",
                                                    "location": True},
                     "captions": {"burned_in": template == "vertical_story",
                                  "source": "transcript" if template == "vertical_story" else None},
                     "warning_card": warning},
        "cover": {"source_file_id": FILE_ID, "at_ms": clips[1]["in_ms"] + 1000 if len(clips) > 1 else 1000,
                  "shot_index": 1, "reasons": ["sharpest_well_exposed"]},
        "finishing": {"loudness_target_lufs": -14, "true_peak_max_dbtp": -1, "color": "normalize_only"},
        "notes": [],
    }
    return edl, captions


def _v(x: float | bool | None) -> float | bool | str:
    return "none" if x is None else x


def true_peak_fields(made) -> dict:
    """الذروة بعد الترميز الأول، والكسب الذي خفضها إن لزم (0 حين لم يلزم). المسلَّم في `true_peak_dbtp`."""
    fix = made.true_peak or {}
    return {"true_peak_first_dbtp": _v(fix.get("first_true_peak_dbtp", made.loudness["true_peak_dbtp"])),
            "true_peak_gain_db": fix.get("gain_db", 0.0)}


def job_for(template: str, edl: dict, captions: list[dict], warning: bool) -> ProductionJob:
    return ProductionJob.from_api({
        "production_id": "00000000-0000-4000-8000-000000000127", "material_id": "00000000-0000-4000-8000-000000000001",
        "source_file_id": FILE_ID, "state": "rendering", "template": template, "aspect": TEMPLATES[template],
        "edl": edl, "title_text": TITLE, "location_text": PLACE, "warning_card": warning, "captions": captions,
        "loudness_target_lufs": -14, "true_peak_max_dbtp": -1})


class SizedRenderer:
    """يغلّف مرسم القطع ليقيس حجم ما رسمه على القرص، دون أن يغيّر ما يُرسل إليه."""

    def __init__(self, inner: ProductionRenderer) -> None:
        self.inner = inner
        self.bytes = 0

    def render(self, spec: dict, workdir: Path, timeout_s: float) -> None:
        self.inner.render(spec, workdir, timeout_s)
        self.bytes = sum(p.stat().st_size for p in workdir.iterdir() if p.suffix in (".mov", ".png"))


class TreeRss:
    """مجموع VmRSS لهذه العملية وكل ذرّيتها، عيّنة كل 200 ms؛ يُبقي الذروة."""

    def __init__(self) -> None:
        self.peak_kb = 0
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    @staticmethod
    def _tree_kb(root: int) -> int:
        parents: dict[int, int] = {}
        rss: dict[int, int] = {}
        for d in Path("/proc").iterdir():
            if not d.name.isdigit():
                continue
            try:
                status = (d / "status").read_text()
            except OSError:
                continue
            pid = int(d.name)
            for line in status.splitlines():
                if line.startswith("PPid:"):
                    parents[pid] = int(line.split()[1])
                elif line.startswith("VmRSS:"):
                    rss[pid] = int(line.split()[1])
        total, todo = 0, [root]
        seen = set()
        while todo:
            p = todo.pop()
            if p in seen:
                continue
            seen.add(p)
            total += rss.get(p, 0)
            todo.extend(c for c, pp in parents.items() if pp == p)
        return total

    def _loop(self) -> None:
        me = os.getpid()
        while not self._stop.wait(0.2):
            self.peak_kb = max(self.peak_kb, self._tree_kb(me))

    def __enter__(self) -> TreeRss:
        self._thread.start()
        return self

    def __exit__(self, *_) -> None:
        self._stop.set()
        self._thread.join(timeout=2)


def build_source(c: ProdCase, work: Path) -> Path:
    raw = work / f"{c.source.name}.raw.mp4"
    if not raw.exists():
        make_source(c.source, raw)
    out = work / f"{c.source.name}.mov"
    if not out.exists():
        args = [FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i", str(raw), "-map", "0",
                "-movflags", "use_metadata_tags"]
        for k, v in PLANTED.items():
            args += ["-metadata", f"{k}={v}"]
        run([*args, "-c", "copy", str(out)], timeout_s=600)
    return out


def busy_source(work: Path, size: str, seconds: int = 90) -> Path:
    """صورة مزدحمة (testsrc2 بجودة عالية، لا إطارات سوداء تُرمَّز بلا كلفة) وصوت يشبه الكلام بالجهارة (ضجيج وردي بتعديل اتساع
    بطيء، نحو −30 LUFS): زمن الرسم والترميز على محتوى يكلّف، وتطبيع الجهارة على غير النبضات."""
    out = work / f"busy-{size}-{seconds}.mov"
    if not out.exists():
        run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
             "-f", "lavfi", "-i", f"testsrc2=size={size}:rate=30:duration={seconds}",
             "-f", "lavfi", "-i", f"anoisesrc=color=pink:amplitude=0.12:seed=7:duration={seconds}:sample_rate=48000,"
             "volume='0.35+0.65*abs(sin(2*PI*0.7*t))':eval=frame,aformat=channel_layouts=stereo",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
             str(out)], timeout_s=1800)
    return out


def stream_tags(path: Path) -> dict:
    out = run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries",
               "stream=pix_fmt,color_range,color_space,color_primaries,color_transfer,r_frame_rate,nb_frames,profile",
               "-of", "json", str(path)], timeout_s=60)
    return json.loads(out)["streams"][0]


def cgroup_peak_mb() -> float | None:
    for p in ("/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory/memory.max_usage_in_bytes"):
        try:
            return round(int(Path(p).read_text().split()[0]) / 2**20, 1)
        except (OSError, ValueError):
            continue
    return None


def expected_flashes(edl: dict, fps: int) -> list[float]:
    """مواضع الومضات في الناتج كما يحسبها الـ EDL: ومضة المصدر عند s (من بدايته) في مقطع [in، out) تقع عند
    at + (s − in). الومضة التي يقطعها حدّ المقطع (أقل من إطارين قبله) لا تُعدّ."""
    out = []
    for c in edl["clips"]:
        s = MARK_FIRST_S * 1000
        while s < c["out_ms"]:
            if c["in_ms"] <= s and s + 2000 / fps < c["out_ms"]:
                out.append((c["at_ms"] + s - c["in_ms"]) / 1000)
            s += MARK_PERIOD_S * 1000
    return out


def measure(c: ProdCase, renderer: ProductionRenderer, work: Path) -> dict:
    src = build_source(c, work)
    info = probe(src)
    edl, captions = synthetic_edl(c.template, info, c.warning)
    job = job_for(c.template, edl, captions, c.warning)
    sized = SizedRenderer(renderer)
    case_dir = work / f"job-{c.name}"
    case_dir.mkdir(exist_ok=True)
    video, cover = case_dir / "out.mp4", case_dir / "cover.jpg"
    t0 = time.perf_counter()
    with TreeRss() as rss:
        made = make_production(src, video, cover, info, job, sized, case_dir)  # type: ignore[arg-type]
    total = time.perf_counter() - t0
    fps = output_fps(info)
    tags = stream_tags(video)
    W, H = SIZES[TEMPLATES[c.template]]
    seconds = made.video.duration_ms / 1000
    expected_frames = round(edl["output"]["duration_ms"] * fps / 1000)
    blob = video.read_bytes()
    jpg = cover.read_bytes() if cover.exists() else b""
    loud = made.loudness
    r: dict = dict(made.timings)
    r.update(true_peak_fields(made))
    r.update({
        "total_s": round(total, 2),
        "total_to_output_duration": round(total / seconds, 3),
        "source_s": round(info.duration_ms / 1000, 1),
        "source_size": f"{info.width}x{info.height}",
        "output_duration_ms": made.video.duration_ms,
        "edl_duration_ms": edl["output"]["duration_ms"],
        "clips": len(edl["clips"]),
        "captions": len(captions),
        "out_fps": fps,
        "out_mbps": round(len(blob) * 8 / seconds / 1e6, 2),
        "out_size_mb": round(len(blob) / 1e6, 1),
        "pieces_mb": round(sized.bytes / 1e6, 1),
        "scratch_peak_mb": round((src.stat().st_size + sized.bytes + len(blob) + len(jpg)) / 1e6, 1),
        "tree_rss_peak_mb": round(rss.peak_kb / 1024, 1),
        # الصمت null في العقد؛ المخطط هنا أرقام ونصوص وحدها
        "integrated_lufs": _v(loud["integrated_lufs"]),
        "true_peak_dbtp": _v(loud["true_peak_dbtp"]),
        "loudness_range_lu": _v(loud["loudness_range_lu"]),
        "normalized": loud["normalized"],
        # صوت العلامات نبضات 20 ms وحدها: حدّ الذروة يغلب الهدف فيها، فالحكم عليها بالذروة وحدها، وعلى الهدف بالمصدر
        # الذي يشبه الكلام (`busy__*`)
        "true_peak_ok": loud["true_peak_dbtp"] is not None and loud["true_peak_dbtp"] <= -1,
        "colour_ok": (tags.get("pix_fmt"), tags.get("color_range"), tags.get("color_space"),
                      tags.get("color_primaries"), tags.get("color_transfer")) == ("yuv420p", "tv", "bt709", "bt709",
                                                                                   "bt709"),
        "profile": tags.get("profile"),
        "size_ok": (made.video.width, made.video.height) == (W, H),
        "frames": made.video.frame_count,
        "frames_ok": made.video.frame_count == expected_frames and tags.get("r_frame_rate") == f"{fps}/1",
        "planted_values_found": sum(v.encode() in blob for v in PLANTED.values()),
        "cover_ok": made.cover == (W, H) and jpg[:2] == b"\xff\xd8" and b"Exif" not in jpg,
    })
    flashes, beeps = av_sync.detect_marks(video, seconds * 10 + 120)
    body0 = (5000 if c.warning else 2000) / 1000
    body1 = body0 + edl["output"]["body_ms"] / 1000
    flashes = [f for f in flashes if body0 <= f < body1]
    pairs = av_sync._pairs(flashes, beeps)
    want = expected_flashes(edl, fps)
    r["marks"] = len(pairs)
    r["marks_expected"] = len(want)
    # بلا علامة مقروءة لا رقم (القيم في المخطط أرقام أو نصوص، ولا NaN في JSON)
    offsets = [abs(a - v) * 1000 for v, a in pairs]
    r["av_offset_ms_max"] = round(max(offsets), 1) if offsets else "none"
    cut = [min(abs(f - w) for f in flashes) * 1000 for w in want] if flashes else []
    r["cut_error_ms_max"] = round(max(cut), 1) if cut else "none"
    r["cut_ok"] = bool(cut) and max(cut) <= 1000 / fps + 2 and len(flashes) == len(want)
    r["pass"] = (r["colour_ok"] and r["size_ok"] and r["frames_ok"] and r["planted_values_found"] == 0
                 and r["cover_ok"] and r["true_peak_ok"] and r["cut_ok"] and r["marks"] == len(want)
                 and bool(offsets) and max(offsets) <= THRESHOLD_MS)
    for p in (video, cover):
        p.unlink(missing_ok=True)
    return r


def measure_busy(renderer: ProductionRenderer, work: Path, c: ProdCase) -> dict:
    """القالب نفسه على المصدر المزدحم بدقة الحالة: الزمن مقسومًا ومعدل الناتج والذاكرة، والجهارة مقابل الهدف."""
    src = busy_source(work, c.source.size)
    info = probe(src)
    edl, captions = synthetic_edl(c.template, info, c.warning)
    d = work / f"job-busy-{c.name}"
    d.mkdir(exist_ok=True)
    t0 = time.perf_counter()
    with TreeRss() as rss:
        made = make_production(src, d / "out.mp4", d / "cover.jpg", info, job_for(c.template, edl, captions, c.warning),
                               renderer, d)
    total = time.perf_counter() - t0
    seconds = made.video.duration_ms / 1000
    size = (d / "out.mp4").stat().st_size
    loud = made.loudness
    (d / "out.mp4").unlink(missing_ok=True)
    (d / "cover.jpg").unlink(missing_ok=True)
    i, tp = loud["integrated_lufs"], loud["true_peak_dbtp"]
    ok = loud["normalized"] and i is not None and tp is not None and abs(i + 14) <= 1 and tp <= -1
    return {**made.timings, **true_peak_fields(made), "total_s": round(total, 2),
            "total_to_output_duration": round(total / seconds, 3),
            "source_s": round(info.duration_ms / 1000, 1), "output_duration_ms": made.video.duration_ms,
            "out_mbps": round(size * 8 / seconds / 1e6, 2), "tree_rss_peak_mb": round(rss.peak_kb / 1024, 1),
            **{k: _v(v) for k, v in loud.items()}, "loudness_ok": ok}


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--quick", action="store_true", help="حالتا 1080p وحدهما (CI)")
    ap.add_argument("--cases", nargs="*")
    ap.add_argument("--date", default=datetime.now(timezone.utc).strftime("%Y-%m-%d"))
    ap.add_argument("--env-label", default="")
    ap.add_argument("--own-cgroup", action="store_true", help="الحاوية للقياس وحده، فـ memory.peak ذروته")
    ap.add_argument("--notes", default="")
    ap.add_argument("--strict", action="store_true", help="يخرج بغير الصفر إن فشل فحص صحة (لا الزمن)")
    args = ap.parse_args()
    cases = [c for c in (QUICK if args.quick else FULL) if not args.cases or c.name in args.cases]
    renderer = ProductionRenderer.from_env(dict(os.environ))
    if missing := renderer.missing():
        raise SystemExit(f"render image incomplete: {', '.join(missing)}")
    common = {"ffmpeg_version": ffmpeg.version(), "threshold_ms": THRESHOLD_MS, "x264_preset": PRESET, "x264_crf": CRF,
              "render_concurrency": renderer.concurrency or "remotion-default", "remotion_version": "4.0.537"}
    passes = []
    args.out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=os.environ.get("MEDIA_SCRATCH_DIR")) as tmp:
        work = Path(tmp)
        for c in cases:
            started = now()
            r = measure(c, renderer, work)
            for k, v in measure_busy(renderer, work, c).items():
                r[f"busy__{k}"] = v
            r["pass"] = r["pass"] and r["busy__loudness_ok"]
            passes.append(r["pass"])
            print(json.dumps({"case": c.name, **r}, ensure_ascii=False), flush=True)
            # اسم الملف `<YYYY-MM-DD>-<slug>.json` بحروف صغيرة وأرقام وشرطات (tools/acceptance/validate-results.mjs)
            slug = c.name.replace("_", "-")
            metrics = {**common, **r, "max_child_rss_mb": round(
                resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024, 1)}
            if args.own_cgroup and (peak := cgroup_peak_mb()) is not None:
                metrics["container_memory_peak_mb"] = peak
            out = {
                "schema_version": 1, "tool": "render-bench", "role": "media", "test_name": f"production-{slug}",
                "started_at": started, "ended_at": now(),
                # partial حتى يُقاس في صورة render على مواصفة خادم التجربة، أيًّا كانت نتيجة هذه البيئة
                "result": "partial",
                "device": {"platform": "server", "model": f"{os.cpu_count()} vCPU {args.env_label}".strip()},
                "upload_path": "n/a",
                "metrics": metrics,
                "notes": ("مقطع اصطناعي بعلامات تزامن ووسوم مزروعة، وEDL اصطناعي بشكل الخادم، ونصّ محايد، عبر "
                          "make_production نفسه (قطع Remotion ثم الجهارة بمرّتين ثم رسم FFmpeg الواحد ثم الغلاف). "
                          "partial حتى القياس في صورة render على مواصفة خادم التجربة. الأمر: "
                          "python tools/render-bench/production_bench.py. " + args.notes).strip(),
            }
            (args.out_dir / f"{args.date}-production-{slug}.json").write_text(
                json.dumps(out, ensure_ascii=False, indent=2) + "\n")
    if args.strict and not all(passes):
        raise SystemExit("a correctness check failed")


if __name__ == "__main__":
    main()
