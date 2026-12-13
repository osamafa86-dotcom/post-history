"""مهمة العامل لكل حدث `upload.original_received` / `upload.proxy_received`، متساوية الأثر عند التكرار
(التسليم «مرة على الأقل»):

1. تنزيل تدفقي للكائن إلى مجلد المهمة مع SHA-256 والبصمة الرخيصة في القراءة نفسها.
2. البيانات الفنية (ffprobe)؛ الفشل = `invalid_file`.
3. إبلاغ الخادم (`POST …/verification`). الخادم يقرر الحجم ومطابقة بصمة العميل ويكتب النتيجة.
4. لأصل مرئي تحقق: المصغّرات (إطار ملصق وصفيحة اتصال) في `derived/<material_id>/<file_id>/`. خطوة غير مانعة:
   فشلها يُسجَّل ولا يعيد الحدث ولا يمنع النسخة الخفيفة.
5. لكل أصل مرئي تحقق، حتى حين أرسل الهاتف نسخته الخفيفة: نسخة الخادم 480p من الملف المنزَّل نفسه، تُرفع إلى حاوية
   المشتقات تحت `derived/<material_id>/<file_id>/` ويُبلَّغ بها (`POST …/derivatives`). العمّال اللاحقون (التفريغ)
   يقرؤونها هي لا نسخة الهاتف.
6. للملاحظة الصوتية المتحققة: `audio-16k.m4a` (AAC أحادية 16 kHz بلا وسوم) مشتقًا `kind=audio`، خطوة مانعة كالخطوة 5.

إعادة التسليم بعد تحقق سابق: الجلسة `verified`، فيُعاد البلاغ نفسه، والخادم يعيد النتيجة المسجلة ومعها `file_id`.
إن كانت نسخة الخادم مرفوعة يُعاد تسجيلها كما هي (الخادم يقبل التكرار المطابق) ولا تُرمَّز من جديد فلا تتغير بصمتها،
وإلا تُكمَل الخطوة 5. الأصل يُقرأ فقط، ومجلد المهمة يُحذف في كل الأحوال.
"""

from __future__ import annotations

import logging
import shutil
import tempfile
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from .api import ApiConflict, ApiGone, ApiRejected, FileRef, InternalApi, Session
from .hashing import digest_file, digest_stream
from .probe import InvalidMediaError, Probe, probe
from .align import measure_offset
from .audio import make_speech_audio
from .c2pa import WORKER_VERSION, Signing, sign, source_ref
from .circulated import SIZES, TEMPLATES, OverlayRenderer, RenderJob, TitleOverflow, make_circulated, template_of
from .delivery import build_delivery
from .production import (TEMPLATES as PRODUCTION_TEMPLATES, EdlMismatch, ProductionJob, ProductionRenderer,
                         TruePeakOverCeiling, cover_name, existing_loudness, make_production, output_name,
                         true_peak_ceiling, true_peak_note)
from .export import build_package
from .watermark import make_watermarked_preview
from .proxy import make_proxy
from .render import Segment, render
from .hls import make_hls
from .phash import video_phash
from .stills import opaque_probe, opaque_still, probe_still, still_format, still_thumbnail
from .thumbnails import contact_sheet, poster, timeline_sprite
from .waveform import write_waveform
from .storage import DERIVED_PREFIX, ObjectMissing

log = logging.getLogger("media_worker.jobs")

VERIFY_EVENTS = {"upload.original_received", "upload.proxy_received"}
# النسخة المنتَجة في حزمة التسليم: التصدير النهائي وحده. لا تفريغ ولا ترجمة ولا قائمة لقطات ولا أي مشتق تحريري (R11)،
# ولا نسخة داخلية. العقد لم يعرّف نوع `produced` بعد، فيُرفض كل ما سواه حتى يُعرَّف
PRODUCED_KINDS = frozenset({"produced"})
# ميزانية القرص لنسخة القالب: حجم الأصل + 1 GiB (الطبقة القصيرة والناتج وهامش؛ ADR 0091 البند 5)
RENDER_SCRATCH_MARGIN = 1 << 30
# وللمسودة الآلية: حجم الأصل + 1.5 GiB (المقدّمة والخاتمة ProRes، وصور الترجمة، والناتج والغلاف؛ ADR 0127)
PRODUCTION_SCRATCH_MARGIN = 3 << 29


class ScratchFull(RuntimeError):
    """المساحة الحرة أقل من ميزانية النسخة: لا التقاط ولا إقرار، فيعود الحدث لاحقًا ولا تفشل النسخة."""


class Storage(Protocol):
    def read(self, bucket: str, key: str) -> Iterable[bytes]: ...
    def put_file(self, bucket: str, key: str, path: Path, sha256_hex: str, content_type: str) -> None: ...
    def head(self, bucket: str, key: str) -> int: ...


@dataclass(frozen=True)
class Buckets:
    uploads: str
    derived: str


def proxy_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/proxy-480p.mp4"


def poster_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/poster.jpg"


def contact_sheet_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/contact-sheet.jpg"


def waveform_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/waveform.json"


def speech_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/audio-16k.m4a"


def store_preview_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/preview-watermarked.mp4"


def delivery_key(material_id: str, file_id: str, license_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/delivery/{license_id}.zip"


def produced_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/produced.mp4"


def render_name(job: RenderJob) -> str:
    """اسم الملف من القالب والمقاس وحدهما (`circulated-vertical.mp4`، و`witness-square.mp4` لـ «الشاهد»، ADR 0109)."""
    return f"{template_of(job.template).name}-{job.aspect}.mp4"


def circulated_key(job: RenderJob) -> str:
    """بالمعرّفات وحدها تحت مساحة الأصل (ADR 0091 البند 4)؛ لكل نسخة ملفها، واسمه من القالب والمقاس."""
    return f"{DERIVED_PREFIX}{job.material_id}/{job.source_file_id}/renders/{job.render_id}/{render_name(job)}"


def production_keys(job: ProductionJob) -> tuple[str, str]:
    """المسودة وغلافها بالمعرّفات وحدها تحت مساحة الأصل (ADR 0127)، والاسم من القالب والمقاس."""
    prefix = f"{DERIVED_PREFIX}{job.material_id}/{job.source_file_id}/productions/{job.production_id}/"
    return prefix + output_name(job), prefix + cover_name(job)


def export_key(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/export.zip"


def timeline_prefix(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/timeline/"


def hls_prefix(material_id: str, file_id: str) -> str:
    # تحت مساحة ملف المصدر: الخادم يقبل المشتق في derived/<material_id>/<file_id>/ وحدها (ADR 0006)
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/hls/"


def _download(storage: Storage, bucket: str, key: str, dst: Path):
    """يكتب الكائن إلى ملف محلي ويحسب البصمة في القراءة نفسها."""
    with open(dst, "wb") as fh:
        def tee() -> Iterator[bytes]:
            for chunk in storage.read(bucket, key):
                fh.write(chunk)
                yield chunk
        return digest_stream(tee())


class Jobs:
    def __init__(self, api: InternalApi, storage: Storage, buckets: Buckets, scratch: Path | None = None,
                 enable_hls: bool = False, enable_phash: bool = False, enable_export: bool = False,
                 enable_store_preview: bool = False, watermark_key: bytes = b"", c2pa: Signing | None = None,
                 enable_delivery: bool = False,
                 enable_alignment: bool = False, enable_renders: bool = False,
                 renderer: OverlayRenderer | None = None, enable_productions: bool = False,
                 production_renderer: ProductionRenderer | None = None):
        # الأعلام مطفأة: البصمة الإدراكية حتى يقبلها العقد، والتصدير ومعاينة المتجر حتى شرطي الأمن (العلامة المائية
        # غير القابلة للعكس، ونزع البيانات المضمّنة)
        self.enable_store_preview = enable_store_preview
        self.watermark_key = watermark_key
        # توقيع C2PA للمخرجات التي تغادر المنصة (ADR 0060)؛ None والعلم مطفأ
        self.c2pa = c2pa
        # حزمة تسليم المشتري عند license.delivery_requested حتى يقبل الخادم نوع delivery (#252)
        self.enable_delivery = enable_delivery
        # المحاذاة الصوتية بين نسخة الهاتف والأصل حتى تقبل نقطة الخادم الحقل (#249)
        self.enable_alignment = enable_alignment
        # نسخ قالب «مواد متداولة» من طابور media:renders (ADR 0091)؛ مطفأ في الإنتاج حتى يعيد المالك قرار الترخيص
        self.enable_renders = enable_renders
        self.renderer = renderer
        self.render_scratch_margin = RENDER_SCRATCH_MARGIN
        # المسودة الآلية من الطابور نفسه (ADR 0127)؛ مطفأة حيث نسخ القالب مطفأة (الترخيص)
        self.enable_productions = enable_productions
        self.production_renderer = production_renderer
        self.production_scratch_margin = PRODUCTION_SCRATCH_MARGIN
        self.enable_export = enable_export
        self.enable_hls = enable_hls
        self.enable_phash = enable_phash
        self.api = api
        self.storage = storage
        self.buckets = buckets
        self.scratch = scratch

    def report_failure(self, event: object, result: str) -> str:
        """يبلّغ الخادم بفشل نهائي فتنتقل الجلسة إلى failed بدل أن تبقى completed بلا أثر. الخادم يرد 409 إن كانت
        الجلسة قد قُضي فيها (مثلًا تحققت ثم فشلت النسخة الخفيفة)، فلا يقلب تحققًا ناجحًا إلى فشل."""
        event = event if isinstance(event, dict) else {}
        production_id = (event.get("payload") or {}).get("production_id")
        if event.get("type") == "production.requested" and production_id:
            # كنسخة القالب: ما ليس عيبًا في الأصل ولا في العنوان render_failed بعد المحاولات
            try:
                self.api.fail_production(production_id, "render_failed")
            except ApiConflict:
                return "already-decided"
            except ApiGone:
                return "gone"
            return "reported:failed"
        render_id = (event.get("payload") or {}).get("render_id")
        if event.get("type") == "render.requested" and render_id:
            # النسخة تفشل بسبب مرمّز وحده؛ ما ليس عيبًا في الأصل ولا في العنوان render_failed بعد المحاولات
            try:
                self.api.fail_render(render_id, "render_failed")
            except ApiConflict:
                return "already-decided"
            except ApiGone:
                return "gone"
            return "reported:failed"
        session_id = (event.get("payload") or {}).get("upload_session_id")
        if not session_id:
            return "no-session"
        try:
            reply = self.api.report_verification(session_id, {"result": result})
        except ApiConflict:
            return "already-decided"
        return f"reported:{reply.get('state', '?')}"

    def handle(self, event: dict) -> str:
        """يعيد وصفًا قصيرًا لما حدث (للسجل والاختبارات)."""
        payload = event.get("payload") or {}
        if event.get("type") == "catalog.listing_changed" and self.enable_store_preview:
            # source_file_id الأصل المتحقق لإصدار الإدراج (v0.3)؛ الإدراج بلا أصل مرئي لا معاينة له
            if payload.get("state") != "listed" or not payload.get("source_file_id"):
                return "ignored"
            return self.store_preview(payload["material_id"], payload["source_file_id"])
        if event.get("type") == "license.delivery_requested" and self.enable_delivery:
            return self.delivery(payload["material_id"], payload["source_file_id"], payload["license_id"],
                                 list(payload["deliverables"]), payload.get("produced_file_id"))
        if event.get("type") == "render.requested" and self.enable_renders:
            return self.circulated(payload["render_id"])
        if event.get("type") == "production.requested" and self.enable_productions:
            return self.production(payload["production_id"])
        if event.get("type") == "export.requested" and self.enable_export:
            return self.export(payload["material_id"], payload["source_file_id"])
        session_id = (event.get("payload") or {}).get("upload_session_id")
        if event.get("type") not in VERIFY_EVENTS or not session_id:
            return "ignored"
        return self.process(session_id)

    def process(self, session_id: str) -> str:
        session = self.api.get_session(session_id)
        resume = session.state == "verified" and session.kind in ("original", "voice_note")
        if session.state != "completed" and not resume:
            return f"skip:{session.state}"
        with tempfile.TemporaryDirectory(dir=self.scratch, prefix="job-") as tmp:
            local = Path(tmp) / "source"
            try:
                if not session.storage_key:
                    raise ObjectMissing("no storage key")
                digest = _download(self.storage, self.buckets.uploads, session.storage_key, local)
            except ObjectMissing:
                if resume:
                    return "skip:missing-after-verify"
                self.api.report_verification(session_id, {"result": "storage_error"})
                return "storage_error"

            # الفشل يُبلَّغ بلا بصمة ولا بيانات فنية: لا شيء منه يُخزَّن
            if digest.size_bytes != session.size_bytes:
                if resume:
                    # الخادم تحقّق من هذا الحجم وبصمته؛ اختلافه الآن خلل في التخزين لا حكم على المحتوى، فلا يُبلَّغ «غير صالح»
                    log.warning("stored size differs from the verified session session=%s", session_id)
                    return "skip:size-changed-after-verify"
                self.api.report_verification(session_id, {"result": "invalid_file"})
                return "invalid_file"
            still = None
            try:
                info: Probe = probe(local)
            except InvalidMediaError:
                # ما ليس وسائط زمنية قد يكون صورة ثابتة: أصلٌ يُفحص بمساره وقائمته (stills.py)، وما سواه يُرفض
                found = self._still(session, local)
                if found is None:
                    # لأصل تحقّق الخادم من بصمته (مسار الاستئناف) يحفظ الخادم هذه النتيجة على الملف (`media_check`) ولا يغيّر
                    # حالته؛ ولجلسة لم يُقضَ فيها يفشّلها (ملحق (ب) على ADR 0092). القناة نفسها والحمولة نفسها.
                    self.api.report_verification(session_id, {"result": "invalid_file"})
                    return "invalid_file"
                info, still = found

            body = {"result": "verified", "sha256": digest.sha256, **digest.fingerprint(), "technical": info.to_dict()}
            if self.enable_phash and info.video_codec and still is None:
                try:  # غير مانعة: فشل البصمة لا يُفشل التحقق، والحقل يُترك خارج الجسم
                    body["perceptual_hash"] = video_phash(local)
                except Exception as err:  # noqa: BLE001
                    log.warning("perceptual hash skipped session=%s error=%s", session_id, type(err).__name__)
            result = self.api.report_verification(session_id, body)
            if result.get("state") != "verified":
                return result.get("failure_reason") or "failed"
            if session.kind == "voice_note" and info.audio_codec:
                return "verified" + self._speech(session, result["file_id"], local, info, resume)
            if session.kind == "proxy" and self.enable_alignment and session.original_file_id:
                return "verified" + self._align(session, local, result["file_id"], session.original_file_id,
                                                proxy_side=True)
            if session.kind != "original":
                return "verified"
            file_id, outcome = result["file_id"], "verified"
            if still is not None:
                return outcome + self._still_thumbnail(session, file_id, local, still, info)
            if not resume:
                if info.audio_codec:
                    outcome += self._waveform(session, file_id, local, info)
            proxy_path = None
            key = proxy_key(session.material_id, file_id)
            if info.video_codec and resume and self._exists(key):
                self._register_existing(file_id, "proxy", key, local.with_name("proxy-480p.mp4"))
                return outcome + "+proxy-existing"
            if info.video_codec:
                proxy_path, proxy_info = self._proxy(session, file_id, local, info)
                outcome += "+proxy"
                # المصغّرات من النسخة الخفيفة لا من الأصل: SDR أصلًا وبلا وسوم، وفكّها أرخص
                outcome += self._thumbnails(session, file_id, proxy_path, proxy_info)
                if self.enable_hls:
                    # صور شريط الزمن للمشغّل مع HLS، خلف العلم نفسه
                    outcome += self._hls(session, file_id, proxy_path, proxy_info)
                    outcome += self._timeline(session, file_id, proxy_path, proxy_info)
            if self.enable_alignment and session.proxy_file_id and info.audio_codec:
                # بعد النسخة الخفيفة: القياس لا يؤخر جاهزية المعاينة
                outcome += self._align(session, local, session.proxy_file_id, file_id, proxy_side=False)
            return outcome

    @staticmethod
    def _still(session: Session, local: Path) -> tuple[Probe, str] | None:
        """صورة الأصل الثابتة: JPEG أو PNG تُفحص وتُصغَّر، وHEIC وRAW تُقبل بلا فك (`opaque`). لغير الأصل لا صورة."""
        if session.kind != "original":
            return None
        kind = still_format(local)
        if kind:
            try:
                return probe_still(local, kind), kind
            except InvalidMediaError:
                return None
        container = opaque_still(local)
        return (opaque_probe(container), "opaque") if container else None

    def _still_thumbnail(self, session: Session, file_id: str, local: Path, kind: str, info: Probe) -> str:
        """مصغّرة الصورة مسجّلةً مشتقًا من أصلها بمفتاح ملصق الفيديو نفسه. غير مانعة: أي فشل يُسجَّل ويُترك."""
        if kind == "opaque":
            return "+no-preview"
        key = poster_key(session.material_id, file_id)
        try:
            thumb = still_thumbnail(local, local.with_name("poster.jpg"), kind, info)
            d = digest_file(thumb.path)
            self.storage.put_file(self.buckets.derived, key, thumb.path, d.sha256, "image/jpeg")
        except Exception as err:  # noqa: BLE001
            log.warning("still thumbnail skipped file=%s error=%s", file_id, type(err).__name__)
            return "+thumbnails-failed"
        ok = self._register(file_id, {
            "kind": "thumbnail", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
            "mime_type": "image/jpeg",
            "technical": {"duration_ms": 0, "start_pts_us": 0, "width": thumb.width, "height": thumb.height,
                          "container": "jpeg", "video_codec": "mjpeg"},
        })
        return "+thumbnails" if ok else "+thumbnails-unregistered"

    def _align(self, session: Session, local: Path, proxy_file_id: str, original_file_id: str,
               proxy_side: bool) -> str:
        """يقيس إزاحة نسخة الهاتف عن الأصل وينزّل الملف الآخر من التخزين. غير مانعة: الفشل لا يعيد الحدث."""
        try:
            other_id = original_file_id if proxy_side else proxy_file_id
            ref = self.api.get_file(other_id)
            want = "original" if proxy_side else "proxy"
            if ref.material_id != session.material_id or ref.kind != want or ref.state != "verified":
                raise ValueError("counterpart must be the material's verified file")
            other = local.with_name("counterpart")
            if _download(self.storage, self.buckets.uploads, ref.storage_key, other).sha256 != ref.sha256:
                raise ValueError("counterpart does not match its recorded hash")
            proxy, original = (local, other) if proxy_side else (other, local)
            m = measure_offset(proxy, original)
            self.api.put_alignment(proxy_file_id, {
                "original_file_id": original_file_id, "offset_ms": int(round(m["offset_ms"])),
                "confidence": min(1.0, max(0.0, m["confidence"])), "margin": min(1.0, max(0.0, m["margin"])),
                "reliable": bool(m["reliable"]),
            })
        except Exception as err:  # noqa: BLE001
            log.warning("alignment skipped session=%s error=%s", session.id, type(err).__name__)
            return "+align-failed"
        return "+align" if m["reliable"] else "+align-unreliable"

    def _register(self, file_id: str, body: dict) -> bool:
        """تسجيل مشتق غير مانع: نوع لا يقبله الخادم بعد (422) أو مسجّل بغيره (409) لا يعيد الحدث."""
        try:
            self.api.add_derivative(file_id, body)
            return True
        except (ApiRejected, ApiConflict) as err:
            log.warning("derivative not registered kind=%s file=%s error=%s", body["kind"], file_id,
                        type(err).__name__)
            return False

    def _waveform(self, session: Session, file_id: str, local: Path, info: Probe) -> str:
        try:
            path = write_waveform(local, local.with_name("waveform.json"), info.duration_ms)
            d = digest_file(path)
            key = waveform_key(session.material_id, file_id)
            self.storage.put_file(self.buckets.derived, key, path, d.sha256, "application/json")
        except Exception as err:  # noqa: BLE001
            log.warning("waveform skipped file=%s error=%s", file_id, type(err).__name__)
            return "+waveform-failed"
        ok = self._register(file_id, {"kind": "audio", "storage_key": key, "sha256": d.sha256,
                                      "size_bytes": d.size_bytes,
                                      "technical": {"duration_ms": info.duration_ms, "start_pts_us": info.start_pts_us,
                                                    "container": "json"}})
        return "+waveform" if ok else "+waveform-unregistered"

    def _hls(self, session: Session, file_id: str, proxy_path: Path, proxy_info: Probe) -> str:
        try:
            files = make_hls(proxy_path, proxy_path.with_name("hls"), proxy_info.duration_ms)
            prefix = hls_prefix(session.material_id, file_id)
            for f in files:
                ctype = {"m3u8": "application/vnd.apple.mpegurl", "m4s": "video/iso.segment"}.get(
                    f.suffix.lstrip("."), "video/mp4")
                self.storage.put_file(self.buckets.derived, prefix + f.name, f, digest_file(f).sha256, ctype)
        except Exception as err:  # noqa: BLE001
            log.warning("hls skipped file=%s error=%s", file_id, type(err).__name__)
            return "+hls-failed"
        d = digest_file(files[0])
        ok = self._register(file_id, {"kind": "hls", "storage_key": prefix + files[0].name, "sha256": d.sha256,
                                      "size_bytes": d.size_bytes, "technical": proxy_info.to_dict()})
        return "+hls" if ok else "+hls-unregistered"

    def _timeline(self, session: Session, file_id: str, proxy_path: Path, proxy_info: Probe) -> str:
        """صور شريط الزمن للمشغّل من النسخة الخفيفة. غير مانعة ولا تُسجَّل: اسمان ثابتان بجوار HLS."""
        try:
            prefix = timeline_prefix(session.material_id, file_id)
            for f in timeline_sprite(proxy_path, proxy_path.with_name("timeline"), proxy_info):
                ctype = "text/vtt" if f.suffix == ".vtt" else "image/jpeg"
                self.storage.put_file(self.buckets.derived, prefix + f.name, f, digest_file(f).sha256, ctype)
        except Exception as err:  # noqa: BLE001
            log.warning("timeline skipped file=%s error=%s", file_id, type(err).__name__)
            return "+timeline-failed"
        return "+timeline"

    def _thumbnails(self, session: Session, file_id: str, proxy: Path, info: Probe) -> str:
        """من النسخة الخفيفة بعد بنائها، مصغّرة واحدة مسجّلة لكل أصل. غير مانعة: أي فشل يُسجَّل ويُترك."""
        try:
            made = [(poster(proxy, proxy.with_name("poster.jpg"), info), poster_key(session.material_id, file_id)),
                    (contact_sheet(proxy, proxy.with_name("contact-sheet.jpg"), info),
                     contact_sheet_key(session.material_id, file_id))]
            for thumb, key in made:
                d = digest_file(thumb.path)
                self.storage.put_file(self.buckets.derived, key, thumb.path, d.sha256, "image/jpeg")
        except Exception as err:  # noqa: BLE001
            log.warning("thumbnails skipped file=%s error=%s", file_id, type(err).__name__)
            return "+thumbnails-failed"
        (poster_thumb, key), _ = made
        d = digest_file(poster_thumb.path)
        # الصفيحة بجوار الملصق باسم ثابت؛ يُسجَّل الملصق وحده لأن (derived_from_id، kind) فريد في الخادم
        if not self._register(file_id, {
            "kind": "thumbnail", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
            "mime_type": "image/jpeg",  # إلزامي للمصغّرة في العقد؛ غيابه كان سبب رفض التسجيل (422)
            "technical": {"duration_ms": 0, "start_pts_us": round((poster_thumb.at_s or 0) * 1_000_000),
                          "width": poster_thumb.width, "height": poster_thumb.height,
                          "container": "jpeg", "video_codec": "mjpeg"},
        }):
            return "+thumbnails-unregistered"
        return "+thumbnails"

    def _exists(self, key: str) -> bool:
        try:
            self.storage.head(self.buckets.derived, key)
            return True
        except ObjectMissing:
            return False

    def _register_existing(self, file_id: str, kind: str, key: str, out: Path) -> None:
        """رُفع في تسليم سابق ولم يُقَرّ الحدث (تعطل بعد الرفع أو قبل الإقرار): يُنزَّل ويُسجَّل كما هو."""
        d = _download(self.storage, self.buckets.derived, key, out)
        self.api.add_derivative(file_id, {
            "kind": kind, "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
            "technical": probe(out).to_dict(),
        })

    def _source(self, material_id: str, file_id: str, dst: Path, ref: FileRef | None = None) -> FileRef:
        """ينزّل الأصل المتحقق لمشتق عند الطلب ويطابق بصمته المسجلة؛ غير ذلك خطأ نهائي لا يُعاد."""
        ref = ref or self.api.get_file(file_id)
        if ref.material_id != material_id or ref.kind != "original" or ref.state != "verified" or not ref.sha256:
            raise ValueError("source must be the material's verified original")
        if _download(self.storage, self.buckets.uploads, ref.storage_key, dst).sha256 != ref.sha256:
            raise ValueError("original does not match its recorded hash")
        return ref

    def store_preview(self, material_id: str, file_id: str) -> str:
        """معاينة المتجر من الأصل المتحقق عند الإدراج. مكررة الأثر: إعادة الإدراج أو التسليم تعيد تسجيل المرفوعة."""
        key = store_preview_key(material_id, file_id)
        with tempfile.TemporaryDirectory(dir=self.scratch, prefix="job-") as tmp:
            out = Path(tmp) / "preview-watermarked.mp4"
            if self._exists(key):
                self._register_existing(file_id, "watermarked_preview", key, out)
                return "store-preview-existing"
            local = Path(tmp) / "source"
            ref = self._source(material_id, file_id, local)
            info = probe(local)
            built = out.with_name("preview-unsigned.mp4") if self.c2pa else out
            made = make_watermarked_preview(local, built, info, self.watermark_key, material_id)
            if self.c2pa:
                # بعد العلامة: أي إعادة ترميز بعد التوقيع تكسر البيان
                self._sign(built, out, ref, ["c2pa.transcoded", "c2pa.edited"])
            d = digest_file(out)
            self.storage.put_file(self.buckets.derived, key, out, d.sha256, "video/mp4")
            self.api.add_derivative(file_id, {
                "kind": "watermarked_preview", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
                "technical": made.to_dict(),
            })
        return "store-preview"

    def circulated(self, render_id: str) -> str:
        """نسخة قالب «مواد متداولة» (ADR 0091) أو «الشاهد» (ADR 0109) من الأصل المتحقق كاملًا. الالتقاط قبل أي عمل،
        والنجاح بتسجيل المشتق `circulated_render` بـ `render_id`. عيب الأصل `source_unavailable` وسطر لا يتّسع
        `title_overflow`، نهائيان؛ وغيرهما يُعاد حتى حدّ المحاولات ثم `render_failed`. المرفوعة في تسليم سابق تُسجَّل كما
        هي بلا رسم جديد."""
        if self.renderer is None:
            raise ValueError("renders need the render image (overlay renderer)")
        job = RenderJob.from_api(self.api.get_render(render_id))
        if job.state in ("ready", "failed"):
            return f"render-skip:{job.state}"
        if job.template not in TEMPLATES:
            # قالب لا تعرفه هذه الصورة (العقد أحدث منها): فشل نهائي قبل الالتقاط، لا إعادة ولا قالب بديل
            return self._fail_render(job, "render_failed")
        try:
            ref = self.api.get_file(job.source_file_id)
        except ApiGone:
            return self._fail_render(job, "source_unavailable")
        need = (ref.size_bytes or 0) + self.render_scratch_margin
        if shutil.disk_usage(self.scratch or tempfile.gettempdir()).free < need:
            raise ScratchFull("scratch below the render budget")
        try:
            self.api.start_render(render_id)
        except ApiConflict:
            return "render-skip:finished"
        key = circulated_key(job)
        with tempfile.TemporaryDirectory(dir=self.scratch, prefix="job-") as tmp:
            work = Path(tmp)
            out = work / render_name(job)
            if self._exists(key):
                d = _download(self.storage, self.buckets.derived, key, out)
                made, outcome = probe(out), "render-existing"
            else:
                local = work / "source"
                try:
                    self._source(job.material_id, job.source_file_id, local, ref)
                    info = probe(local)
                except (ObjectMissing, ValueError, InvalidMediaError):
                    return self._fail_render(job, "source_unavailable")
                try:
                    made = make_circulated(local, out, info, job, self.renderer, work)
                except TitleOverflow:
                    return self._fail_render(job, "title_overflow")
                d = digest_file(out)
                self.storage.put_file(self.buckets.derived, key, out, d.sha256, "video/mp4")
                outcome = "render"
            self.api.add_derivative(job.source_file_id, {
                "kind": "circulated_render", "render_id": job.render_id, "storage_key": key, "sha256": d.sha256,
                "size_bytes": d.size_bytes, "mime_type": "video/mp4", "technical": made.to_dict(),
            })
        return outcome

    def _fail_render(self, job: RenderJob, reason: str) -> str:
        try:
            self.api.fail_render(job.render_id, reason)
        except ApiConflict:
            return "render-skip:finished"
        return f"render-failed:{reason}"

    def production(self, production_id: str) -> str:
        """المسودة الآلية (ADR 0127) من الأصل المتحقق بالـ EDL الذي جمّعه الخادم. الالتقاط قبل أي عمل، والنجاح ببلاغ
        الإكمال (الملفان والجهارة المقيسة معًا). عيب الأصل `source_unavailable` وعنوان لا يتّسع `title_overflow` و EDL
        لا يتسق `render_failed`، نهائية؛ وغيرها يُعاد حتى حدّ المحاولات ثم `render_failed`. المرفوعة في تسليم سابق تُسجَّل
        كما هي بلا رسم جديد، وجهارتها تُقاس منها."""
        if self.production_renderer is None:
            raise ValueError("productions need the render image (production renderer)")
        job = ProductionJob.from_api(self.api.get_production(production_id))
        if job.state in ("ready", "failed"):
            return f"production-skip:{job.state}"
        if job.template not in PRODUCTION_TEMPLATES:
            # قالب لا تعرفه هذه الصورة (العقد أحدث منها): فشل نهائي قبل الالتقاط، لا قالب بديل
            return self._fail_production(job, "render_failed")
        try:
            ref = self.api.get_file(job.source_file_id)
        except ApiGone:
            return self._fail_production(job, "source_unavailable")
        need = (ref.size_bytes or 0) + self.production_scratch_margin
        if shutil.disk_usage(self.scratch or tempfile.gettempdir()).free < need:
            raise ScratchFull("scratch below the production budget")
        try:
            self.api.start_production(production_id)
        except ApiConflict:
            return "production-skip:finished"
        video_key, cover_key = production_keys(job)
        with tempfile.TemporaryDirectory(dir=self.scratch, prefix="job-") as tmp:
            work = Path(tmp)
            video, cover = work / output_name(job), work / cover_name(job)
            reuse = None
            if self._exists(video_key):
                v = _download(self.storage, self.buckets.derived, video_key, video)
                loudness = existing_loudness(video, work)
                tp = loudness["true_peak_dbtp"]
                # مرفوع قبل ضمان الذروة وفوق حدّها لا يُسجَّل: يُرسم من جديد ويحلّ محلّه
                if tp is None or tp <= true_peak_ceiling(job):
                    reuse = (v, probe(video), loudness)
            if reuse:
                v, made, loudness = reuse
                c = _download(self.storage, self.buckets.derived, cover_key, cover) if self._exists(cover_key) else None
                # JPEG لا يقرؤه `probe` المحصَّن؛ مقاسه مقاس القالب
                cover_size = SIZES[PRODUCTION_TEMPLATES[job.template]] if c else None
                outcome = "production-existing"
            else:
                local = work / "source"
                try:
                    self._source(job.material_id, job.source_file_id, local, ref)
                    info = probe(local)
                except (ObjectMissing, ValueError, InvalidMediaError):
                    return self._fail_production(job, "source_unavailable")
                if info.video_codec is None:
                    return self._fail_production(job, "source_unavailable")
                try:
                    result = make_production(local, video, cover, info, job, self.production_renderer, work)
                except TitleOverflow:
                    return self._fail_production(job, "title_overflow")
                except EdlMismatch:
                    return self._fail_production(job, "render_failed")
                except TruePeakOverCeiling as err:
                    # لا تُسلَّم مسودة فوق حدّ الذروة: السبب المرمّز render_failed، وسطر السجل يسمّي الذروة بأرقامها
                    return self._fail_production(job, "render_failed", str(err))
                local.unlink(missing_ok=True)
                made, loudness, cover_size = result.video, result.loudness, result.cover
                v = digest_file(video)
                c = digest_file(cover) if cover_size else None
                # الغلاف أولًا: المسودة المرفوعة علامة التسليم السابق، فلا تُرفع قبل غلافها
                if c:
                    self.storage.put_file(self.buckets.derived, cover_key, cover, c.sha256, "image/jpeg")
                self.storage.put_file(self.buckets.derived, video_key, video, v.sha256, "video/mp4")
                outcome = "production"
                if tp_fix := result.true_peak:
                    # القياس الأول والكسب المطبَّق في سطر السجل، أرقامًا؛ والمرسَل قياس الملف المسلَّم
                    outcome += "; " + true_peak_note(tp_fix["first_true_peak_dbtp"], tp_fix["ceiling_dbtp"],
                                                     tp_fix["gain_db"], loudness["true_peak_dbtp"],
                                                     loudness["integrated_lufs"])
            body = {
                "video": {"storage_key": video_key, "sha256": v.sha256, "size_bytes": v.size_bytes,
                          "mime_type": "video/mp4", "technical": made.to_dict()},
                "loudness": loudness,
            }
            if c and cover_size:
                # بلا غلاف يغيب المفتاح (`MediaProductionCompletion.cover`)
                body["cover"] = {"storage_key": cover_key, "sha256": c.sha256, "size_bytes": c.size_bytes,
                                 "mime_type": "image/jpeg",
                                 "technical": {"width": cover_size[0], "height": cover_size[1]}}
            try:
                self.api.complete_production(production_id, body)
            except ApiConflict:
                # سُجّل إكمال بملفات أخرى أو فشلٌ قبله: انتهت المسودة، ولا يُعاد الحدث
                return "production-skip:finished"
        return outcome

    def _fail_production(self, job: ProductionJob, reason: str, note: str = "") -> str:
        try:
            self.api.fail_production(job.production_id, reason)
        except ApiConflict:
            return "production-skip:finished"
        return f"production-failed:{reason}" + (f"; {note}" if note else "")

    def _sign(self, src: Path, dst: Path, ref: FileRef, actions: list[str]) -> None:
        assert self.c2pa is not None and ref.sha256
        sign(src, dst, signer=self.c2pa.signer, title=dst.name, actions=actions, publisher=self.c2pa.publisher,
             source=source_ref(self.c2pa.source_secret, ref.sha256), version=WORKER_VERSION)

    def delivery(self, material_id: str, file_id: str, license_id: str, deliverables: list[str],
                 produced_file_id: str | None) -> str:
        """حزمة تسليم ترخيص من الأصل المتحقق، وملفاتها موقَّعة C2PA حين يُفعَّل. لكل ترخيص حزمته؛ إعادة التسليم
        تسجّل المرفوعة كما هي. `technical` المشتق هو `technical` الأصل كما في التصدير."""
        key = delivery_key(material_id, file_id, license_id)
        with tempfile.TemporaryDirectory(dir=self.scratch, prefix="job-") as tmp:
            local = Path(tmp) / "source"
            ref = self._source(material_id, file_id, local)
            info = probe(local)
            out = Path(tmp) / "delivery.zip"
            if self._exists(key):
                d = _download(self.storage, self.buckets.derived, key, out)
                outcome = "delivery-existing"
            else:
                extras = {}
                if "produced" in deliverables:
                    extras["produced"] = (self._produced(material_id, produced_file_id, Path(tmp)) if produced_file_id
                                          else self._render_produced(material_id, file_id, ref, local, info, Path(tmp)))

                def sign(path: Path, actions: list[str]) -> Path:
                    signed = path.with_name("c2pa-" + path.name)
                    self._sign(path, signed, ref, actions)
                    return signed

                build_delivery(out, original=local, info=info, license_id=license_id, sha256=ref.sha256,
                               deliverables=deliverables, extras=extras, sign=sign if self.c2pa else None)
                d = digest_file(out)
                self.storage.put_file(self.buckets.derived, key, out, d.sha256, "application/zip")
                outcome = "delivery"
            self.api.add_derivative(file_id, {
                "kind": "delivery", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
                "mime_type": "application/zip", "license_id": license_id, "technical": info.to_dict(),
            })
        return outcome

    def _render_produced(self, material_id: str, file_id: str, ref: FileRef, local: Path, info: Probe,
                         tmp: Path) -> Path:
        """النسخة المنتَجة بلا محرر: `render` للأصل كاملًا (H.264 SDR، الاتجاه مطبّق، بلا وسوم ولا ترجمة ولا تفريغ
        محروق، R11)، موقَّعة C2PA حين يُفعَّل، ومسجَّلة `kind=produced`. واحدة لكل أصل؛ المرفوعة تُسجَّل كما هي."""
        key = produced_key(material_id, file_id)
        out = tmp / "produced.mp4"
        if self._exists(key):
            d = _download(self.storage, self.buckets.derived, key, out)
            made = probe(out)
        else:
            built = out.with_name("produced-unsigned.mp4") if self.c2pa else out
            made = render(local, built, info, [Segment(info.start_pts_us, info.start_pts_us + info.duration_ms * 1000)])
            if self.c2pa:
                self._sign(built, out, ref, ["c2pa.transcoded"] + (["c2pa.color_adjustments"] if info.hdr else []))
            d = digest_file(out)
            self.storage.put_file(self.buckets.derived, key, out, d.sha256, "video/mp4")
        self.api.add_derivative(file_id, {
            "kind": "produced", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
            "mime_type": "video/mp4", "technical": made.to_dict(),
        })
        return out

    def _produced(self, material_id: str, produced_file_id: str, tmp: Path) -> Path:
        """النسخة المنتَجة مشتق مخزَّن للمادة نفسها؛ تُطابق بصمتها قبل أن تدخل الحزمة."""
        ref = self.api.get_file(produced_file_id)
        if ref.kind not in PRODUCED_KINDS:
            raise ValueError(f"file kind {ref.kind!r} cannot be delivered as produced")
        if ref.material_id != material_id or ref.state != "verified" or not ref.sha256 \
                or not ref.storage_key.startswith(f"{DERIVED_PREFIX}{material_id}/"):
            raise ValueError("produced file must be a verified derivative of the same material")
        dst = tmp / f"produced{Path(ref.storage_key).suffix or '.mp4'}"
        if _download(self.storage, self.buckets.derived, ref.storage_key, dst).sha256 != ref.sha256:
            raise ValueError("produced file does not match its recorded hash")
        return dst

    def export(self, material_id: str, file_id: str) -> str:
        """حزمة المونتاج عند الطلب (`export.requested`). `technical` المشتق هو `technical` الأصل كما يطلب العقد، فيُنزَّل
        الأصل دائمًا؛ الحزمة المرفوعة في تسليم سابق تُسجَّل كما هي بلا بناء جديد. النسخة الخفيفة تدخل إن وُجدت."""
        key = export_key(material_id, file_id)
        with tempfile.TemporaryDirectory(dir=self.scratch, prefix="job-") as tmp:
            local = Path(tmp) / "source"
            ref = self._source(material_id, file_id, local)
            info = probe(local)
            if not info.video_codec:
                raise ValueError("export needs a video original")
            out = Path(tmp) / "export.zip"
            if self._exists(key):
                d = _download(self.storage, self.buckets.derived, key, out)
                outcome = "export-existing"
            else:
                proxy = Path(tmp) / "proxy.mp4"
                if self._exists(proxy_key(material_id, file_id)):
                    _download(self.storage, self.buckets.derived, proxy_key(material_id, file_id), proxy)
                else:
                    proxy = None
                build_package(out, original=local, info=info, material_id=material_id, file_id=file_id,
                              sha256=ref.sha256, size_bytes=local.stat().st_size, proxy=proxy)
                d = digest_file(out)
                self.storage.put_file(self.buckets.derived, key, out, d.sha256, "application/zip")
                outcome = "export"
            self.api.add_derivative(file_id, {
                "kind": "export", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
                "mime_type": "application/zip", "technical": info.to_dict(),
            })
        return outcome

    def _speech(self, session: Session, file_id: str, local: Path, info: Probe, resume: bool) -> str:
        """مانعة كالنسخة الخفيفة: فشلها يعيد الحدث، والاستئناف يعيد تسجيل المرفوعة كما هي."""
        out = local.with_name("audio-16k.m4a")
        key = speech_key(session.material_id, file_id)
        if resume and self._exists(key):
            self._register_existing(file_id, "audio", key, out)
            return "+audio-existing"
        made = make_speech_audio(local, out, info)
        d = digest_file(out)
        self.storage.put_file(self.buckets.derived, key, out, d.sha256, "audio/mp4")
        self.api.add_derivative(file_id, {
            "kind": "audio", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
            "technical": made.to_dict(),
        })
        return "+audio"

    def _proxy(self, session: Session, file_id: str, local: Path, info: Probe) -> tuple[Path, Probe]:
        out = local.with_name("proxy-480p.mp4")
        made = make_proxy(local, out, info)
        d = digest_file(out)
        key = proxy_key(session.material_id, file_id)
        self.storage.put_file(self.buckets.derived, key, out, d.sha256, "video/mp4")
        self.api.add_derivative(file_id, {
            "kind": "proxy", "storage_key": key, "sha256": d.sha256, "size_bytes": d.size_bytes,
            "technical": made.to_dict(),
        })
        return out, made
