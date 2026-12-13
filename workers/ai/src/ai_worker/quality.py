"""تقييم الجودة محليًا على النسخة الخفيفة (الخطة، «نطاق الإصدار الأول»؛ ADR 0065 وملحقه v2 لـ ADR 0127).

- **الاهتزاز:** إزاحة كل إطار عن سابقه بالارتباط الطوري (OpenCV) على إطار رمادي بعرض `ANALYSIS_WIDTH`. الحركة
  المقصودة (تحريك الكاميرا) ناعمة، فيُطرح منها متوسطها المتحرك، ويبقى الاهتزاز: جذر متوسط مربع الباقي بالبكسل لكل لقطة.
- **الصمت:** مستوى الصوت لكل نافذة 50 ms بالـ dBFS. الصمت مدى تحت `SILENCE_DB` لا يقل عن `SILENCE_MIN_S`.
- **التكرار:** بصمة فرق (dHash، 256 بتًا) لإطار وسط كل لقطة. اللقطة مكررة إن قاربت بصمة لقطة قبلها بمسافة
  هامنغ لا تتجاوز `DUP_MAX_BITS`.
- **الحدة (v2):** تباين لابلاسيان على الإطار الرمادي بعرض `ANALYSIS_WIDTH`، والوسيط على إطارات اللقطة. ضبابية تحت
  `BLUR_VAR`، ولا يُحكم بها إلا في لقطة سليمة التعريض: الإضاءة الناقصة تخفض التباين بمربع الكسب، فتصير اللقطة المعتمة
  «ضبابية» أيضًا ويُحسب عليها العيب مرتين.
- **التعريض (v2):** متوسط الإضاءة (8 بت، النطاق الكامل) ونسبة البكسل عند الأسود (≤ `CLIP_LOW_LEVEL`) وعند الأبيض
  (≥ `CLIP_HIGH_LEVEL`)، بوسيط إطارات اللقطة، ثم `ok` أو `under` أو `over` أو `black` أو `white` بالعتبات أدناه.
- **مستوى الصوت (v2):** جذر متوسط المربع وذروة العينات في اللقطة بالـ dBFS؛ `None` حين لا صوت.
- **النشاط الصوتي (v2):** مديات نوافذ 50 ms أعلى من أرضية ضجيج المقطع (المئين العاشر) بـ `ACTIVITY_ABOVE_FLOOR_DB` وليست
  أدنى من `ACTIVITY_MIN_DB`، تُدمج فجواتها حتى `ACTIVITY_GAP_S`، ولا يقل المدى عن `ACTIVITY_MIN_S`. مدخل التجميع الآلي حين
  لا تفريغ (قرار المنسّق، ADR 0127). يغيب حين لا صوت.

الناتج أرقام وحدود فقط، بلا صورة ولا نص، ومسودة يحكم فيها المنتج. العتبات افتراضية، وقيمها المقيسة في ملحقي ADR 0065
(على مقاطع اصطناعية وحدها؛ لم تُقس على لقطات حقيقية).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from .shots import ANALYSIS_WIDTH, Shot

SMOOTH_S = 0.5
SHAKE_PX = 0.5
SILENCE_DB = -45.0
SILENCE_MIN_S = 1.0
WINDOW_S = 0.05
HASH_SIZE = 16  # بصمة 16×16 = 256 بتًا
DUP_MAX_BITS = 24
# v2 (ملحق ADR 0065، 2026-12-12)
BLUR_VAR = 60.0
CLIP_LOW_LEVEL = 8
CLIP_HIGH_LEVEL = 247
BLACK_LUMA, WHITE_LUMA, BLACK_WHITE_CLIP = 16.0, 240.0, 0.9
UNDER_LUMA, UNDER_CLIP = 45.0, 0.5
OVER_LUMA, OVER_CLIP = 210.0, 0.3
ACTIVITY_ABOVE_FLOOR_DB = 12.0
ACTIVITY_MIN_DB = -50.0
ACTIVITY_GAP_S = 0.7
ACTIVITY_MIN_S = 0.3
FLOOR_PERCENTILE = 10
MIN_DB = -180.0  # مستوى الصمت الرقمي (جذر 1e-9)


@dataclass(frozen=True)
class Signals:
    times: list[float]
    motion: list[tuple[float, float]]  # إزاحة كل إطار عن سابقه، والأول (0، 0)
    hashes: list[int]
    silences: list[tuple[float, float]]
    # v2: لكل إطار
    sharpness: list[float] = field(default_factory=list)
    luma: list[float] = field(default_factory=list)
    clip_low: list[float] = field(default_factory=list)
    clip_high: list[float] = field(default_factory=list)
    # v2: لكل نافذة صوت WINDOW_S من audio_start؛ فارغة حين لا صوت (has_audio=False)
    levels: list[float] = field(default_factory=list)
    peaks: list[float] = field(default_factory=list)
    audio_start: float = 0.0
    has_audio: bool = False


def dhash(gray) -> int:
    import cv2

    small = cv2.resize(gray, (HASH_SIZE + 1, HASH_SIZE), interpolation=cv2.INTER_AREA)
    bits = (small[:, 1:] > small[:, :-1]).flatten()
    return int(sum(1 << i for i, b in enumerate(bits) if b))


def silences(levels_db: list[float], window_s: float = WINDOW_S, start_s: float = 0.0,
             threshold_db: float = SILENCE_DB, min_s: float = SILENCE_MIN_S) -> list[tuple[float, float]]:
    out, run_start = [], None
    for i, db in enumerate(levels_db + [0.0]):  # حارس ينهي آخر مدى
        if db < threshold_db and i < len(levels_db):
            run_start = i if run_start is None else run_start
        elif run_start is not None:
            if (i - run_start) * window_s >= min_s:
                out.append((round(start_s + run_start * window_s, 3), round(start_s + i * window_s, 3)))
            run_start = None
    return out


def frame_stats(gray) -> tuple[float, float, float, float]:
    """الحدة (تباين لابلاسيان)، ومتوسط الإضاءة، ونسبتا البكسل عند الأسود والأبيض، لإطار رمادي 8 بت بالنطاق الكامل."""
    import cv2
    import numpy as np

    g = np.asarray(gray, dtype=np.float32)
    lap = float(cv2.Laplacian(g, cv2.CV_32F).var())
    return lap, float(g.mean()), float((g <= CLIP_LOW_LEVEL).mean()), float((g >= CLIP_HIGH_LEVEL).mean())


def exposure(luma: float, low: float, high: float) -> str:
    if luma < BLACK_LUMA and low >= BLACK_WHITE_CLIP:
        return "black"
    if luma > WHITE_LUMA and high >= BLACK_WHITE_CLIP:
        return "white"
    if luma < UNDER_LUMA or low > UNDER_CLIP:
        return "under"
    if luma > OVER_LUMA or high > OVER_CLIP:
        return "over"
    return "ok"


def activity(levels_db: list[float], window_s: float = WINDOW_S, start_s: float = 0.0,
             above_floor_db: float = ACTIVITY_ABOVE_FLOOR_DB, min_db: float = ACTIVITY_MIN_DB,
             gap_s: float = ACTIVITY_GAP_S, min_s: float = ACTIVITY_MIN_S) -> list[tuple[float, float, float]]:
    """مديات الصوت المنطوق من مستويات النوافذ: (البداية، النهاية، جذر متوسط المربع بالـ dBFS)، بثوانٍ من `start_s`."""
    import numpy as np

    if not levels_db:
        return []
    lv = np.asarray(levels_db, dtype=np.float64)
    threshold = max(float(np.percentile(lv, FLOOR_PERCENTILE)) + above_floor_db, min_db)
    loud = lv >= threshold
    # بعدد النوافذ لا بالثواني، فلا تقلب فاصلة عائمة حدًّا (14 × 0.05 ≠ 0.7)
    max_gap, min_len = round(gap_s / window_s), round(min_s / window_s)
    runs: list[list[int]] = []
    for i, on in enumerate(loud):
        if not on:
            continue
        if runs and i - runs[-1][1] - 1 <= max_gap:
            runs[-1][1] = i
        else:
            runs.append([i, i])
    out = []
    for a, b in runs:
        if b - a + 1 < min_len:
            continue
        power = float(np.mean(10 ** (lv[a:b + 1] / 10)))
        out.append((round(start_s + a * window_s, 3), round(start_s + (b + 1) * window_s, 3),
                    round(float(max(MIN_DB, 10 * np.log10(max(power, 1e-18)))), 2)))
    return out


def read_signals(path: Path) -> Signals:
    import av
    import cv2
    import numpy as np

    times, motion, hashes, levels, peaks, audio_start = [], [], [], [], [], None
    sharp, luma, low, high = [], [], [], []
    has_audio = False
    with av.open(str(path), metadata_errors="ignore") as c:
        video = next((s for s in c.streams if s.type == "video"), None)
        if video is not None:
            prev, window = None, None
            for frame in c.decode(video):
                if frame.time is None:
                    continue
                h = max(2, round(frame.height * ANALYSIS_WIDTH / frame.width / 2) * 2)
                gray = frame.reformat(width=ANALYSIS_WIDTH, height=h, format="gray").to_ndarray().astype(np.float32)
                if window is None:
                    window = cv2.createHanningWindow(gray.shape[::-1], cv2.CV_32F)
                # قبل الارتباط الطوري: OpenCV يضرب مدخليه في نافذة هانينغ في مكانهما. البصمة والحركة بعده كما قيستا في
                # v1 (على الإطار المنوفذ)، وقياسات v2 على الإطار كما هو
                st = frame_stats(gray)
                (dx, dy), _ = cv2.phaseCorrelate(prev, gray, window) if prev is not None else ((0.0, 0.0), 0)
                motion.append((float(dx), float(dy)))
                hashes.append(dhash(gray))
                sharp.append(st[0])
                luma.append(st[1])
                low.append(st[2])
                high.append(st[3])
                times.append(float(frame.time))
                prev = gray
    with av.open(str(path), metadata_errors="ignore") as c:
        audio = next((s for s in c.streams if s.type == "audio"), None)
        if audio is not None:
            has_audio = True
            rs = av.AudioResampler(format="flt", layout="mono", rate=16000)
            per = round(16000 * WINDOW_S)
            buf = np.zeros(0, dtype=np.float32)
            for frame in c.decode(audio):
                if audio_start is None and frame.time is not None:
                    audio_start = float(frame.time)
                for out in rs.resample(frame):
                    buf = np.concatenate([buf, out.to_ndarray().reshape(-1)])
                while len(buf) >= per:
                    chunk, buf = buf[:per], buf[per:]
                    rms = float(np.sqrt(np.mean(chunk.astype(np.float64) ** 2)))
                    levels.append(20 * np.log10(max(rms, 1e-9)))
                    peaks.append(20 * np.log10(max(float(np.max(np.abs(chunk))), 1e-9)))
    return Signals(times, motion, hashes, silences(levels, start_s=audio_start or 0.0), sharpness=sharp, luma=luma,
                   clip_low=low, clip_high=high, levels=levels, peaks=peaks, audio_start=audio_start or 0.0,
                   has_audio=has_audio)


def jitter_px(motion: list[tuple[float, float]], rate: float, smooth_s: float = SMOOTH_S) -> float:
    """جذر متوسط مربع الإزاحة بعد طرح متوسطها المتحرك: يبقى الاهتزاز ويُطرح التحريك المقصود."""
    import numpy as np

    if len(motion) < 3:
        return 0.0
    m = np.array(motion[1:], dtype=np.float64)
    k = max(3, int(round(smooth_s * rate)) | 1)
    kernel = np.ones(k) / k
    pad = k // 2
    smooth = np.stack([np.convolve(np.pad(m[:, j], pad, mode="edge"), kernel, mode="valid") for j in (0, 1)], axis=1)
    return float(np.sqrt(np.mean(np.sum((m - smooth) ** 2, axis=1))))


def _median(values: list[float]) -> float:
    import numpy as np

    return float(np.median(np.asarray(values, dtype=np.float64)))


def _audio(sig: Signals, start: float, end: float, origin_s: float) -> tuple[float | None, float | None]:
    """مستوى الصوت وذروته في اللقطة (على خط زمن الأصل)؛ (None، None) حين لا صوت أو لا نافذة فيها."""
    import numpy as np

    if not sig.has_audio or not sig.levels:
        return None, None
    a = int(max(0, np.floor((start + origin_s - sig.audio_start) / WINDOW_S)))
    b = int(min(len(sig.levels), np.ceil((end + origin_s - sig.audio_start) / WINDOW_S)))
    if b <= a:
        return None, None
    lv = np.asarray(sig.levels[a:b], dtype=np.float64)
    power = float(np.mean(10 ** (lv / 10)))
    rms = max(MIN_DB, 10 * np.log10(max(power, 1e-18)))
    return round(float(rms), 2), round(float(max(MIN_DB, max(sig.peaks[a:b]))), 2)


def assess(shots: list[Shot], sig: Signals, origin_s: float) \
        -> tuple[list[dict], list[tuple[float, float]], list[tuple[float, float, float]] | None]:
    """لكل لقطة: الاهتزاز والصمت والتكرار (v1)، والحدة والتعريض ومستوى الصوت (v2). والصمت والنشاط الصوتي على خط زمن
    الأصل؛ النشاط `None` حين لا صوت."""
    rate = (len(sig.times) - 1) / (sig.times[-1] - sig.times[0]) if len(sig.times) > 1 else 30.0
    rel = [t - origin_s for t in sig.times]
    quiet = [(round(a - origin_s, 3), round(b - origin_s, 3)) for a, b in sig.silences]
    visual = len(sig.sharpness) == len(sig.times) and len(sig.times) > 0
    out, mids = [], []
    for s in shots:
        idx = [i for i, t in enumerate(rel) if s.start <= t < s.end]
        shake = round(jitter_px([sig.motion[i] for i in idx], rate), 3) if idx else 0.0
        mid = sig.hashes[idx[len(idx) // 2]] if idx else None
        dup = next((j for j, h in enumerate(mids) if h is not None and mid is not None
                    and bin(h ^ mid).count("1") <= DUP_MAX_BITS), None)
        mids.append(mid)
        silent = sum(max(0.0, min(b, s.end) - max(a, s.start)) for a, b in quiet)
        q = {"shake_px": shake, "shaky": shake > SHAKE_PX,
             "silent_ratio": round(silent / (s.end - s.start), 3) if s.end > s.start else 0.0,
             "duplicate_of": dup}
        if visual and idx:
            sharp = _median([sig.sharpness[i] for i in idx])
            luma = _median([sig.luma[i] for i in idx])
            low = _median([sig.clip_low[i] for i in idx])
            high = _median([sig.clip_high[i] for i in idx])
            exp = exposure(luma, low, high)
            q.update({"sharpness": round(sharp, 2), "blurry": exp == "ok" and sharp < BLUR_VAR,
                      "luma_mean": round(luma, 2), "clip_low": round(low, 4), "clip_high": round(high, 4),
                      "exposure": exp})
        if visual:
            rms, peak = _audio(sig, s.start, s.end, origin_s)
            q.update({"audio_rms_dbfs": rms, "audio_peak_dbfs": peak})
        out.append(q)
    voiced = None
    if sig.has_audio:
        voiced = [(round(a - origin_s, 3), round(b - origin_s, 3), db)
                  for a, b, db in activity(sig.levels, start_s=sig.audio_start)]
    return out, quiet, voiced
