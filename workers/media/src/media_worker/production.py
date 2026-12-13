"""المسودة الآلية (ADR 0127): تقطيع الأصل المتحقق بقائمة قرارات التقطيع (EDL) التي جمّعها الخادم، ثم التشطيب: بطاقة
التحذير إن وُجدت، والمقدّمة والخاتمة، والشعار، والشريط السفلي بعنوان المادة الذي كتبه التحرير، والترجمة المحروقة للقصة
العمودية، والجهارة المطبّعة، والغلاف. القالبان:

- `news_report` («تقرير إخباري»): 1920×1080. المصدر 16:9 يُحجَّم، وغيره مقدّمة كاملة فوق ملء مموّه منه (`circulated.fit`).
- `vertical_story` («قصة عمودية»): 1080×1920 بقصّ من المركز (لا تأطير ذكي في الإصدار الأول)، وترجمة محروقة من التفريغ.

- **لا قرار هنا:** ما يُقطع وأين ولماذا في الـ EDL من الخادم، والعامل يرسمه كما هو ويتحقق من اتساقه (المقاطع متصاعدة
  داخل المصدر، ومواضعها في الناتج مجموع ما قبلها). الأزمنة في الـ EDL بالملّي ثانية على خط الأصل (صفره `start_pts`)،
  وتصير نقاط قص مطلقة بالميكروثانية `source_start_pts_us + in_ms × 1000` (`render.Segment`)، والقص بـ `render.cut_filters`.
- **النصوص لا تُسجَّل:** العنوان والمكان وأسطر الترجمة تصل Remotion في ملف JSON بمجلد المهمة (`render/production.mjs`)،
  ولا تظهر في `repr` ولا في استثناء ولا سطر سجل. والترجمة تُحرق فقط حين يكون مصدر الكلام التفريغ (`speech_source`).
- **الرسم:** Remotion يرسم المقدّمة والخاتمة (ProRes، ثانيتان) وصورًا شفافة بمقاس الإطار (الشعار، والشريط، وكل جملة
  ترجمة، وطبقة الغلاف، وبطاقة التحذير)؛ وFFmpeg يركّبها في رسم واحد: الجسم مقصوصًا ثم المعدل واللون والهندسة، والشعار طوال
  الجسم، والشريط في نافذته بتلاشٍ للشفافية، والترجمة مسارًا واحدًا من صور بمددها (ffconcat)، ثم البطاقة ← المقدّمة ← الجسم
  ← الخاتمة. الصور RGBA تُحوَّل إلى YUV بمصفوفة BT.709 صراحةً (الافتراضي 601 يزيح ألوان الهوية).
- **الجهارة بمرّتين:** `loudnorm` يقيس الجسم مقصوصًا بالقصّات نفسها، ثم يطبّع إلى `edl.finishing.loudness_target_lufs`
  (−14) وذروة حقيقية ≤ `true_peak_max_dbtp` (−1) على الملف المسلَّم (الحدّ قبل الترميز أدنى بديسيبل لما يضيفه AAC)،
  بالقيم المقيسة (`linear=true`). جسمٌ أخفت من −50 LUFS لا يُطبَّع
  (`normalized: false`). البطاقة والمقدّمة والخاتمة صامتة (لا موسيقى)، والمصدر بلا صوت مسار صامت. بعد الترميز يقيس
  `ebur128` الناتج نفسه، وهذه القيم تُرسل (الصمت لا يُقاس: null).
- **الذروة الحقيقية مضمونة على الملف المسلَّم:** ترميز AAC يرفعها فوق ما حدّه loudnorm، ويرفعها أكثر كلما اشتدّ التحديد. فإن
  قيست بعد الترميز فوق `true_peak_max_dbtp` يُخفَض كسب الجسم كله بفارقها + 0.3 dB (كسب ثابت بعد loudnorm، لا تحديد أشد)
  ويُعاد الترميز مرة واحدة ثم يُقاس من جديد؛ وإن بقيت فوقه تفشل المسودة (`TruePeakOverCeiling` ← `render_failed`) ولا تُسلَّم.
  لا قصّ أبدًا. القياس الأول والتصحيح في `Made.true_peak` (لسطر السجل والقياس)، والمرسَل قياس الملف المسلَّم.
- **الترميز:** H.264 High (veryfast، CRF 20، سقف 8 Mb/s)، ومعدل `circulated.output_fps`، وAAC 48 kHz بقناتين (أحادي
  للمصدر الأحادي). بلا وسوم ولا فصول ولا SEI، و`bitexact` و`faststart`. اللون مطبَّع وحده (`color_chain`): لا تصحيح
  حتى يُقاس أنه لا يضر.
- **الغلاف:** إطار واحد عند `edl.cover.at_ms` من الأصل ببحث دقيق، باللون والهندسة نفسيهما وطبقة الغلاف، JPEG (q 2) بلا
  بيانات وصفية، مُحوَّلًا إلى BT.601 بنطاق كامل كما تفترض قارئات JPEG.
- الأصل يُقرأ فقط (`INPUT_GUARD`)، والمخرجات بأسماء مؤقتة ثم نقل ذري.
"""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path

from .circulated import (BG_DIM, BG_DIVISOR, BG_SIGMA, SIZES, TAG_FRAMES, OverlayError, OverlayRenderer, TitleOverflow,
                         color_chain, display_size, fit, output_fps)
from .ffmpeg import CHILD_ENV, FFMPEG, INPUT_GUARD, MediaToolError, run
from .probe import Probe, probe
from .render import Segment, cut_filters

# القالب ← المقاس (ADR 0127)، ومدى المدة المستهدفة بالملّي ثانية (يتحقق منه الخادم؛ هنا للاتساق وحده)
TEMPLATES = {"news_report": "horizontal", "vertical_story": "vertical"}
# مدد القطع الثابتة كما يكتبها الخادم في `edl.output.sequence`؛ اختلافها تعارض بين العقد والصورة لا يُرسم
INTRO_MS = OUTRO_MS = 2000
CARD_MS = 3000
FIXED_MS = {"intro": INTRO_MS, "outro": OUTRO_MS, "warning_card": CARD_MS}
# تلاشي الشريط السفلي، وتلاشي الصوت عند كل قطع (يمنع الطقطقة)
LOWER_THIRD_FADE_S = 0.3
CUT_FADE_S = 0.01
# الترميز: سقف 8 Mb/s للمسودة (حصة المشتقات، ADR 0127)، والجودة من CRF
PRESET = "veryfast"
CRF = "20"
MAXRATE, BUFSIZE = "8M", "16M"
AUDIO_RATE = 48000
# أخفت من هذا لا يُطبَّع: تكبير الصمت ضجيج
NORMALIZE_FLOOR_LUFS = -50.0
LRA_TARGET = 11.0
# الذروة الحقيقية حدّ على الملف المسلَّم: ترميز AAC يرفع الذروة بين العيّنات حتى نصف ديسيبل مقيسًا، فيحدّ loudnorm دونه
# بديسيبل (هامش نصف ديسيبل فوق المقيس)
CODEC_HEADROOM_DB = 1.0
# فوق الفارق المقيس حين يُخفَض الكسب بعد الترميز الأول: الترميز الثاني لا يعيد الذروة نفسها حرفيًا
TRUE_PEAK_MARGIN_DB = 0.3
# ebur128 يطبع هذه الجهارة المتكاملة حين لا تعبر أي كتلة بوّابته المطلقة (صمت): لا قياس، فالقيمة null
UNGATED_LUFS = -70.0
# تسامح اتساق الـ EDL: موضع المقطع في الناتج (ms)، ونهايته بعد مدة المصدر (إطار)
AT_TOLERANCE_MS = 1
END_TOLERANCE_MS = 40
EXIT_TITLE_OVERFLOW = 3


class EdlMismatch(ValueError):
    """الـ EDL لا يتسق مع نفسه أو مع الأصل أو مع ما تعرفه هذه الصورة: نهائي (`render_failed`)، لا يُعاد."""


class TruePeakOverCeiling(RuntimeError):
    """الذروة الحقيقية فوق الحدّ حتى بعد خفض الكسب وإعادة الترميز: لا تُسلَّم المسودة (`render_failed`). أرقام وحدها."""

    def __init__(self, first_dbtp: float, final_dbtp: float, ceiling_dbtp: float, gain_db: float) -> None:
        self.first_dbtp, self.final_dbtp, self.ceiling_dbtp, self.gain_db = first_dbtp, final_dbtp, ceiling_dbtp, gain_db
        super().__init__(true_peak_note(first_dbtp, ceiling_dbtp, gain_db, final_dbtp))


def true_peak_note(first_dbtp: float, ceiling_dbtp: float, gain_db: float, final_dbtp: float | None,
                   final_lufs: float | None = None) -> str:
    """سطر السجل: القياس الأول والحدّ والكسب المطبَّق والقياس الأخير، أرقامًا وحدها."""
    note = f"true_peak first={first_dbtp:.2f} ceiling={ceiling_dbtp:.2f} gain={gain_db:.2f}dB final="
    note += "null" if final_dbtp is None else f"{final_dbtp:.2f}"
    if final_lufs is not None:
        note += f" lufs={final_lufs:.2f}"
    return note


@dataclass(frozen=True)
class Cue:
    """جملة ترجمة بزمن الناتج (ms) وأسطرها؛ الأسطر لا تُسجَّل."""
    start_ms: int
    end_ms: int
    lines: tuple[str, ...]


@dataclass(frozen=True)
class ProductionJob:
    """معاملات المسودة كما يعيدها الخادم (`MediaProductionJob`)؛ النصوص لا تُسجَّل."""
    production_id: str
    material_id: str
    source_file_id: str
    state: str
    template: str
    aspect: str
    edl: dict
    title_text: str
    location_text: str | None
    warning_card: bool
    captions: tuple[Cue, ...]

    @classmethod
    def from_api(cls, d: dict) -> ProductionJob:
        cues = tuple(Cue(int(c["start_ms"]), int(c["end_ms"]), tuple(c["lines"])) for c in d.get("captions") or [])
        return cls(production_id=d["production_id"], material_id=d["material_id"], source_file_id=d["source_file_id"],
                   state=d["state"], template=d["template"], aspect=d["aspect"], edl=d["edl"],
                   title_text=d["title_text"], location_text=d.get("location_text"),
                   warning_card=bool(d.get("warning_card")), captions=cues)

    def __repr__(self) -> str:  # لا نص في أي سجل أو استثناء
        return (f"ProductionJob(production_id={self.production_id!r}, template={self.template!r}, "
                f"state={self.state!r})")


@dataclass(frozen=True)
class Window:
    """نافذة على خط زمن الجسم بالإطارات: [first، end)."""
    first: int
    end: int


@dataclass(frozen=True)
class ProductionPlan:
    template: str
    aspect: str
    fps: int
    sequence: tuple[tuple[str, int], ...]  # (القطعة، إطاراتها) بترتيب الناتج؛ القطعة body مرة واحدة
    segments: tuple[Segment, ...]  # المقاطع على خط المصدر المطلق
    lower_third: Window | None
    captions: tuple[tuple[Window, tuple[str, ...]], ...]  # بزمن الجسم
    cover_at_ms: int | None  # على خط الأصل (صفره start_pts)
    loudness_target_lufs: float
    true_peak_max_dbtp: float
    location: bool

    def frames(self, piece: str) -> int:
        return next((n for p, n in self.sequence if p == piece), 0)

    @property
    def body_frames(self) -> int:
        return self.frames("body")

    @property
    def total_frames(self) -> int:
        return sum(n for _, n in self.sequence)

    @property
    def body_start_ms(self) -> float:
        before = 0
        for p, n in self.sequence:
            if p == "body":
                break
            before += n
        return before * 1000 / self.fps


def _frames(ms: float, fps: int) -> int:
    return int(round(ms * fps / 1000))


def plan_production(job: ProductionJob, source: Probe) -> ProductionPlan:
    """من الـ EDL إلى خطة رسم بإطارات الناتج. يرمي `EdlMismatch` لكل تعارض: لا يُرسم ما لا يتسق."""
    edl = job.edl
    aspect = TEMPLATES.get(job.template)
    if aspect is None or job.aspect != aspect or edl.get("template") != job.template or edl.get("aspect") != aspect:
        raise EdlMismatch("template and aspect disagree")
    if source.video_codec is None:
        raise EdlMismatch("source has no video")
    fps = output_fps(source)
    start_us = int(edl.get("source_start_pts_us", source.start_pts_us))
    duration_ms = source.duration_ms + (source.start_pts_us - start_us) // 1000
    clips = sorted(edl.get("clips") or [], key=lambda c: c["in_ms"])
    if not clips:
        raise EdlMismatch("no clips")
    out = edl.get("output") or {}
    seq = [s["kind"] for s in out.get("sequence") or []]
    if seq.count("body") != 1 or not set(seq) <= {"warning_card", "intro", "body", "outro"} \
            or ("warning_card" in seq) != job.warning_card:
        raise EdlMismatch("output sequence")
    for s in out["sequence"]:
        if s["kind"] != "body" and s.get("duration_ms") != FIXED_MS[s["kind"]]:
            raise EdlMismatch("fixed piece duration")
    before_ms = 0
    for kind in seq:
        if kind == "body":
            break
        before_ms += FIXED_MS[kind]
    segments, at = [], before_ms
    for c in clips:
        if c.get("source_file_id", job.source_file_id) != job.source_file_id:
            raise EdlMismatch("v1 uses one original")
        a, b = int(c["in_ms"]), int(c["out_ms"])
        if not 0 <= a < b <= duration_ms + END_TOLERANCE_MS:
            raise EdlMismatch("clip outside the source")
        if segments and a * 1000 + start_us < segments[-1].end_us:
            raise EdlMismatch("clips overlap")
        if abs(int(c["at_ms"]) - at) > AT_TOLERANCE_MS:
            raise EdlMismatch("clip output position")
        b = min(b, duration_ms)
        segments.append(Segment(start_us + a * 1000, start_us + b * 1000))
        at += b - a
    body_ms = at - before_ms
    if abs(int(out.get("body_ms", body_ms)) - body_ms) > AT_TOLERANCE_MS * len(clips):
        raise EdlMismatch("body duration")
    sequence = tuple((k, _frames(body_ms if k == "body" else FIXED_MS[k], fps)) for k in seq)
    body0 = before_ms

    def window(at_ms: int, end_ms: int) -> Window | None:
        n = dict(sequence)["body"]
        w = Window(max(0, _frames(at_ms - body0, fps)), min(n, _frames(end_ms - body0, fps)))
        return w if w.end > w.first else None

    overlays = edl.get("overlays") or {}
    lt = overlays.get("lower_third")
    lower = window(int(lt["at_ms"]), int(lt["at_ms"]) + int(lt["duration_ms"])) if lt else None
    cues: list[tuple[Window, tuple[str, ...]]] = []
    # الترجمة للقصة العمودية حين يكون مصدر الكلام التفريغ وحده؛ غير ذلك لا يُحرق شيء ولو وصل
    if job.template == "vertical_story" and edl.get("speech_source") == "transcript":
        for cue in sorted(job.captions, key=lambda c: c.start_ms):
            w = window(cue.start_ms, cue.end_ms)
            if w and cue.lines:
                if cues and w.first < cues[-1][0].end:
                    w = Window(cues[-1][0].end, w.end)
                if w.end > w.first:
                    cues.append((w, cue.lines))
    fin = edl.get("finishing") or {}
    # التطبيع وحده منفَّذ: التصحيح المحافظ لم يُقس، فلا يُرسم ما يدّعيه الـ EDL ولا يجري
    if fin.get("color", "normalize_only") != "normalize_only":
        raise EdlMismatch("colour correction is not implemented")
    cover = edl.get("cover")
    return ProductionPlan(
        template=job.template, aspect=aspect, fps=fps, sequence=sequence, segments=tuple(segments),
        lower_third=lower, captions=tuple(cues),
        cover_at_ms=int(cover["at_ms"]) if cover else None,
        loudness_target_lufs=float(fin.get("loudness_target_lufs", -14)),
        true_peak_max_dbtp=float(fin.get("true_peak_max_dbtp", -1)),
        location=bool(lt and lt.get("location")) and bool(job.location_text),
    )


# ---------------------------------------------------------------------------------------------------------------- الرسم


@dataclass(frozen=True)
class Pieces:
    """ما رسمه Remotion في مجلد المهمة."""
    intro: Path
    outro: Path
    logo: Path
    cover: Path
    lower_third: Path | None
    warning: Path | None
    captions: tuple[Path, ...]  # صورة لكل جملة في `plan.captions` بترتيبها
    spacer: Path | None


@dataclass(frozen=True)
class ProductionRenderer:
    """`node render/production.mjs` بحزمة القالب المجمّعة والمتصفح المثبّت في الصورة (هدف `render`)."""
    node: str
    script: Path
    bundle: Path
    browser: Path
    concurrency: int | None = None

    @classmethod
    def from_env(cls, env: dict[str, str]) -> ProductionRenderer:
        base = OverlayRenderer.from_env(env)
        return cls(node=base.node, script=Path(env.get("MEDIA_PRODUCTION_SCRIPT", "/app/render/production.mjs")),
                   bundle=base.bundle, browser=base.browser, concurrency=base.concurrency)

    def missing(self) -> list[str]:
        """ما ينقص الصورة لترسم؛ غيابه يمنع الإقلاع والعلم مفعّل."""
        return [str(p) for p in (Path(self.node), self.script, self.bundle, self.browser) if not p.exists()]

    def render(self, spec: dict, workdir: Path, timeout_s: float) -> None:
        path = workdir / "production.json"
        path.write_text(json.dumps({**spec, "serveUrl": str(self.bundle), "browser": str(self.browser),
                                    "concurrency": self.concurrency}, ensure_ascii=False), encoding="utf-8")
        env = {**CHILD_ENV, "HOME": str(workdir), "TMPDIR": str(workdir)}
        try:
            proc = subprocess.run([self.node, str(self.script), str(path)], capture_output=True, timeout=timeout_s,
                                  check=False, env=env, cwd=workdir, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired as err:
            raise OverlayError(f"production pieces timed out after {timeout_s:.0f}s") from err
        finally:
            path.unlink(missing_ok=True)
        if proc.returncode == EXIT_TITLE_OVERFLOW:
            raise TitleOverflow("title_overflow")
        if proc.returncode != 0:
            # السطر الأول وحده (رمز الفشل واسم الخطأ)، لا مخرج Remotion ولا Chromium
            first = proc.stderr.decode("utf-8", "replace").strip().splitlines()[:1]
            raise OverlayError(f"production pieces exited {proc.returncode}: {first[0][:80] if first else ''}")


def pieces_spec(job: ProductionJob, plan: ProductionPlan) -> tuple[dict, Pieces]:
    """ملف المهمة لـ `production.mjs` وأسماء ما سيُرسم (نسبية إلى مجلد المهمة). الجمل المتطابقة تُرسم مرة واحدة."""
    unique: dict[tuple[str, ...], str] = {}
    for _, lines in plan.captions:
        unique.setdefault(lines, f"caption-{len(unique):04d}.png")
    spec = {
        "template": plan.template, "aspect": plan.aspect, "fps": plan.fps,
        "frames": {"intro": plan.frames("intro"), "outro": plan.frames("outro")},
        "title": job.title_text, "location": job.location_text if plan.location else None,
        "outputs": {
            "intro": "intro.mov", "outro": "outro.mov", "logo": "logo.png", "cover": "cover-overlay.png",
            "lowerThird": "lower-third.png" if plan.lower_third else None,
            "warning": "warning.png" if plan.frames("warning_card") else None,
            "captions": [{"lines": list(lines), "out": name} for lines, name in unique.items()],
        },
    }
    o = spec["outputs"]
    pieces = Pieces(intro=Path(o["intro"]), outro=Path(o["outro"]), logo=Path(o["logo"]), cover=Path(o["cover"]),
                    lower_third=Path(o["lowerThird"]) if o["lowerThird"] else None,
                    warning=Path(o["warning"]) if o["warning"] else None,
                    captions=tuple(Path(unique[lines]) for _, lines in plan.captions),
                    spacer=Path("spacer.png") if plan.captions else None)
    return spec, pieces


def stills_and_pieces(job: ProductionJob, plan: ProductionPlan, renderer: ProductionRenderer, workdir: Path,
                      timeout_s: float) -> Pieces:
    """يرسم القطع كلها في عملية Remotion واحدة، والفاصل الشفاف للترجمة بـ FFmpeg. `TitleOverflow` إن لم يتّسع العنوان."""
    spec, rel = pieces_spec(job, plan)
    renderer.render(spec, workdir, timeout_s)
    pieces = Pieces(intro=workdir / rel.intro, outro=workdir / rel.outro, logo=workdir / rel.logo,
                    cover=workdir / rel.cover, lower_third=workdir / rel.lower_third if rel.lower_third else None,
                    warning=workdir / rel.warning if rel.warning else None,
                    captions=tuple(workdir / p for p in rel.captions),
                    spacer=workdir / rel.spacer if rel.spacer else None)
    expected = [pieces.intro, pieces.outro, pieces.logo, pieces.cover, *pieces.captions,
                *(p for p in (pieces.lower_third, pieces.warning) if p)]
    if missing := [p.name for p in expected if not p.exists()]:
        raise OverlayError(f"production pieces missing: {len(missing)}")
    if pieces.spacer:
        W, H = SIZES[plan.aspect]
        run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi",
             "-i", f"color=black@0:s={W}x{H},format=rgba", "-frames:v", "1", "-pix_fmt", "rgba", str(pieces.spacer)],
            timeout_s=60, cwd=workdir)
    return pieces


def caption_track(plan: ProductionPlan, pieces: Pieces) -> str:
    """مسار الترجمة ffconcat: الفاصل الشفاف في الفجوات، وصورة كل جملة بمدتها بالإطارات. معدل الإطارات لكل ملف صراحةً،
    وإلا قُرّبت الأزمنة إلى 1/25 ث فتنزاح الجملة إطارًا. الأسماء من العامل وحده، نسبية إلى مجلد المهمة."""
    assert pieces.spacer is not None
    lines = ["ffconcat version 1.0"]
    pos = 0

    def entry(path: Path, frames: int) -> None:
        lines.extend([f"file '{path.name}'", f"option framerate {plan.fps}", f"duration {frames / plan.fps:.6f}"])

    for (w, _), img in zip(plan.captions, pieces.captions):
        if w.first > pos:
            entry(pieces.spacer, w.first - pos)
        entry(img, w.end - w.first)
        pos = w.end
    entry(pieces.spacer, max(1, plan.body_frames - pos))
    # الملف الأخير يُكرَّر: مدة آخر مدخل لا يحترمها الفاصل وحده
    lines.extend([f"file '{pieces.spacer.name}'", f"option framerate {plan.fps}"])
    return "\n".join(lines) + "\n"


def _rgba_to_yuva(label_in: str, label_out: str, opaque: bool = False) -> str:
    """صورة RGBA إلى YUV بنطاق tv ومصفوفة BT.709 صراحةً (الافتراضي في swscale هو 601)."""
    fmt = "yuv420p" if opaque else "yuva420p"
    return f"{label_in}format=rgba,scale=out_color_matrix=bt709:out_range=tv,format={fmt}{label_out}"


def _held(frames: int, fps: int, start_s: float = 0.0) -> str:
    """صورة واحدة مكرّرة `frames` إطارًا من الذاكرة، بطوابع تبدأ عند `start_s`."""
    shift = f"+{start_s:.6f}/TB" if start_s else ""
    return f"loop=loop={frames - 1}:size=1:start=0,setpts=N/{fps}/TB{shift}"


def geometry(source: Probe, plan: ProductionPlan, label_in: str, label_out: str) -> list[str]:
    """الملاءمة إلى إطار القالب: التقرير بالتحجيم أو بالملء المموّه (`circulated.fit`)، والقصة بقصّ من المركز."""
    W, H = SIZES[plan.aspect]
    if plan.template == "vertical_story":
        dw, dh = display_size(source)
        if not dw or not dh:
            raise EdlMismatch("no video dimensions")
        if abs((dw / dh) / (W / H) - 1) <= 0.01:
            return [f"{label_in}scale={W}:{H},setsar=1{label_out}"]
        if dw / dh > W / H:
            cw, ch = int(dh * W / H) // 2 * 2, dh
        else:
            cw, ch = dw, int(dw * H / W) // 2 * 2
        x, y = (dw - cw) // 2 // 2 * 2, (dh - ch) // 2 // 2 * 2
        return [f"{label_in}crop={cw}:{ch}:{x}:{y},scale={W}:{H},setsar=1{label_out}"]
    g = fit(source, plan.aspect)
    if g["mode"] == "scale":
        return [f"{label_in}scale={W}:{H},setsar=1{label_out}"]
    bw, bh = W // BG_DIVISOR, H // BG_DIVISOR
    dim = f"16+(val-16)*{BG_DIM}"
    return [
        f"{label_in}split=2[gbg][gfg]",
        f"[gbg]scale={bw}:{bh}:force_original_aspect_ratio=increase,crop={bw}:{bh},gblur=sigma={BG_SIGMA},"
        f"scale={W}:{H},lutyuv=y='{dim}':u='128+(val-128)*{BG_DIM}':v='128+(val-128)*{BG_DIM}'[gbg2]",
        f"[gfg]scale={g['w']}:{g['h']},setsar=1[gfg2]",
        f"[gbg2][gfg2]overlay={g['x']}:{g['y']},setsar=1{label_out}",
    ]


def channel_layout(source: Probe) -> str:
    return "mono" if source.audio_codec and (source.audio_channels or 2) == 1 else "stereo"


def loudnorm_filter(plan: ProductionPlan, measured: dict | None) -> str:
    """المرّة الأولى قياس (`measured=None`)، والثانية تطبيع خطي بالقيم المقيسة."""
    tp = plan.true_peak_max_dbtp - CODEC_HEADROOM_DB
    base = f"loudnorm=I={plan.loudness_target_lufs:g}:TP={tp:g}:LRA={LRA_TARGET:g}"
    if measured is None:
        return f"{base}:print_format=json"
    return (f"{base}:measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
            f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
            f":offset={measured['target_offset']}:linear=true:print_format=none")


def _log(args: list[str], timeout_s: float, cwd: Path) -> str:
    """مثل `ffmpeg.run` (بيئة نظيفة، stdin مغلق) ويعيد stderr حيث تكتب مرشّحات القياس؛ يُقرأ منه رقم ولا يُسجَّل."""
    try:
        proc = subprocess.run(args, capture_output=True, timeout=timeout_s, check=False, env=CHILD_ENV, cwd=cwd,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired as err:
        raise MediaToolError(f"ffmpeg timed out after {timeout_s:.0f}s") from err
    if proc.returncode != 0:
        raise MediaToolError(f"ffmpeg exited {proc.returncode}")
    return proc.stderr.decode("utf-8", "replace")


_JSON_BLOCK = re.compile(r"\{[^{}]*\"input_i\"[^{}]*\}", re.S)


def parse_loudnorm(log: str) -> dict:
    """آخر كتلة JSON يطبعها `loudnorm=print_format=json`؛ القيم نصوص قد تكون `-inf`."""
    blocks = _JSON_BLOCK.findall(log)
    if not blocks:
        raise MediaToolError("loudnorm printed no measurement")
    d = json.loads(blocks[-1])
    return {k: d[k] for k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset",
                              "normalization_type") if k in d}


def _num(s: str) -> float | None:
    """رقم من سجلّ القياس؛ `-inf` أو غير الرقم None (لا قياس)."""
    try:
        v = float(s)
    except ValueError:
        return None
    return v if math.isfinite(v) else None


def two_pass_loudness(src: Path, source: Probe, plan: ProductionPlan, workdir: Path) -> dict | None:
    """المرّة الأولى: الجسم مقصوصًا (صوتًا وحده) عبر `loudnorm` قياسًا. يعيد القيم لمرّة التطبيع، أو None إن كان بلا صوت
    أو أخفت من −50 LUFS (لا يُطبَّع)."""
    if not source.audio_codec:
        return None
    _, graph = cut_filters(list(plan.segments), True, CUT_FADE_S, out="m")
    graph.append(f"[m]{loudnorm_filter(plan, None)}[mo]")
    seconds = sum(s.end_us - s.start_us for s in plan.segments) / 1e6
    log = _log([FFMPEG, "-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-y",
                *INPUT_GUARD, "-copyts", "-i", str(src), "-filter_complex", ";".join(graph), "-map", "[mo]",
                "-f", "null", "-"], max(300.0, seconds * 4), workdir)
    measured = parse_loudnorm(log)
    level = _num(measured["input_i"])
    if level is None or level < NORMALIZE_FLOOR_LUFS:
        return None
    return measured


_SUMMARY = re.compile(r"Summary:(.*)", re.S)


def parse_ebur128(log: str) -> dict:
    """ملخص `ebur128=peak=true` في آخر السجل: الجهارة المتكاملة، ومدى الجهارة، والذروة الحقيقية. الصمت لا يُقاس: null
    (`MediaProductionCompletion.loudness`)."""
    m = _SUMMARY.search(log)
    if not m:
        raise MediaToolError("ebur128 printed no summary")
    text = m.group(1)

    def field(name: str, unit: str) -> float | None:
        f = re.search(rf"{name}:\s+(-?(?:inf|\d+(?:\.\d+)?))\s+{unit}", text)
        v = _num(f.group(1)) if f else None
        return round(v, 2) if v is not None else None

    integrated = field("I", "LUFS")
    if integrated is not None and integrated <= UNGATED_LUFS:
        integrated = None
    lra = field("LRA", "LU")
    return {"integrated_lufs": integrated, "true_peak_dbtp": field("Peak", "dBFS"),
            "loudness_range_lu": max(0.0, lra) if integrated is not None and lra is not None else None}


def measure_output(path: Path, workdir: Path, timeout_s: float = 600) -> dict:
    """`ebur128=peak=true` على صوت الناتج نفسه (الذروة الحقيقية بتضعيف أربعة)."""
    log = _log([FFMPEG, "-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-i", str(path),
                "-map", "0:a:0", "-filter:a", "ebur128=peak=true", "-f", "null", "-"], timeout_s, workdir)
    return parse_ebur128(log)


def compose_graph(source: Probe, plan: ProductionPlan, pieces: Pieces, measured: dict | None,
                  inputs: dict[str, int], gain_db: float = 0.0) -> str:
    """الرسم الواحد. `inputs` رقم كل مدخل (`src` و`intro` و`outro` و`logo` و`lower` و`captions` و`warning`)."""
    W, H = SIZES[plan.aspect]
    fps, nb = plan.fps, plan.body_frames
    video_cut, _ = cut_filters(list(plan.segments), False)
    head = [video_cut, f"fps={fps}:start_time=0", *color_chain(source), "tpad=stop_mode=clone:stop=-1",
            f"trim=end_frame={nb}", f"setpts=N/{fps}/TB"]
    g = [f"[{inputs['src']}:v:0]{','.join(head)}[cut]", *geometry(source, plan, "[cut]", "[geo]")]
    # كل صورة تُفكّ وتُحوَّل مرة واحدة ثم تُكرَّر من الذاكرة (`loop`)، لا تحويل RGBA لكل إطار
    g.append(_rgba_to_yuva(f"[{inputs['logo']}:v]", "") + f",{_held(nb, fps)}[logo]")
    g.append("[geo][logo]overlay=0:0:format=yuv420:eof_action=pass[l1]")
    last = "l1"
    if plan.lower_third and pieces.lower_third:
        # الشريط في نافذته وحدها: إطاراته بطوابع النافذة، وقبلها وبعدها يمرّ الجسم بلا تركيب
        w = plan.lower_third
        a, b = w.first / fps, w.end / fps
        fade = min(LOWER_THIRD_FADE_S, (b - a) / 2)
        g.append(_rgba_to_yuva(f"[{inputs['lower']}:v]", "") + f",{_held(w.end - w.first, fps, a)},"
                 f"fade=t=in:st={a:.6f}:d={fade:.3f}:alpha=1,fade=t=out:st={b - fade:.6f}:d={fade:.3f}:alpha=1[lt]")
        g.append(f"[{last}][lt]overlay=0:0:format=yuv420:eof_action=pass[l2]")
        last = "l2"
    if plan.captions:
        # تُحوَّل كل صورة جملة مرة واحدة عند فكّها، ثم يكرّرها `fps` بمدتها
        g.append(_rgba_to_yuva(f"[{inputs['captions']}:v]", "") + f",fps={fps}:start_time=0,"
                 f"tpad=stop_mode=clone:stop=-1,trim=end_frame={nb},setpts=N/{fps}/TB[cap]")
        g.append(f"[{last}][cap]overlay=0:0:format=yuv420:eof_action=pass[l3]")
        last = "l3"
    g.append(f"[{last}]format=yuv420p,setsar=1[body]")
    for piece in ("intro", "outro"):
        g.append(f"[{inputs[piece]}:v]scale={W}:{H},format=yuv420p,setsar=1,trim=end_frame={plan.frames(piece)},"
                 f"setpts=N/{fps}/TB[{piece}]")
    if plan.frames("warning_card"):
        g.append(_rgba_to_yuva(f"[{inputs['warning']}:v]", "", opaque=True)
                 + f",setsar=1,{_held(plan.frames('warning_card'), fps)}[warning_card]")
    order = [p for p, _ in plan.sequence]
    g.append("".join(f"[{p}]" for p in order) + f"concat=n={len(order)}:v=1:a=0,setpts=N/{fps}/TB,"
             f"format=yuv420p,{TAG_FRAMES}[v]")
    # الصوت: الجسم بقصّاته وتلاشٍ قصير عند كل قطع ثم الجهارة، وصمت للبطاقة والمقدّمة والخاتمة، بعيّنات = إطارات × 48000/fps
    layout = channel_layout(source)
    fmt = f"aformat=sample_fmts=fltp:sample_rates={AUDIO_RATE}:channel_layouts={layout}"
    per_frame = AUDIO_RATE // fps
    if source.audio_codec:
        _, audio = cut_filters(list(plan.segments), True, CUT_FADE_S, out="c")
        g += audio
        norm = f"{loudnorm_filter(plan, measured)},aresample={AUDIO_RATE}," if measured else ""
        # خفض الذروة بعد الترميز الأول: كسب ثابت بعد loudnorm (لا قصّ، ولا تحديد أشد يزيد ما يضيفه AAC)
        gain = f"volume={gain_db:.2f}dB," if gain_db else ""
        g.append(f"[c]{norm}{gain}{fmt},apad=whole_len={nb * per_frame},atrim=end_sample={nb * per_frame}[abody]")
    else:
        g.append(f"anullsrc=r={AUDIO_RATE}:cl={layout},atrim=end_sample={nb * per_frame},{fmt}[abody]")
    for p, n in plan.sequence:
        if p != "body":
            g.append(f"anullsrc=r={AUDIO_RATE}:cl={layout},atrim=end_sample={n * per_frame},{fmt}[a{p}]")
    g.append("".join("[abody]" if p == "body" else f"[a{p}]" for p in order)
             + f"concat=n={len(order)}:v=0:a=1[a]")
    return ";".join(g)


def compose_args(src: Path, dst: Path, source: Probe, plan: ProductionPlan, pieces: Pieces, measured: dict | None,
                 captions_list: Path | None, gain_db: float = 0.0) -> list[str]:
    fps = plan.fps
    # الصور مدخلات من إطار واحد (لا `-loop`): التكرار في الرسم بعد التحويل
    still = ["-framerate", str(fps), "-i"]
    args = [FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
            *INPUT_GUARD, "-copyts", "-i", str(src), "-i", str(pieces.intro), "-i", str(pieces.outro),
            *still, str(pieces.logo)]
    inputs = {"src": 0, "intro": 1, "outro": 2, "logo": 3}
    n = 4
    if plan.lower_third and pieces.lower_third:
        args += [*still, str(pieces.lower_third)]
        inputs["lower"], n = n, n + 1
    if plan.captions and captions_list is not None:
        # القائمة وأسماؤها من العامل وحده؛ `option framerate` لكل ملف يحتاج safe 0
        args += ["-f", "concat", "-safe", "0", "-i", str(captions_list)]
        inputs["captions"], n = n, n + 1
    if plan.frames("warning_card") and pieces.warning:
        args += [*still, str(pieces.warning)]
        inputs["warning"], n = n, n + 1
    mono = channel_layout(source) == "mono"
    return [
        *args, "-filter_complex", compose_graph(source, plan, pieces, measured, inputs, gain_db), "-map", "[v]", "-map", "[a]",
        "-map_metadata", "-1", "-map_chapters", "-1", "-frames:v", str(plan.total_frames), "-r", str(fps),
        "-c:v", "libx264", "-preset", PRESET, "-crf", CRF, "-maxrate", MAXRATE, "-bufsize", BUFSIZE,
        "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-c:a", "aac", "-b:a", "96k" if mono else "192k", "-ar", str(AUDIO_RATE), "-ac", "1" if mono else "2",
        # رسالة SEI التي يكتبها المرمّز (اسمه وخياراته) تُحذف، و`bitexact` لا يكتب اسم الجامع ولا توقيتًا
        "-bsf:v", "filter_units=remove_types=6", "-fflags", "+bitexact", "-flags:v", "+bitexact",
        "-flags:a", "+bitexact", "-movflags", "+faststart", "-f", "mp4", str(dst),
    ]


def make_cover(src: Path, dst: Path, source: Probe, plan: ProductionPlan, overlay: Path, workdir: Path) -> tuple[int, int]:
    """إطار الغلاف من الأصل ببحث دقيق، باللون والهندسة نفسيهما وطبقة الغلاف، JPEG بلا بيانات وصفية."""
    assert plan.cover_at_ms is not None
    W, H = SIZES[plan.aspect]
    at = max(0.0, min(plan.cover_at_ms, source.duration_ms - 1) / 1000)
    g = [f"[0:v:0]{','.join(color_chain(source))}[cc]", *geometry(source, plan, "[cc]", "[geo]"),
         # التركيب بالـ RGB ثم إلى BT.601 بنطاق كامل كما تفترض قارئات JPEG (JFIF)
         "[geo]scale=in_color_matrix=bt709:in_range=tv,format=gbrp[base]",
         "[1:v]format=rgba[ov]",
         "[base][ov]overlay=0:0:format=gbrp,scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p[v]"]
    partial = dst.with_name(dst.name + ".partial")
    try:
        run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", f"{at:.3f}",
             *INPUT_GUARD, "-i", str(src), "-i", str(overlay), "-filter_complex", ";".join(g), "-map", "[v]",
             "-map_metadata", "-1", "-map_chapters", "-1", "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "2",
             "-fflags", "+bitexact", "-flags:v", "+bitexact", "-f", "image2", str(partial)], timeout_s=120,
            cwd=workdir)
        if not partial.exists() or partial.stat().st_size == 0:
            raise MediaToolError("cover is empty")
        os.replace(partial, dst)
    finally:
        partial.unlink(missing_ok=True)
    return W, H


@dataclass(frozen=True)
class Made:
    video: Probe
    loudness: dict  # integrated_lufs, true_peak_dbtp, loudness_range_lu, normalized
    cover: tuple[int, int] | None
    timings: dict  # ثوانٍ لكل خطوة (للقياس)
    # حين خُفض الكسب: القياس الأول والحدّ والكسب المطبَّق (dB، سالب)؛ None حين لم يلزم
    true_peak: dict | None = None


def make_production(src: Path, video_out: Path, cover_out: Path, source: Probe, job: ProductionJob,
                    renderer: ProductionRenderer, workdir: Path) -> Made:
    """المسودة كاملة في مجلد المهمة: القطع، والجهارة (مرّتان)، والرسم الواحد، والقياس، والغلاف. فشل الغلاف لا يمنع
    المسودة (الغلاف `None`)، وعدم اتساع العنوان `TitleOverflow` قبل أي ترميز. ذروة فوق الحدّ بعد الترميز يخفضها كسب أدنى
    وترميز واحد آخر، وإن بقيت `TruePeakOverCeiling` ولا ملف."""
    src, video_out = Path(src), Path(video_out)
    if src.resolve() in (video_out.resolve(), Path(cover_out).resolve()):
        raise ValueError("production output must be a new file, never the original")
    plan = plan_production(job, source)
    t: dict[str, float] = {}
    t0 = time.perf_counter()
    seconds = plan.total_frames / plan.fps
    pieces = stills_and_pieces(job, plan, renderer, workdir,
                               timeout_s=max(600.0, 60.0 + 2.0 * len(plan.captions)))
    t["pieces_s"] = time.perf_counter() - t0
    captions_list = None
    if plan.captions:
        captions_list = workdir / "captions.ffconcat"
        captions_list.write_text(caption_track(plan, pieces), encoding="utf-8")
    t1 = time.perf_counter()
    measured = two_pass_loudness(src, source, plan, workdir)
    t["loudness_pass1_s"] = time.perf_counter() - t1
    timeout_s = max(900.0, seconds * 15 + source.duration_ms / 1000 * 2)

    def encode(gain_db: float) -> Probe:
        partial = video_out.with_name(video_out.name + ".partial")
        try:
            run(compose_args(src, partial, source, plan, pieces, measured, captions_list, gain_db), timeout_s,
                cwd=workdir)
            result = probe(partial)
            os.replace(partial, video_out)
        finally:
            partial.unlink(missing_ok=True)
        return result

    t2 = time.perf_counter()
    made = encode(0.0)
    t["encode_s"] = time.perf_counter() - t2
    W, H = SIZES[plan.aspect]
    if (made.width, made.height) != (W, H):
        raise MediaToolError("production has the wrong frame size")
    t3 = time.perf_counter()
    loud = {**measure_output(video_out, workdir), "normalized": measured is not None}
    t["measure_s"] = time.perf_counter() - t3
    ceiling = plan.true_peak_max_dbtp
    corrected = None
    first = loud["true_peak_dbtp"]
    if first is not None and first > ceiling:
        # فوق الحدّ بعد الترميز: كسب أدنى بالفارق + الهامش، وترميز واحد آخر، وقياس من جديد
        gain_db = -round(first - ceiling + TRUE_PEAK_MARGIN_DB, 2)
        t5 = time.perf_counter()
        made = encode(gain_db)
        loud = {**measure_output(video_out, workdir), "normalized": measured is not None}
        t["true_peak_reencode_s"] = time.perf_counter() - t5
        final = loud["true_peak_dbtp"]
        if final is not None and final > ceiling:
            video_out.unlink(missing_ok=True)
            raise TruePeakOverCeiling(first, final, ceiling, gain_db)
        corrected = {"first_true_peak_dbtp": first, "ceiling_dbtp": ceiling, "gain_db": gain_db}
    cover = None
    t4 = time.perf_counter()
    if plan.cover_at_ms is not None:
        try:
            cover = make_cover(src, cover_out, source, plan, pieces.cover, workdir)
        except MediaToolError:
            cover = None
    t["cover_s"] = time.perf_counter() - t4
    for p in (pieces.intro, pieces.outro, pieces.logo, pieces.cover, pieces.lower_third, pieces.warning,
              pieces.spacer, captions_list, *pieces.captions):
        if p is not None:
            p.unlink(missing_ok=True)
    return Made(video=made, loudness=loud, cover=cover, timings={k: round(v, 2) for k, v in t.items()},
                true_peak=corrected)


def true_peak_ceiling(job: ProductionJob) -> float:
    """حدّ الذروة الحقيقية على الملف المسلَّم من الـ EDL (`finishing.true_peak_max_dbtp`)."""
    return float((job.edl.get("finishing") or {}).get("true_peak_max_dbtp", -1))


def output_name(job: ProductionJob) -> str:
    """`news_report-horizontal.mp4` أو `vertical_story-vertical.mp4`: من القالب والمقاس وحدهما."""
    return f"{job.template}-{TEMPLATES[job.template]}.mp4"


def cover_name(job: ProductionJob) -> str:
    return f"cover-{TEMPLATES[job.template]}.jpg"


def existing_loudness(path: Path, workdir: Path) -> dict:
    """ناتج رُفع في تسليم سابق: يُقاس من جديد، و`normalized` تعني أن الجسم لم يكن أخفت من −50 LUFS، وهي القاعدة الوحيدة
    التي تتخطى التطبيع، فالناتج المطبَّع عند الهدف والمتخطّى أخفت من الحد."""
    m = measure_output(path, workdir)
    return {**m, "normalized": m["integrated_lufs"] is not None and m["integrated_lufs"] >= NORMALIZE_FLOOR_LUFS}


__all__ = ["Cue", "EdlMismatch", "Made", "ProductionJob", "ProductionPlan", "ProductionRenderer", "TruePeakOverCeiling",
           "Window", "caption_track", "compose_args", "compose_graph", "cover_name", "existing_loudness", "geometry",
           "loudnorm_filter", "make_cover", "make_production", "measure_output", "output_name", "parse_ebur128",
           "parse_loudnorm", "pieces_spec", "plan_production", "stills_and_pieces", "true_peak_ceiling", "true_peak_note",
           "two_pass_loudness"]
