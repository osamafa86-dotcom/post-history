"""الخدمة: تستهلك Redis Stream `media:events` بمجموعة مستهلكين وتشغّل `Jobs` لكل حدث (ADR 0006).

- `XREADGROUP` للجديد و`XAUTOCLAIM` لما علق عند مستهلك توقف (بعد `MEDIA_CLAIM_IDLE_MS`).
- النجاح أو التجاوز ← `XACK`. العطل المؤقت ← بلا تأكيد فيُعاد لاحقًا.
- الملف غير الصالح فعلًا (`InvalidMediaError`، `ProxyTimingError`): يُبلَّغ الخادم بـ `invalid_file`، ثم يُنقل الحدث إلى
  `media:dead` مع السبب ويُؤكد، فلا يحجب حدث معطوب الطابور ولا يختفي بصمت.
- ما ليس عيبًا في الملف (تجاوز `MEDIA_MAX_DELIVERIES` تسليمًا لعطل مؤقت: تخزين لا يُبلَغ، قرص مؤقت ممتلئ، مهلة أداة الفحص، 5xx
  من الخادم؛ أو رفض نهائي من الخادم أو خطأ غير متوقع عندنا): يُعزل الحدث في `media:dead` بسببه **دون بلاغ فشل للخادم**، كخطأ
  التهيئة، فتبقى جلسة الرفع `completed` وأصلها في التخزين، ويُكتب سطر خطأ للتنبيه. بعد زوال العطل يعيده
  `python -m media_worker requeue-dead <السبب>` (مثلًا `max_deliveries`) إلى الطابور (ملحق 2026-12-10 على ADR 0006). نسخة القالب
  والمسودة الآلية وحدهما تُبلَّغان `render_failed`: فشلهما لا يمس أصلًا، ويُطلبان من جديد.
- رفض المصادقة (401/403/404) خطأ تهيئة لا حكم على الحدث: يُعاد الحدث نفسه بتراجع أسّي حتى `MEDIA_AUTH_BACKOFF_MAX_S`
  دون إقرار ودون احتساب محاولة، فيمر تدوير `MEDIA_WORKER_TOKEN` دون فقد أحداث. إن طال (مجموع الانتظار ≥
  `MEDIA_AUTH_ISOLATE_AFTER_S`) يُعزل الحدث في `media:dead` بسبب `config_error` دون إبلاغ الخادم بفشل (الملف بريء)،
  ويتابع العامل؛ بعد إصلاح التهيئة يعيده `python -m media_worker requeue-dead config_error` إلى الطابور.
- 410 (`media_resource_gone`: الرمز صحيح والجلسة أو الملف غير موجود) ← `media:dead` بسبب `gone` فورًا، بلا إعادة
  محاولة وبلا إبلاغ (لا شيء يُبلَّغ عنه).
- عند الإقلاع تُحذف مجلدات مهام قديمة في `/scratch` تركها عامل قُتل أثناء مهمة.
- السجل: معرّف الحدث ونوعه والنتيجة فقط؛ لا حمولة ولا مفاتيح تخزين ولا رسائل ffmpeg.
- `serve --queue renders` (حاوية `media-render`، ADR 0091): الطابور `media:renders` بمجموعة `render`، وطبقة القالب من
  الصورة نفسها؛ نقصها يمنع الإقلاع والعلم مفعّل. الموتى في `media:dead` نفسه بحقل `stream`، وتعيدهم `requeue-dead`
  إلى طابورهم. والمسودة الآلية (`production.requested`، ADR 0127) في الطابور نفسه خلف `MEDIA_ENABLE_PRODUCTIONS`،
  بمرسمها `render/production.mjs` من الصورة نفسها، وتُبلَّغ `render_failed` حين تُعزل كنسخة القالب.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import signal
import socket
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import redis

from .api import REQUEST_ID, ApiAuthError, ApiConflict, ApiGone, ApiRejected, InternalApi
from .c2pa import Signing, signing_from_env
from .circulated import OverlayRenderer
from .production import ProductionRenderer
from .jobs import VERIFY_EVENTS, Buckets, Jobs
from .metrics import Metrics
from .probe import InvalidMediaError
from .proxy import ProxyTimingError
from .storage import S3Storage

log = logging.getLogger("media_worker.service")

STREAM = "media:events"
DEAD = "media:dead"
GROUP = "media"
# نسخ القالب في طابورها وحاويتها: النسخة دقائق من المعالج فلا تؤخّر معاينات المواد الجديدة (ADR 0091 البند 5)
RENDER_STREAM = "media:renders"
RENDER_GROUP = "render"
QUEUES = {"events": (STREAM, GROUP), "renders": (RENDER_STREAM, RENDER_GROUP)}
# أخطاء لا تزول بإعادة المحاولة على الملف نفسه
# (فشل ffmpeg قد يكون نفاد ذاكرة أو مهلة، فيُعاد حتى MEDIA_MAX_DELIVERIES ثم يُنقل إلى media:dead)
PERMANENT = (ApiRejected, ApiConflict, InvalidMediaError, ProxyTimingError, ValueError, KeyError)
# ما يدل على ملف غير صالح فعلًا: وحده يُبلَّغ للخادم فشلًا (`invalid_file`). ما سواه يُعزل بلا بلاغ (ملحق 2026-12-10 على ADR 0006)
FILE_FAULTS = (InvalidMediaError, ProxyTimingError)
AUTH_BACKOFF_FIRST_S = 1.0
# العطل المؤقت (تخزين، شبكة، 5xx) يُعاد في مكانه بهذه المهل قبل أن يُترك الحدث معلّقًا لمهلة الأخذ (ADR 0006، تعديل 2026-11-11):
# انقطاع ثوانٍ لا يؤخر المعاينة ربع ساعة. المهام قابلة للإعادة، والأصل لا يُمس في أي محاولة.
TRANSIENT_RETRY_DELAYS_S = (1.0, 5.0, 30.0)


def clean_scratch(scratch: Path) -> int:
    """يحذف مجلدات المهام (`job-*`) المتروكة؛ يُستدعى عند الإقلاع قبل أي مهمة، فلا يمس مهمة جارية."""
    removed = 0
    for d in scratch.glob("job-*"):
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
            removed += 1
    return removed


@dataclass(frozen=True)
class Config:
    # repr=False: الحقول السرية لا تظهر في repr ولا في أي استثناء أو سجل يطبع الإعداد
    redis_url: str = field(repr=False)
    api_url: str
    token: str = field(repr=False)
    s3_endpoint: str
    s3_region: str
    s3_access_key: str = field(repr=False)
    s3_secret_key: str = field(repr=False)
    bucket_uploads: str
    bucket_derived: str
    scratch: Path
    consumer: str
    block_ms: int = 5000
    claim_idle_ms: int = 15 * 60 * 1000
    max_deliveries: int = 5
    auth_backoff_max_s: float = 300.0
    auth_isolate_after_s: float = 1800.0
    enable_hls: bool = False
    enable_phash: bool = False
    enable_export: bool = False
    enable_store_preview: bool = False
    enable_delivery: bool = False
    enable_alignment: bool = False
    # نسخ قالب «مواد متداولة» (ADR 0091): مطفأ افتراضيًا، ويجوز في المعاينة والتجربة الميدانية وحدهما
    enable_renders: bool = False
    # المسودة الآلية (ADR 0127): الشرط نفسه (ترخيص Remotion)، مطفأة افتراضيًا
    enable_productions: bool = False
    # تصحيح اللون في المسودة: `off` وحده حتى يُقاس أنه لا يضر (التطبيع وحده يجري دائمًا)
    production_color: str = "off"
    watermark_key: bytes = field(default=b"", repr=False)
    # توقيع C2PA (ADR 0060) خلف MEDIA_ENABLE_C2PA؛ الإعداد الناقص يرفض الإقلاع
    c2pa: Signing | None = None
    # عنوان المجمّع المستضاف ذاتيًا (ADR 0027)؛ غيابه = لا مقاييس تخرج من العامل
    otlp_endpoint: str | None = None

    @classmethod
    def from_env(cls) -> Config:
        e = os.environ
        return cls(
            redis_url=e["REDIS_URL"], api_url=e["MEDIA_API_URL"], token=e["MEDIA_WORKER_TOKEN"],
            s3_endpoint=e["S3_ENDPOINT"], s3_region=e.get("S3_REGION", "auto"),
            s3_access_key=e["S3_ACCESS_KEY"], s3_secret_key=e["S3_SECRET_KEY"],
            bucket_uploads=e["S3_BUCKET_UPLOADS"], bucket_derived=e["S3_BUCKET_MEDIA"],
            scratch=Path(e.get("MEDIA_SCRATCH_DIR", "/scratch")),
            consumer=e.get("MEDIA_CONSUMER", socket.gethostname()),
            claim_idle_ms=int(e.get("MEDIA_CLAIM_IDLE_MS", 15 * 60 * 1000)),
            max_deliveries=int(e.get("MEDIA_MAX_DELIVERIES", 5)),
            auth_backoff_max_s=float(e.get("MEDIA_AUTH_BACKOFF_MAX_S", 300)),
            auth_isolate_after_s=float(e.get("MEDIA_AUTH_ISOLATE_AFTER_S", 1800)),
            enable_hls=e.get("MEDIA_ENABLE_HLS", "false").lower() == "true",
            enable_phash=e.get("MEDIA_ENABLE_PHASH", "false").lower() == "true",
            enable_export=e.get("MEDIA_ENABLE_EXPORT", "false").lower() == "true",
            enable_store_preview=e.get("MEDIA_ENABLE_STORE_PREVIEW", "false").lower() == "true",
            enable_delivery=e.get("MEDIA_ENABLE_DELIVERY", "false").lower() == "true",
            enable_alignment=e.get("MEDIA_ENABLE_ALIGNMENT", "false").lower() == "true",
            enable_renders=e.get("MEDIA_ENABLE_RENDERS", "false").lower() == "true",
            enable_productions=e.get("MEDIA_ENABLE_PRODUCTIONS", "false").lower() == "true",
            production_color=e.get("PRODUCTION_COLOR", "off").lower(),
            watermark_key=e.get("MEDIA_WATERMARK_KEY", "").encode(),
            c2pa=signing_from_env(dict(e)),
            otlp_endpoint=e.get("OTEL_EXPORTER_OTLP_ENDPOINT") or None,
        )


class Service:
    def __init__(self, r: redis.Redis, jobs: Jobs, consumer: str, block_ms: int = 5000,
                 claim_idle_ms: int = 15 * 60 * 1000, max_deliveries: int = 5, auth_backoff_max_s: float = 300.0,
                 sleep=time.sleep, auth_isolate_after_s: float = 1800.0, stream: str = STREAM, group: str = GROUP,
                 metrics: Metrics | None = None):
        self.r = r
        self.metrics = metrics
        self.stream = stream
        self.group = group
        self.auth_backoff_max_s = auth_backoff_max_s
        self.auth_isolate_after_s = auth_isolate_after_s
        self.sleep = sleep
        self.jobs = jobs
        self.consumer = consumer
        self.block_ms = block_ms
        self.claim_idle_ms = claim_idle_ms
        self.max_deliveries = max_deliveries
        self.stopped = False

    def ensure_group(self) -> None:
        try:
            # من بداية الدفق: ما نُشر قبل أول تشغيل للعامل يُعالج أيضًا
            self.r.xgroup_create(self.stream, self.group, id="0", mkstream=True)
        except redis.ResponseError as err:
            if "BUSYGROUP" not in str(err):
                raise

    def _deliveries(self, entry_id: str) -> int:
        pending = self.r.xpending_range(self.stream, self.group, min=entry_id, max=entry_id, count=1)
        return int(pending[0]["times_delivered"]) if pending else 1

    def _dead_letter(self, entry_id: str, fields: dict, event: object, reason: str, result: str | None) -> str:
        if result is None:
            reported = "not-reported"
        else:
            try:
                reported = self.jobs.report_failure(event, result)
            except Exception as err:  # الإبلاغ نفسه فشل: يُنقل الحدث على أي حال حتى لا يحجب الطابور، والسبب محفوظ
                reported = f"report-failed:{type(err).__name__}"
        self.r.xadd(DEAD, {"entry_id": entry_id, **fields, "stream": self.stream, "reason": reason, "reported": reported},
                    maxlen=10000, approximate=True)
        self.r.xack(self.stream, self.group, entry_id)
        kind = event.get("type") if isinstance(event, dict) else None
        log.error("event dead-lettered entry=%s type=%s reason=%s reported=%s", entry_id, kind, reason, reported)
        if reported == "not-reported" and kind in VERIFY_EVENTS:
            # الرفع ينتظر: لا حكم على الملف، والجلسة باقية completed حتى يُعاد الحدث بعد زوال العطل
            log.error("upload event isolated without a failure report entry=%s reason=%s; requeue with requeue-dead %s",
                      entry_id, reason, reason)
        return f"dead:{reason}"

    @staticmethod
    def _not_the_file(event: object) -> str | None:
        """ما يُبلَّغ حين يُعزل حدث لما ليس عيبًا في ملفه: لا شيء لجلسة رفع (يبقى الأصل `completed` في التخزين ويُعاد الحدث بعد
        زوال العطل)، و`render_failed` لنسخة القالب والمسودة الآلية (فشلهما لا يمس أصلًا، ويُطلبان من جديد)."""
        if isinstance(event, dict) and event.get("type") in ("render.requested", "production.requested"):
            return "render_failed"
        return None

    def _wait(self, seconds: float) -> None:
        """انتظار يقطعه SIGTERM خلال ثانية، لا بعد انتهاء تراجع قد يبلغ دقائق."""
        left = seconds
        while not self.stopped and left > 0:
            step = min(1.0, left)
            self.sleep(step)
            left -= step

    def _keep_claim(self, entry_id: str):
        """نبض يجدّد خمول الحدث الجاري كل ثلث مهلة الأخذ ما دام هذا المستهلك يعمل عليه، فلا يأخذه مستهلك ثانٍ ومهمته
        الطويلة ما زالت تعمل. JUSTID لا يزيد عدد التسليم. يتوقف النبض مع صاحبه: حدث مات مستهلكه يؤخذ بعد المهلة كما كان.
        يعيد دالة توقفه."""
        stop = threading.Event()
        interval = max(self.claim_idle_ms / 3000.0, 0.05)

        def beat() -> None:
            while not stop.wait(interval):
                try:
                    self.r.xclaim(self.stream, self.group, self.consumer, min_idle_time=0, message_ids=[entry_id], justid=True)
                except redis.RedisError as err:
                    log.warning("claim renewal failed entry=%s error=%s", entry_id, type(err).__name__)

        thread = threading.Thread(target=beat, name="media-claim-heartbeat", daemon=True)
        thread.start()

        def done() -> None:
            stop.set()
            thread.join(timeout=5)

        return done

    def _parse(self, fields: dict) -> object:
        try:
            return json.loads(fields.get("event", "{}"))
        except ValueError:
            return None

    def process(self, entry_id: str, fields: dict) -> str:
        event = self._parse(fields)
        if self._deliveries(entry_id) > self.max_deliveries:
            # استُنفدت التسليمات لعطل مؤقت: لا حكم على الملف
            return self._isolated(entry_id, fields, event, "max_deliveries", self._not_the_file(event))
        if not isinstance(event, dict):
            return self._isolated(entry_id, fields, event, "malformed_event", None)
        # معرّف ترابط عشوائي لهذا التسليم (ADR 0027): يُرسل مع نداءات الخادم الداخلية ويُكتب في سطر النتيجة هنا
        request_id = f"media-{uuid.uuid4().hex}"
        token = REQUEST_ID.set(request_id)
        release_claim = self._keep_claim(entry_id)
        started = time.monotonic()
        try:
            done, outcome = self._attempt(entry_id, fields, event)
        finally:
            release_claim()
            REQUEST_ID.reset(token)
        if done:
            self.r.xack(self.stream, self.group, entry_id)
            log.info("event done entry=%s type=%s outcome=%s request_id=%s", entry_id, event.get("type"), outcome, request_id)
        else:
            log.warning("event not done entry=%s outcome=%s request_id=%s", entry_id, outcome.split(":")[0], request_id)
        if self.metrics:
            self.metrics.event(self.stream, event.get("type"), "done" if done else outcome.split(":")[0], time.monotonic() - started)
        return outcome

    def _isolated(self, entry_id: str, fields: dict, event: object, reason: str, result: str | None) -> str:
        """عزل قبل أي محاولة (حد التسليمات أو حدث معطوب)، ويُعدّ `dead` في المقاييس كبقية الموتى فيصل التنبيه."""
        outcome = self._dead_letter(entry_id, fields, event, reason, result)
        if self.metrics:
            self.metrics.event(self.stream, event.get("type") if isinstance(event, dict) else None, "dead", 0.0)
        return outcome

    def _attempt(self, entry_id: str, fields: dict, event: dict) -> tuple[bool, str]:
        """ينفّذ المهمة بمحاولاتها. يعيد (نجحت؟، النتيجة): نتيجة المهمة حين تنجح، وإلا نتيجة العزل أو التأجيل."""
        delay, waited, transient = AUTH_BACKOFF_FIRST_S, 0.0, 0
        while True:
            try:
                return True, self.jobs.handle(event)
            except ApiAuthError:
                if self.stopped:
                    return False, "deferred:auth"
                if waited >= self.auth_isolate_after_s:
                    # خطأ تهيئة طويل لا يسد الطابور: يُعزل الحدث بلا حكم على الملف، ويُعاد لاحقًا بـ requeue-dead
                    return False, self._dead_letter(entry_id, fields, event, "config_error", None)
                # الحدث يبقى عند هذا المستهلك: يُجدَّد خموله (JUSTID لا يزيد عدد التسليم) فلا يأخذه غيره
                log.warning("internal API refused the worker token; retrying entry=%s in %.0fs", entry_id, delay)
                self._wait(delay)
                waited += delay
                self.r.xclaim(self.stream, self.group, self.consumer, min_idle_time=0, message_ids=[entry_id], justid=True)
                delay = min(delay * 2, self.auth_backoff_max_s)
            except ApiGone:
                return False, self._dead_letter(entry_id, fields, event, "gone", None)
            except PERMANENT as err:
                # الملف غير الصالح وحده يُبلَّغ فشلًا؛ رفض الخادم النهائي وخطؤنا غير المتوقع يُعزلان بلا حكم على الملف
                result = "invalid_file" if isinstance(err, FILE_FAULTS) else self._not_the_file(event)
                return False, self._dead_letter(entry_id, fields, event, type(err).__name__, result)
            except Exception as err:  # عطل مؤقت (تخزين، شبكة، 5xx، ffmpeg)
                if self.stopped or transient >= len(TRANSIENT_RETRY_DELAYS_S):
                    # استُنفدت المحاولات القصيرة: يبقى معلّقًا بلا تأكيد، ويُستعاد بعد مهلة الأخذ بتسليم جديد
                    log.warning("event deferred entry=%s error=%s", entry_id, type(err).__name__)
                    return False, f"deferred:{type(err).__name__}"
                pause = TRANSIENT_RETRY_DELAYS_S[transient]
                transient += 1
                log.warning("transient failure entry=%s error=%s; retry %d in %.0fs", entry_id, type(err).__name__, transient, pause)
                self._wait(pause)

    def next_entries(self) -> list[tuple[str, dict]]:
        claimed = self.r.xautoclaim(self.stream, self.group, self.consumer, min_idle_time=self.claim_idle_ms,
                                    start_id="0-0", count=1)
        if claimed[1]:
            return claimed[1]
        res = self.r.xreadgroup(self.group, self.consumer, {self.stream: ">"}, count=1, block=self.block_ms)
        return res[0][1] if res else []

    def requeue_dead(self, reason: str) -> int:
        """يعيد أحداث `media:dead` ذات السبب المعطى إلى الطابور (بعد إصلاح التهيئة مثلًا) ويحذفها من الموتى."""
        moved = 0
        for dead_id, fields in self.r.xrange(DEAD):
            if fields.get("reason") != reason or fields.get("stream", STREAM) != self.stream:
                continue
            original = {k: v for k, v in fields.items() if k in ("event_id", "event")}
            self.r.xadd(self.stream, original)
            self.r.xdel(DEAD, dead_id)
            moved += 1
        return moved

    def run_once(self) -> int:
        entries = self.next_entries()
        for entry_id, fields in entries:
            self.process(entry_id, fields)
        return len(entries)

    def run(self) -> None:
        self.ensure_group()
        while not self.stopped:
            self.run_once()
            if self.metrics:
                self.metrics.flush_if_due()


def requeue_main(reason: str, queue: str = "events") -> None:
    """أداة تشغيل: `python -m media_worker requeue-dead <reason> [--queue renders]`؛ تكفيها REDIS_URL."""
    stream, group = QUEUES[queue]
    svc = Service(redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True), None, "requeue",  # type: ignore[arg-type]
                  stream=stream, group=group)
    print(f"requeued {svc.requeue_dead(reason)} event(s) with reason={reason}")


def main(queue: str = "events") -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                        format='{"level":"%(levelname)s","msg":"%(message)s","logger":"%(name)s"}')
    cfg = Config.from_env()
    cfg.scratch.mkdir(parents=True, exist_ok=True)
    if removed := clean_scratch(cfg.scratch):
        log.warning("removed %d stale job directories from scratch", removed)
    stream, group = QUEUES[queue]
    renderer, production_renderer = None, None
    if queue == "renders":
        renderer = OverlayRenderer.from_env(dict(os.environ))
        if cfg.enable_renders and (missing := renderer.missing()):
            # يُغلق عند العطل: لا تنزيل متصفح ولا حزمة وقت التشغيل
            raise SystemExit(f"render image incomplete: {', '.join(missing)}")
        production_renderer = ProductionRenderer.from_env(dict(os.environ))
        if cfg.enable_productions and (missing := production_renderer.missing()):
            raise SystemExit(f"render image incomplete: {', '.join(missing)}")
        if cfg.enable_productions and cfg.production_color != "off":
            # لا تصحيح لون لم يُقس (ADR 0127)؛ قيمة أخرى خطأ تهيئة لا يُتجاهل
            raise SystemExit("PRODUCTION_COLOR supports only off")
    storage = S3Storage(cfg.s3_endpoint, cfg.s3_region, cfg.s3_access_key, cfg.s3_secret_key, cfg.bucket_derived)
    jobs = Jobs(InternalApi(cfg.api_url, cfg.token), storage, Buckets(cfg.bucket_uploads, cfg.bucket_derived),
                cfg.scratch, enable_hls=cfg.enable_hls, enable_phash=cfg.enable_phash,
                enable_export=cfg.enable_export,
                enable_store_preview=cfg.enable_store_preview, watermark_key=cfg.watermark_key, c2pa=cfg.c2pa,
                enable_delivery=cfg.enable_delivery, enable_alignment=cfg.enable_alignment,
                enable_renders=cfg.enable_renders and queue == "renders", renderer=renderer,
                enable_productions=cfg.enable_productions and queue == "renders",
                production_renderer=production_renderer)
    svc = Service(redis.Redis.from_url(cfg.redis_url, decode_responses=True), jobs, cfg.consumer, cfg.block_ms,
                  cfg.claim_idle_ms, cfg.max_deliveries, cfg.auth_backoff_max_s,
                  auth_isolate_after_s=cfg.auth_isolate_after_s, stream=stream, group=group,
                  metrics=Metrics(cfg.otlp_endpoint, "media-worker"))

    def stop(*_):
        svc.stopped = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    log.info("media worker started queue=%s", stream)
    svc.run()


if __name__ == "__main__":
    main()
