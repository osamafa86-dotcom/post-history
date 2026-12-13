from fractions import Fraction

import numpy as np
import pytest

av = pytest.importorskip("av")
pytest.importorskip("cv2")

from ai_worker.quality import assess, dhash, jitter_px, read_signals, silences  # noqa: E402
from ai_worker.shots import Shot  # noqa: E402

W, H, FPS, SHOT_S = 320, 180, 24, 3.0
SR = 16000


def _clip(path, plan, silent=(4.0, 6.5)):
    """plan: لكل لقطة (رقم النسيج، الحركة: still أو shake أو pan). الصوت نغمة إلا مدى الصمت."""
    rng = np.random.default_rng(3)
    # نسيج منخفض التردد كالمشاهد الحقيقية: شبكة عشوائية مكبّرة، لا ضوضاء يمحوها الترميز
    grids = [rng.integers(0, 256, ((H + 40) // 20 + 1, (W + 40) // 20 + 1)) for _ in range(4)]
    textures = [np.kron(g, np.ones((20, 20)))[:H + 40, :W + 40].astype(np.uint8) for g in grids]
    textures = [np.stack([t] * 3, axis=-1) for t in textures]
    with av.open(str(path), "w", format="mp4") as c:
        v = c.add_stream("mpeg4", rate=FPS)
        v.width, v.height, v.pix_fmt, v.bit_rate = W, H, "yuv420p", 2_000_000
        v.codec_context.time_base = Fraction(1, 600)
        a = c.add_stream("aac", rate=SR)
        a.layout = "mono"
        n = 0
        for tex, move in plan:
            for k in range(int(SHOT_S * FPS)):
                ox, oy = 20, 20
                if move == "shake":
                    ox, oy = 20 + int(rng.integers(-6, 7)), 20 + int(rng.integers(-6, 7))
                elif move == "pan":
                    ox = 5 + k // 3
                img = textures[tex][oy:oy + H, ox:ox + W]
                f = av.VideoFrame.from_ndarray(np.ascontiguousarray(img), format="rgb24")
                f.pts, f.time_base = round(n * 600 / FPS), Fraction(1, 600)
                c.mux(v.encode(f))
                n += 1
        c.mux(v.encode(None))
        total = len(plan) * SHOT_S
        t = np.arange(int(total * SR)) / SR
        wave = (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
        wave[(t >= silent[0]) & (t < silent[1])] = 0.0
        for i in range(0, len(wave), 1024):
            fr = av.AudioFrame.from_ndarray(wave[None, i:i + 1024], format="flt", layout="mono")
            fr.sample_rate, fr.pts = SR, i
            c.mux(a.encode(fr))
        c.mux(a.encode(None))


def test_silences_need_the_minimum_length():
    levels = [-20.0] * 10 + [-60.0] * 30 + [-20.0] * 5 + [-60.0] * 10
    assert silences(levels, window_s=0.05, min_s=1.0) == [(0.5, 2.0)]


def test_smooth_pan_is_not_shake_but_jitter_is():
    pan = [(0.0, 0.0)] + [(1.0, 0.0)] * 60
    rng = np.random.default_rng(1)
    shake = [(0.0, 0.0)] + [(float(x), float(y)) for x, y in rng.integers(-3, 4, (60, 2))]
    assert jitter_px(pan, 24) < 0.1 and jitter_px(shake, 24) > 1.5


def test_dhash_is_stable_under_small_noise():
    rng = np.random.default_rng(2)
    img = rng.integers(0, 256, (90, 160)).astype(np.float32)
    noisy = np.clip(img + rng.normal(0, 3, img.shape), 0, 255).astype(np.float32)
    assert bin(dhash(img) ^ dhash(noisy)).count("1") <= 24


def test_clip_flags_shake_silence_and_the_repeated_shot(tmp_path):
    path = tmp_path / "q.mp4"
    _clip(path, [(0, "still"), (1, "shake"), (2, "pan"), (0, "still")])
    sig = read_signals(path)
    shots = [Shot(i * SHOT_S, (i + 1) * SHOT_S) for i in range(4)]
    q, quiet, _ = assess(shots, sig, origin_s=sig.times[0])
    assert [s["shaky"] for s in q] == [False, True, False, False]
    assert [s["duplicate_of"] for s in q] == [None, None, None, 0]
    assert len(quiet) == 1 and abs(quiet[0][0] - 4.0) <= 0.15 and abs(quiet[0][1] - 6.5) <= 0.15
    assert q[1]["silent_ratio"] > 0.6 and q[0]["silent_ratio"] == 0.0


def _v2_clip(path, looks, speech):
    """لقطات 3 ث بمظهر معروف (sharp، blur، over، under، black، white)، وصوت: نغمة في المديات `speech` وصمت شبه تام خارجها."""
    import cv2

    rng = np.random.default_rng(5)
    grid = rng.integers(0, 256, (H // 10 + 1, W // 10 + 1))
    sharp = np.kron(grid, np.ones((10, 10)))[:H, :W].astype(np.uint8)
    base = np.stack([sharp] * 3, axis=-1)
    with av.open(str(path), "w", format="mp4") as c:
        v = c.add_stream("mpeg4", rate=FPS)
        # معدل ثابت بقاعدة 1/FPS: بقاعدة 1/600 يظن متحكم المعدل في mpeg4 أن الإطارات 600 في الثانية فيفسد إضاءتها
        v.width, v.height, v.pix_fmt, v.bit_rate = W, H, "yuv420p", 3_000_000
        v.codec_context.time_base = Fraction(1, FPS)
        a = c.add_stream("aac", rate=SR)
        a.layout = "mono"
        n = 0
        for look in looks:
            img = {"sharp": base, "blur": cv2.GaussianBlur(base, (0, 0), 4),
                   "over": np.clip(base.astype(int) // 3 + 200, 0, 255).astype(np.uint8),
                   "under": (base // 8).astype(np.uint8), "black": np.zeros_like(base),
                   "white": np.full_like(base, 255)}[look]
            for _ in range(int(SHOT_S * FPS)):
                f = av.VideoFrame.from_ndarray(np.ascontiguousarray(img), format="rgb24")
                f.pts, f.time_base = n, Fraction(1, FPS)
                c.mux(v.encode(f))
                n += 1
        c.mux(v.encode(None))
        total = len(looks) * SHOT_S
        t = np.arange(int(total * SR)) / SR
        wave = (0.0003 * rng.standard_normal(len(t))).astype(np.float32)
        for s0, s1 in speech:
            m = (t >= s0) & (t < s1)
            wave[m] = (0.25 * np.sin(2 * np.pi * 300 * t[m])).astype(np.float32)
        for i in range(0, len(wave), 1024):
            fr = av.AudioFrame.from_ndarray(wave[None, i:i + 1024], format="flt", layout="mono")
            fr.sample_rate, fr.pts = SR, i
            c.mux(a.encode(fr))
        c.mux(a.encode(None))


def test_v2_flags_blur_exposure_and_measures_audio_level_and_activity(tmp_path):
    path = tmp_path / "v2.mp4"
    looks = ["sharp", "blur", "over", "under", "black", "white"]
    # كلام 0.5–2.6 ث، ثم فجوة 0.5 ث لا تقطع المدى (≤ 0.7)، ثم 3.1–5.0؛ ومدى ثانٍ 9.0–11.0 بعد صمت طويل
    _v2_clip(path, looks, [(0.5, 2.6), (3.1, 5.0), (9.0, 11.0)])
    sig = read_signals(path)
    shots = [Shot(i * SHOT_S, (i + 1) * SHOT_S) for i in range(len(looks))]
    q, quiet, voiced = assess(shots, sig, origin_s=sig.times[0])
    assert [s["exposure"] for s in q] == ["ok", "ok", "over", "under", "black", "white"]
    assert [s["blurry"] for s in q] == [False, True, False, False, False, False]  # judged only where exposure is ok
    assert q[0]["sharpness"] > 3 * q[1]["sharpness"]
    assert q[4]["clip_low"] > 0.9 and q[5]["clip_high"] > 0.9 and 0 <= q[0]["luma_mean"] <= 255
    loud, quiet_shot = q[0]["audio_rms_dbfs"], q[2]["audio_rms_dbfs"]
    assert -20 < loud < -10 and quiet_shot < -60 and q[0]["audio_peak_dbfs"] > -15
    assert len(voiced) == 2, voiced
    (a0, a1, db0), (b0, b1, _) = voiced
    assert abs(a0 - 0.5) <= 0.1 and abs(a1 - 5.0) <= 0.1 and abs(b0 - 9.0) <= 0.1 and abs(b1 - 11.0) <= 0.1
    assert -20 < db0 < -10


def test_activity_rule_floor_gap_and_minimum():
    from ai_worker.quality import activity

    lv = [-70.0] * 20 + [-30.0] * 10 + [-70.0] * 14 + [-30.0] * 10 + [-70.0] * 20 + [-30.0] * 4 + [-70.0] * 30
    # الفجوة 14 × 50 ms = 0.7 ث تُدمج، والمدى الأخير 0.2 ث أقصر من 0.3 فيسقط
    assert activity(lv) == [(1.0, 2.7, -32.3)]  # the merged gap counts in the level
    # تحت −50 dBFS لا يُعد صوتًا منطوقًا مهما ارتفع فوق الأرضية
    assert activity([-90.0] * 20 + [-55.0] * 20) == []
    assert activity([]) == []


def test_clip_without_audio_has_no_activity_and_null_levels(tmp_path):
    path = tmp_path / "mute.mp4"
    with av.open(str(path), "w", format="mp4") as c:
        v = c.add_stream("mpeg4", rate=FPS)
        v.width, v.height, v.pix_fmt = W, H, "yuv420p"
        for i in range(FPS * 2):
            f = av.VideoFrame.from_ndarray(np.full((H, W, 3), 128, np.uint8), format="rgb24")
            f.pts = i
            c.mux(v.encode(f))
        c.mux(v.encode(None))
    sig = read_signals(path)
    q, quiet, voiced = assess([Shot(0.0, 2.0)], sig, origin_s=sig.times[0])
    assert voiced is None and quiet == []
    assert q[0]["audio_rms_dbfs"] is None and q[0]["audio_peak_dbfs"] is None and q[0]["exposure"] == "ok"
