"""قياس تقييم الجودة على مقطع اصطناعي بدقة النسخة الخفيفة، بحقيقة معروفة، ونتيجته بمخطط measurement.json.

    python bench/quality_bench.py make-clip <out.mp4> [shake_px]   # v1: 854×480، 30 إطارًا/ث، دقيقتان، 24 لقطة
    docker run ... ai-worker:runtime ... python /bench/quality_bench.py run /clip/q.mp4 > result.json
    python bench/quality_bench.py make-clip-v2 <out.mp4>           # v2 (ADR 0127): 30 لقطة × 4 ث بمظهر معروف وصوت معروف
    python bench/quality_bench.py run-v2 <out.mp4> > result.json   # الحدة والتعريض ومستوى الصوت والنشاط الصوتي

اللقطات: ثابتة وتحريك ناعم واهتزاز بسعة `shake_px` (بكسل عند 854) وتكرار لقطات سابقة. الصوت نغمة وضجيج خفيف
مع خمسة مقاطع صمت معروفة وفجوة قصيرة (0.5 ث) لا يجب أن تُعد صمتًا.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import platform
import sys
import time
from fractions import Fraction
from pathlib import Path

SECONDS, FPS, SHOT_S, W, H, SR = 120.0, 30, 5.0, 854, 480, 16000
# لكل لقطة: (نسيج، حركة). النسيج المكرر يعني لقطة تكرر سابقة
PLAN = [(0, "still"), (1, "pan"), (2, "shake"), (3, "still"), (4, "pan"), (5, "shake"),
        (6, "still"), (0, "still"), (7, "pan"), (8, "shake"), (9, "still"), (3, "still"),
        (10, "pan"), (11, "shake"), (12, "still"), (13, "pan"), (6, "still"), (14, "shake"),
        (15, "still"), (16, "pan"), (17, "shake"), (9, "still"), (18, "pan"), (19, "still")]
SILENCES = [(7.0, 9.0), (31.0, 32.5), (55.0, 59.0), (80.0, 82.0), (101.0, 103.5)]
SHORT_GAP = (66.0, 66.5)


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def make_clip(out: str, shake_px: str = "4") -> None:
    import av
    import numpy as np

    amp = int(shake_px)
    rng = np.random.default_rng(11)
    pad = 120
    grids = [rng.integers(0, 256, ((H + pad) // 24 + 1, (W + pad) // 24 + 1, 3)) for _ in range(20)]
    tex = [np.kron(g, np.ones((24, 24, 1)))[:H + pad, :W + pad].astype(np.uint8) for g in grids]
    with av.open(out, "w", format="mp4") as c:
        v = c.add_stream("mpeg4", rate=FPS)
        v.width, v.height, v.pix_fmt, v.bit_rate = W, H, "yuv420p", 2_500_000
        v.codec_context.time_base = Fraction(1, 600)
        a = c.add_stream("aac", rate=SR)
        a.layout = "mono"
        n = 0
        for t_i, move in PLAN:
            for k in range(int(SHOT_S * FPS)):
                ox = oy = pad // 2
                if move == "shake":
                    ox += int(rng.integers(-amp, amp + 1))
                    oy += int(rng.integers(-amp, amp + 1))
                elif move == "pan":
                    ox = 10 + k * 2 // 3  # 20 بكسل/ث
                f = av.VideoFrame.from_ndarray(np.ascontiguousarray(tex[t_i][oy:oy + H, ox:ox + W]), format="rgb24")
                f.pts, f.time_base = round(n * 600 / FPS), Fraction(1, 600)
                c.mux(v.encode(f))
                n += 1
        c.mux(v.encode(None))
        t = np.arange(int(SECONDS * SR)) / SR
        wave = (0.2 * np.sin(2 * np.pi * 220 * t) + 0.02 * rng.standard_normal(len(t))).astype(np.float32)
        for a0, a1 in SILENCES + [SHORT_GAP]:
            wave[(t >= a0) & (t < a1)] = 0.0005 * rng.standard_normal(int(((t >= a0) & (t < a1)).sum()))
        for i in range(0, len(wave), 1024):
            fr = av.AudioFrame.from_ndarray(wave[None, i:i + 1024], format="flt", layout="mono")
            fr.sample_rate, fr.pts = SR, i
            c.mux(a.encode(fr))
        c.mux(a.encode(None))


def cgroup_peak_mb() -> float | None:
    for p in ("/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory/memory.max_usage_in_bytes"):
        try:
            return round(int(Path(p).read_text()) / 1048576, 1)
        except (OSError, ValueError):
            continue
    return None


def run(clip: str) -> None:
    from ai_worker.quality import SHAKE_PX, assess, read_signals
    from ai_worker.shots import Shot

    started = now()
    t0 = time.perf_counter()
    sig = read_signals(Path(clip))
    shots = [Shot(i * SHOT_S, (i + 1) * SHOT_S) for i in range(len(PLAN))]  # الحدود معروفة: يُقاس التقييم وحده
    q, quiet, _ = assess(shots, sig, origin_s=sig.times[0])
    took = time.perf_counter() - t0

    moves = [m for _, m in PLAN]
    truth_shaky = [m == "shake" for m in moves]
    got_shaky = [s["shaky"] for s in q]
    seen, truth_dup = {}, []
    for i, (t_i, _) in enumerate(PLAN):
        truth_dup.append(seen.get(t_i))
        seen.setdefault(t_i, i)
    got_dup = [s["duplicate_of"] for s in q]
    matched, errs = 0, []
    for a0, a1 in SILENCES:
        best = min(quiet, key=lambda r: abs(r[0] - a0) + abs(r[1] - a1), default=None)
        if best and abs(best[0] - a0) <= 0.5 and abs(best[1] - a1) <= 0.5:
            matched += 1
            errs += [abs(best[0] - a0) * 1000, abs(best[1] - a1) * 1000]

    def px(kind: str, f) -> float:
        return round(f(s["shake_px"] for s, m in zip(q, moves) if m == kind), 3)

    doc = {
        "schema_version": 1, "tool": "asr-bench", "role": "ai",
        "test_name": f"quality-2min-480p-shake{os.environ.get('BENCH_SHAKE', '4')}px-cpu",
        "started_at": started, "ended_at": now(), "result": "info",
        "device": {"platform": "server", "model": f"{os.environ.get('BENCH_CPU_MODEL', platform.processor())}, "
                                                  f"--cpus {os.environ.get('BENCH_CPUS', '?')}, CPU only",
                   "os_version": platform.platform()},
        "upload_path": "n/a",
        "file": {"duration_s": SECONDS, "codec": f"mpeg4 {W}x{H} {FPS} fps + aac 16 kHz mono (synthetic, like proxy-480p)"},
        "provider": "local: OpenCV phase correlation, dHash, PyAV audio level",
        "cost_usd": 0,
        "metrics": {
            "video_s": SECONDS, "frames": len(sig.times), "assess_s": round(took, 2),
            "rtf_cpu": round(took / SECONDS, 3), "peak_memory_mb": cgroup_peak_mb() or "not measured",
            "shake_amplitude_px_at_854": int(os.environ.get("BENCH_SHAKE", "4")), "shake_threshold_px_at_256": SHAKE_PX,
            "shaky_expected": sum(truth_shaky),
            "shaky_matched": sum(a and b for a, b in zip(truth_shaky, got_shaky)),
            "shaky_false_on_pan": sum(g for g, m in zip(got_shaky, moves) if m == "pan"),
            "shaky_false_on_still": sum(g for g, m in zip(got_shaky, moves) if m == "still"),
            "shake_px_still_max": px("still", max), "shake_px_pan_max": px("pan", max),
            "shake_px_shake_min": px("shake", min),
            "duplicates_expected": sum(d is not None for d in truth_dup),
            "duplicates_matched": sum(t is not None and t == g for t, g in zip(truth_dup, got_dup)),
            "duplicates_spurious": sum(t is None and g is not None for t, g in zip(truth_dup, got_dup)),
            "silences_expected": len(SILENCES), "silences_matched": matched,
            "silences_spurious": len(quiet) - matched,
            "silence_edge_error_ms_max": round(max(errs), 1) if errs else "none matched",
            "network": "none (docker --network none)",
        },
        "notes": ("Synthetic 2-minute clip, 24 known 5 s shots (11 still, 7 smooth pan at 20 px/s, 6 shaky), random "
                  "per-frame shake of the given amplitude, 4 shots repeating earlier ones, 5 known silences of 1.5-4 s "
                  "and one 0.5 s gap that must not count. Shot bounds are given, so this measures the assessment alone. "
                  "Real footage (walking, zoom, low light, wind noise) not measured."),
    }
    print(json.dumps(doc, ensure_ascii=False, indent=2))


# ---------- v2 (ملحق ADR 0065، 2026-12-12) ----------
# لكل لقطة 4 ث: (نسيج، مظهر). المظاهر: sharp حاد، low حاد بتباين 0.35، pan تحريك ناعم، soft ضبابية خفيفة (سيغما 3 عند 854)
# لا يجب أن تُعلَّم، blur ضبابية قوية (سيغما 6) يجب أن تُعلَّم، over وunder وblack وwhite.
V2_SHOT_S = 4.0
V2_PLAN = [(0, "sharp"), (1, "blur"), (2, "over"), (3, "sharp"), (4, "under"), (5, "low"), (6, "black"), (7, "sharp"),
           (8, "soft"), (9, "white"), (10, "pan"), (11, "blur"), (12, "sharp"), (13, "over"), (14, "low"),
           (15, "under"), (16, "sharp"), (17, "blur"), (18, "soft"), (19, "sharp"), (0, "black"), (1, "over"),
           (2, "low"), (3, "under"), (4, "sharp"), (5, "white"), (6, "pan"), (7, "sharp"), (8, "sharp"), (9, "sharp")]
V2_EXPECT = {"sharp": "ok", "low": "ok", "pan": "ok", "soft": "ok", "blur": "ok", "over": "over", "under": "under",
             "black": "black", "white": "white"}
# كلام اصطناعي: نغمة 220 Hz معدّلة 4 Hz (مقاطع)، بمستويين، وفجوات 0.3 ث داخل المدى تُدمج، وفجوات ≥ 1.5 ث تفصل؛ وضجيج
# خلفية −60 dBFS في كل المقطع
V2_BURSTS = [(1.0, 6.0, -18), (8.0, 15.5, -30), (18.0, 21.0, -18), (24.0, 33.0, -24), (36.5, 38.0, -30),
             (41.0, 52.0, -18), (55.0, 58.5, -30), (61.0, 70.0, -24), (74.0, 76.0, -18), (80.0, 92.0, -24),
             (95.0, 99.5, -30), (103.0, 110.0, -18), (113.5, 118.0, -24)]
V2_INNER_GAPS = [(3.0, 3.3), (11.0, 11.3), (27.0, 27.3), (45.0, 45.3), (64.0, 64.3), (85.0, 85.3), (106.0, 106.3)]


def _v2_wave(np, rng):
    t = np.arange(int(SECONDS * SR)) / SR
    wave = (0.001 * rng.standard_normal(len(t))).astype(np.float64)  # −60 dBFS
    for a0, a1, db in V2_BURSTS:
        m = (t >= a0) & (t < a1)
        am = 0.55 + 0.45 * np.sin(2 * np.pi * 4 * t[m])
        tone = np.sin(2 * np.pi * 220 * t[m]) * am
        tone *= 10 ** (db / 20) / np.sqrt(np.mean(tone ** 2))
        wave[m] = tone
    for g0, g1 in V2_INNER_GAPS:
        m = (t >= g0) & (t < g1)
        wave[m] = 0.001 * rng.standard_normal(int(m.sum()))
    return t, wave.astype(np.float32)


def make_clip_v2(out: str) -> None:
    import av
    import cv2
    import numpy as np

    rng = np.random.default_rng(23)
    pad = 120
    grids = [rng.integers(0, 256, ((H + pad) // 24 + 1, (W + pad) // 24 + 1, 3)) for _ in range(20)]
    tex = [np.kron(g, np.ones((24, 24, 1)))[:H + pad, :W + pad].astype(np.uint8) for g in grids]
    with av.open(out, "w", format="mp4") as c:
        v = c.add_stream("mpeg4", rate=FPS)
        v.width, v.height, v.pix_fmt, v.bit_rate = W, H, "yuv420p", 4_000_000
        # قاعدة 1/FPS: بقاعدة أدق يفسد متحكم المعدل في mpeg4 إضاءة الإطارات الثابتة
        v.codec_context.time_base = Fraction(1, FPS)
        a = c.add_stream("aac", rate=SR)
        a.layout = "mono"
        n = 0
        for t_i, look in V2_PLAN:
            for k in range(int(V2_SHOT_S * FPS)):
                ox = oy = pad // 2
                if look == "pan":
                    ox = 10 + k * 2 // 3
                img = tex[t_i][oy:oy + H, ox:ox + W].astype(np.float32)
                if look == "low":
                    img = 128 + (img - 128) * 0.35
                elif look == "soft":
                    img = cv2.GaussianBlur(img, (0, 0), 3)
                elif look == "blur":
                    img = cv2.GaussianBlur(img, (0, 0), 6)
                elif look == "over":
                    img = 190 + img / 4
                elif look == "under":
                    img = img / 8
                elif look == "black":
                    img = np.zeros_like(img)
                elif look == "white":
                    img = np.full_like(img, 255)
                f = av.VideoFrame.from_ndarray(np.ascontiguousarray(np.clip(img, 0, 255).astype(np.uint8)), format="rgb24")
                f.pts, f.time_base = n, Fraction(1, FPS)
                c.mux(v.encode(f))
                n += 1
        c.mux(v.encode(None))
        _, wave = _v2_wave(np, rng)
        for i in range(0, len(wave), 1024):
            fr = av.AudioFrame.from_ndarray(wave[None, i:i + 1024], format="flt", layout="mono")
            fr.sample_rate, fr.pts = SR, i
            c.mux(a.encode(fr))
        c.mux(a.encode(None))


def peak_rss_mb() -> float | None:
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith("VmHWM:"):
                return round(int(line.split()[1]) / 1024, 1)
    except OSError:
        pass
    return None


def run_v2(clip: str) -> None:
    import numpy as np

    from ai_worker.quality import (ACTIVITY_ABOVE_FLOOR_DB, ACTIVITY_GAP_S, ACTIVITY_MIN_DB, ACTIVITY_MIN_S, BLUR_VAR,
                                   assess, read_signals)
    from ai_worker.shots import Shot

    started = now()
    t0 = time.perf_counter()
    sig = read_signals(Path(clip))
    shots = [Shot(i * V2_SHOT_S, (i + 1) * V2_SHOT_S) for i in range(len(V2_PLAN))]
    q, quiet, voiced = assess(shots, sig, origin_s=sig.times[0])
    took = time.perf_counter() - t0

    looks = [lk for _, lk in V2_PLAN]
    by = lambda lk: [s for s, x in zip(q, looks) if x == lk]  # noqa: E731
    exp_ok = [V2_EXPECT[lk] == s["exposure"] for s, lk in zip(q, looks)]
    clean = [s for s, lk in zip(q, looks) if lk in ("sharp", "low", "pan", "soft")]

    # الحقيقة لمستوى الصوت: من الموجة نفسها قبل الترميز
    _, wave = _v2_wave(np, np.random.default_rng(23))
    rms_err, peak_err = [], []
    for i, s in enumerate(q):
        seg = wave[int(i * V2_SHOT_S * SR):int((i + 1) * V2_SHOT_S * SR)].astype(np.float64)
        rms_err.append(abs(s["audio_rms_dbfs"] - 10 * np.log10(np.mean(seg ** 2))))
        peak_err.append(abs(s["audio_peak_dbfs"] - 20 * np.log10(np.max(np.abs(seg)))))
    expected = [(a0, a1) for a0, a1, _ in V2_BURSTS]
    matched, edge = 0, []
    for a0, a1 in expected:
        best = min(voiced or [], key=lambda r: abs(r[0] - a0) + abs(r[1] - a1), default=None)
        if best and abs(best[0] - a0) <= 0.15 and abs(best[1] - a1) <= 0.15:
            matched += 1
            edge += [abs(best[0] - a0) * 1000, abs(best[1] - a1) * 1000]
    doc = {
        "schema_version": 1, "tool": "asr-bench", "role": "ai",
        "test_name": "quality-v2-synthetic",
        "started_at": started, "ended_at": now(), "result": "info",
        "device": {"platform": "server", "model": f"{os.environ.get('BENCH_CPU_MODEL', platform.processor())}, "
                                                  f"{os.environ.get('BENCH_CPUS', '?')} CPU, CPU only",
                   "os_version": platform.platform()},
        "upload_path": "n/a",
        "file": {"duration_s": SECONDS, "codec": f"mpeg4 {W}x{H} {FPS} fps + aac 16 kHz mono (synthetic, like proxy-480p)"},
        "provider": "local: OpenCV Laplacian variance, luma statistics, PyAV audio level",
        "cost_usd": 0,
        "metrics": {
            "video_s": SECONDS, "frames": len(sig.times), "assess_s": round(took, 2), "rtf_cpu": round(took / SECONDS, 3),
            "peak_rss_mb": peak_rss_mb() or "not measured",
            "blur_threshold_laplacian_var_at_256": BLUR_VAR,
            "blurry_expected": len(by("blur")), "blurry_matched": sum(s["blurry"] for s in by("blur")),
            "blurry_false_on_sharp_low_pan_soft": sum(s["blurry"] for s in clean),
            "blurry_on_badly_exposed": sum(s["blurry"] for s, lk in zip(q, looks) if lk in ("over", "under", "black", "white")),
            "sharpness_sharp_min": round(min(s["sharpness"] for s in by("sharp")), 1),
            "sharpness_low_contrast_min": round(min(s["sharpness"] for s in by("low")), 1),
            "sharpness_pan_min": round(min(s["sharpness"] for s in by("pan")), 1),
            "sharpness_soft_sigma3_range": f"{min(s['sharpness'] for s in by('soft')):.1f}-{max(s['sharpness'] for s in by('soft')):.1f}",
            "sharpness_blur_sigma6_max": round(max(s["sharpness"] for s in by("blur")), 1),
            "exposure_shots": len(q), "exposure_matched": sum(exp_ok),
            "exposure_false_on_ok": sum(s["exposure"] != "ok" for s, lk in zip(q, looks) if V2_EXPECT[lk] == "ok"),
            "exposure_over_matched": sum(s["exposure"] == "over" for s in by("over")),
            "exposure_under_matched": sum(s["exposure"] == "under" for s in by("under")),
            "exposure_black_matched": sum(s["exposure"] == "black" for s in by("black")),
            "exposure_white_matched": sum(s["exposure"] == "white" for s in by("white")),
            "luma_mean_ok_range": f"{min(s['luma_mean'] for s in clean):.0f}-{max(s['luma_mean'] for s in clean):.0f}",
            "audio_rms_error_db_max": round(max(rms_err), 2), "audio_peak_error_db_max": round(max(peak_err), 2),
            "activity_rule": f"floor p10 + {ACTIVITY_ABOVE_FLOOR_DB} dB, >= {ACTIVITY_MIN_DB} dBFS, gaps <= "
                             f"{ACTIVITY_GAP_S} s merged, ranges >= {ACTIVITY_MIN_S} s",
            "activity_expected": len(expected), "activity_matched_within_150ms": matched,
            "activity_spurious": len(voiced or []) - matched,
            "activity_edge_error_ms_max": round(max(edge), 1) if edge else "none matched",
            "activity_inner_gaps_of_300ms_merged": sum(1 for g0, g1 in V2_INNER_GAPS
                                                       if any(a <= g0 and g1 <= b for a, b, _ in voiced or [])),
            "silences_found": len(quiet),
            "network": "none in the measured step",
        },
        "notes": ("Synthetic 2-minute clip, 30 known 4 s shots: 10 sharp block textures, 3 sharp at 0.35 contrast, 2 smooth "
                  "pans, 2 soft (Gaussian sigma 3 at 854 px) that must not be flagged, 3 blurred (sigma 6) that must be, 3 "
                  "over-exposed, 3 under-exposed, 2 black and 2 white. Audio: a -60 dBFS noise floor and 13 known "
                  "speech-like bursts (220 Hz tone modulated at 4 Hz, -18/-24/-30 dBFS) with 7 inner gaps of 0.3 s that "
                  "must merge. Shot bounds are given, so this measures the assessment alone. The thresholds are set on "
                  "these synthetic textures; real footage (low light, fog, night, wind, crowd noise, music) is not "
                  "measured."),
    }
    print(json.dumps(doc, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    if sys.argv[1] == "make-clip":
        make_clip(sys.argv[2], *(sys.argv[3:4]))
    elif sys.argv[1] == "make-clip-v2":
        make_clip_v2(sys.argv[2])
    elif sys.argv[1] == "run-v2":
        run_v2(sys.argv[2])
    else:
        run(sys.argv[2])
