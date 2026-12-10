"""العطل المؤقت والمهمة الطويلة في حلقة العامل (ADR 0006، تعديل 2026-11-11)، والعزل بلا بلاغ فشل لما ليس عيبًا في الملف (ملحق
2026-12-10)، على Redis حقيقي بدفق خاص بكل اختبار.

يعمل حين تُضبط MEDIA_IT_REDIS_URL (وظيفة `media` في CI). لا تخزين ولا ملفات: المهام وهمية، فلا أصل يُمس.
"""
from __future__ import annotations

import json
import os
import threading
import time
import uuid

import pytest

from media_worker.api import ApiConflict, ApiError, ApiRejected
from media_worker.probe import InvalidMediaError
from media_worker.service import DEAD, Service

REDIS_URL = os.environ.get("MEDIA_IT_REDIS_URL")
pytestmark = pytest.mark.skipif(not REDIS_URL, reason="needs Redis (MEDIA_IT_REDIS_URL)")
if os.environ.get("MEDIA_IT_REQUIRED") and not REDIS_URL:
    raise RuntimeError("MEDIA_IT_REQUIRED is set but MEDIA_IT_REDIS_URL is missing")  # CI لا يتجاوز الاختبار بصمت


class ScriptedJobs:
    """مهام وهمية: كل استدعاء يأخذ الخطوة التالية من القائمة (استثناء يُرمى، أو نتيجة تُعاد)."""

    def __init__(self, script: list):
        self.script = list(script)
        self.calls = 0
        self.reports: list[tuple[object, str]] = []

    def handle(self, event: dict) -> str:
        self.calls += 1
        step = self.script.pop(0) if self.script else "done"
        if isinstance(step, Exception):
            raise step
        return step

    def report_failure(self, event: object, result: str) -> str:
        self.reports.append(((event or {}).get("type") if isinstance(event, dict) else None, result))
        return "reported"


class SlowJobs:
    """مهمة واحدة طويلة: تبدأ، تنتظر الإذن، ثم تنتهي. تعدّ كم مرة بدأت."""

    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()
        self.calls = 0

    def handle(self, event: dict) -> str:
        self.calls += 1
        self.started.set()
        assert self.release.wait(timeout=10), "the test never released the job"
        return "done"

    def report_failure(self, event: object, result: str) -> str:
        return "reported"


@pytest.fixture
def queue():
    import redis

    r = redis.Redis.from_url(REDIS_URL, decode_responses=True)
    stream, group = f"media:test:{uuid.uuid4().hex}", "media-test"
    yield r, stream, group
    r.delete(stream)
    # الموتى في media:dead المشترك: يُحذف ما عزله هذا الاختبار وحده
    for dead_id, fields in r.xrange(DEAD):
        if fields.get("stream") == stream:
            r.xdel(DEAD, dead_id)


def _service(r, stream, group, jobs, consumer="c1", **kwargs) -> Service:
    svc = Service(r, jobs, consumer, block_ms=50, stream=stream, group=group, **kwargs)
    svc.ensure_group()
    return svc


def _publish(r, stream: str, type_: str = "upload.original_received") -> None:
    event = {"id": "1", "type": type_, "aggregate_type": "upload", "aggregate_id": str(uuid.uuid4()),
             "payload": {"upload_session_id": str(uuid.uuid4())}}
    r.xadd(stream, {"event_id": "1", "event": json.dumps(event)})


def _dead(r, stream: str) -> list[dict]:
    return [fields for _, fields in r.xrange(DEAD) if fields.get("stream") == stream]


def test_a_transient_failure_is_retried_within_seconds_not_left_for_the_claim_timeout(queue):
    r, stream, group = queue
    jobs = ScriptedJobs([ConnectionError("storage unreachable"), TimeoutError("still unreachable"), "done"])
    waits: list[float] = []
    svc = _service(r, stream, group, jobs, sleep=waits.append, claim_idle_ms=15 * 60 * 1000)
    _publish(r, stream)

    assert svc.run_once() == 1
    assert jobs.calls == 3, "retried in place until it succeeded"
    assert sum(waits) < 10, "seconds between attempts, not the 15-minute claim timeout"
    assert r.xpending(stream, group)["pending"] == 0, "acknowledged once done"
    # محاولات في المكان نفسه: التسليم واحد، فلا يقترب الحدث من حد التسليمات
    assert r.xlen(stream) == 1


def test_a_failure_that_outlasts_the_short_retries_stays_pending_for_a_later_delivery(queue):
    r, stream, group = queue
    jobs = ScriptedJobs([ConnectionError("down")] * 10)
    waits: list[float] = []
    svc = _service(r, stream, group, jobs, sleep=waits.append)
    _publish(r, stream)

    svc.run_once()
    assert jobs.calls == 4, "one attempt and three short retries"
    assert sum(waits) <= 40
    pending = r.xpending(stream, group)
    assert pending["pending"] == 1, "not acknowledged and not dead-lettered: the claim timeout redelivers it"


def test_a_job_longer_than_the_claim_timeout_is_not_taken_by_a_second_consumer(queue):
    r, stream, group = queue
    jobs = SlowJobs()
    first = _service(r, stream, group, jobs, consumer="c1", claim_idle_ms=300)
    second_jobs = ScriptedJobs([])
    second = _service(r, stream, group, second_jobs, consumer="c2", claim_idle_ms=300)
    _publish(r, stream)

    worker = threading.Thread(target=first.run_once, daemon=True)
    worker.start()
    try:
        assert jobs.started.wait(timeout=5)
        # المهمة تعمل أطول من مهلة الأخذ بأربعة أضعاف، والمستهلك الثاني يسأل طوالها
        deadline = time.monotonic() + 1.2
        taken = 0
        while time.monotonic() < deadline:
            taken += second.run_once()
        assert taken == 0, "the live job keeps its claim"
        assert second_jobs.calls == 0
    finally:
        jobs.release.set()
        worker.join(timeout=10)
    assert jobs.calls == 1, "executed once"
    assert r.xpending(stream, group)["pending"] == 0


def test_an_abandoned_job_is_still_taken_after_the_claim_timeout(queue):
    """النبض يتوقف مع صاحبه: حدث سُلِّم لمستهلك مات يأخذه غيره بعد المهلة كما كان."""
    r, stream, group = queue
    _service(r, stream, group, ScriptedJobs([]), consumer="gone")
    _publish(r, stream)
    assert r.xreadgroup(group, "gone", {stream: ">"}, count=1), "delivered to a consumer that then died"
    time.sleep(0.4)

    jobs = ScriptedJobs(["done"])
    survivor = _service(r, stream, group, jobs, consumer="c2", claim_idle_ms=300)
    assert survivor.run_once() == 1
    assert jobs.calls == 1
    assert r.xpending(stream, group)["pending"] == 0


def test_a_transient_failure_that_outlasts_every_delivery_is_isolated_without_a_failure_report(queue):
    """تخزين لا يُبلَغ، قرص مؤقت ممتلئ، مهلة أداة الفحص، 5xx من الخادم: الملف بريء، فلا تفشل جلسته ولا يُحذف أصلها."""
    r, stream, group = queue
    faults = [ConnectionError("storage unreachable"), OSError(28, "No space left on device"), TimeoutError("ffprobe"), ApiError("HTTP 503")]
    jobs = ScriptedJobs(faults * 4)
    svc = _service(r, stream, group, jobs, sleep=lambda s: None, claim_idle_ms=0, max_deliveries=2)
    _publish(r, stream)

    for _ in range(3):
        svc.run_once()
    assert jobs.calls == 8, "two deliveries of one attempt and three short retries each"
    assert jobs.reports == [], "nothing is reported to the server: the session stays completed"
    [dead] = _dead(r, stream)
    assert dead["reason"] == "max_deliveries" and dead["reported"] == "not-reported"
    assert r.xpending(stream, group)["pending"] == 0, "isolated and acknowledged, so it does not block the queue"

    # بعد زوال العطل يعيده requeue-dead فيُعالج طبيعيًا
    assert svc.requeue_dead("max_deliveries") == 1 and _dead(r, stream) == []
    jobs.script = ["done"]
    assert svc.run_once() == 1 and jobs.reports == []
    assert r.xpending(stream, group)["pending"] == 0


def test_a_final_refusal_or_an_unexpected_error_is_isolated_without_a_failure_report(queue):
    r, stream, group = queue
    for fault in (ApiRejected("HTTP 422"), ApiConflict("HTTP 409"), ValueError("bad"), KeyError("missing")):
        jobs = ScriptedJobs([fault])
        svc = _service(r, stream, group, jobs, sleep=lambda s: None)
        _publish(r, stream)
        assert svc.run_once() == 1
        assert jobs.reports == [], type(fault).__name__
    assert [d["reason"] for d in _dead(r, stream)] == ["ApiRejected", "ApiConflict", "ValueError", "KeyError"]
    assert {d["reported"] for d in _dead(r, stream)} == {"not-reported"}


def test_an_invalid_file_is_still_reported_and_a_render_still_fails_after_its_deliveries(queue):
    r, stream, group = queue
    jobs = ScriptedJobs([InvalidMediaError("not media")])
    svc = _service(r, stream, group, jobs, sleep=lambda s: None)
    _publish(r, stream)
    assert svc.run_once() == 1
    assert jobs.reports == [("upload.original_received", "invalid_file")]

    # نسخة القالب: فشلها لا يمس أصلًا، فتُبلَّغ render_failed بعد التسليمات كما كانت
    renders = ScriptedJobs([ConnectionError("down")] * 8)
    svc = _service(r, stream, group, renders, sleep=lambda s: None, claim_idle_ms=0, max_deliveries=1)
    _publish(r, stream, "render.requested")
    for _ in range(2):
        svc.run_once()
    assert renders.reports == [("render.requested", "render_failed")]
    assert [d["reason"] for d in _dead(r, stream)] == ["InvalidMediaError", "max_deliveries"]
