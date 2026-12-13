"""فهم ما سبق العامل (backfill، ADR 0127): مجموعة `ai` تبدأ من آخر الدفق، فما تحقق قبل تشغيل العامل لا يصله حدث.

    <قائمة الأصول> | python -m ai_worker.backfill            # تجربة: يعدّ ما سيُضاف ولا يكتب شيئًا
    <قائمة الأصول> | python -m ai_worker.backfill --apply    # يضيف الأحداث

المدخل سطر لكل أصل مرئي متحقق: `<material_id> <file_id>` (معرّفان UUID بمسافة أو فاصلة)، يُستخرج من قاعدة البيانات
(الاستعلام في README). لكل سطر حدث `upload.verified` مصنوع (`kind=original`) في `ai:retry` بموعد الآن، فيأخذه هذا العامل
وحده واحدًا واحدًا بترتيب المدخل، ولا يصل عامل الوسائط (مجموعة `media`) شيء. المهمة نفسها تعيد استعمال ما على
التخزين (التفريغ واللقطات) وتبلّغ الخادم ثانية، فإعادة التشغيل لا تكرر عملًا؛ والأصل الذي في `ai:retry` من قبل يُتخطى.

لا يطبع معرّفًا ولا مفتاحًا: الأعداد وحدها.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from collections.abc import Iterable

from .service import RETRY

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def parse(lines: Iterable[str]) -> tuple[list[tuple[str, str]], int]:
    """أزواج (material_id، file_id) بلا تكرار وبترتيب المدخل، وعدد الأسطر المرفوضة. الأسطر الفارغة والتعليقات تُتخطى."""
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    bad = 0
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [x.strip().lower() for x in re.split(r"[\s,|]+", line) if x.strip()]
        if len(parts) != 2 or not all(UUID.match(x) for x in parts):
            bad += 1
            continue
        if parts[1] in seen:
            continue
        seen.add(parts[1])
        out.append((parts[0], parts[1]))
    return out, bad


def event(material_id: str, file_id: str) -> dict:
    return {"id": f"backfill-{file_id}", "type": "upload.verified", "aggregate_type": "upload",
            "payload": {"material_id": material_id, "file_id": file_id, "kind": "original"}}


def queued_files(r) -> set[str]:
    """ملفات لها حدث في `ai:retry` من قبل (مؤجل أو من تشغيل سابق للأداة)."""
    out: set[str] = set()
    for member, _ in r.zscan_iter(RETRY):
        try:
            payload = json.loads(json.loads(member)["event"])["payload"]
            out.add(str(payload["file_id"]))
        except (ValueError, KeyError, TypeError):
            continue
    return out


def enqueue(r, pairs: list[tuple[str, str]], *, apply: bool, now: float) -> dict:
    present = queued_files(r)
    todo = [(m, f) for m, f in pairs if f not in present]
    if apply:
        # موعد متزايد بالملّي ثانية يحفظ ترتيب المدخل
        mapping = {json.dumps({"event_id": f"backfill-{f}", "event": json.dumps(event(m, f), sort_keys=True),
                               "ai_attempt": 0, "ai_first_seen": now}, sort_keys=True): now + i / 1000
                   for i, (m, f) in enumerate(todo)}
        if mapping:
            r.zadd(RETRY, mapping, nx=True)
    return {"input": len(pairs), "already_queued": len(pairs) - len(todo), "added" if apply else "would_add": len(todo)}


def main(argv: list[str] | None = None) -> int:
    import redis

    args = sys.argv[1:] if argv is None else argv
    if any(a not in ("--apply",) for a in args):
        print("usage: python -m ai_worker.backfill [--apply] < pairs", file=sys.stderr)
        return 2
    pairs, bad = parse(sys.stdin)
    r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
    result = enqueue(r, pairs, apply="--apply" in args, now=time.time())
    print(json.dumps({**result, "rejected_lines": bad}, sort_keys=True))
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
