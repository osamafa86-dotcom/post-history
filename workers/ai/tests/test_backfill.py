"""فهم ما سبق العامل: أحداث مصنوعة في ai:retry، بترتيب المدخل وبلا تكرار، والتجربة لا تكتب شيئًا."""

import json

from fakes import BUCKET, FILE, MATERIAL, FakeApi, FakeEngine, FakeStorage

from ai_worker.backfill import enqueue, event, main, parse
from ai_worker.jobs import Jobs, proxy_key
from ai_worker.service import RETRY, RETRY_ENTRY, Service

M2, F2 = "a0000000-0000-4000-8000-000000000002", "f0000000-0000-4000-8000-000000000002"


class ZRedis:
    def __init__(self):
        self.z: dict[str, float] = {}

    def zscan_iter(self, key):
        return iter(sorted(self.z.items(), key=lambda kv: kv[1]))

    def zadd(self, key, mapping, nx=False):
        for m, s in mapping.items():
            if not (nx and m in self.z):
                self.z[m] = s

    def zrangebyscore(self, key, lo, hi, start=0, num=None):
        return [m for m, s in sorted(self.z.items(), key=lambda kv: kv[1]) if s <= hi][start:start + (num or 10**9)]

    def zrem(self, key, member):
        return 1 if self.z.pop(member, None) is not None else 0


def test_parse_keeps_valid_pairs_in_order_once():
    lines = [f"{MATERIAL} {FILE}\n", "# comment\n", "\n", f"{M2},{F2}\n", f"{MATERIAL} {FILE}\n", "not-a-uuid x\n",
             f"{MATERIAL.upper()}|{F2.upper()}\n"]
    pairs, bad = parse(lines)
    assert pairs == [(MATERIAL, FILE), (M2, F2)] and bad == 1


def test_dry_run_counts_and_writes_nothing_then_apply_skips_what_is_queued():
    r = ZRedis()
    assert enqueue(r, [(MATERIAL, FILE)], apply=False, now=100.0) == {"input": 1, "already_queued": 0, "would_add": 1}
    assert r.z == {}
    assert enqueue(r, [(MATERIAL, FILE)], apply=True, now=100.0) == {"input": 1, "already_queued": 0, "added": 1}
    assert enqueue(r, [(MATERIAL, FILE), (M2, F2)], apply=True, now=200.0) == {"input": 2, "already_queued": 1, "added": 1}
    members = [json.loads(m) for m, _ in r.zscan_iter(RETRY)]
    assert [json.loads(m["event"])["payload"]["file_id"] for m in members] == [FILE, F2]
    assert all(m["ai_attempt"] == 0 for m in members)


def test_the_queued_event_is_handled_by_the_ai_service_like_a_live_one(tmp_path):
    r = ZRedis()
    enqueue(r, [(MATERIAL, FILE)], apply=True, now=100.0)
    storage = FakeStorage()
    storage.objects[(BUCKET, proxy_key(MATERIAL, FILE))] = b"\x00" * 64
    jobs = Jobs(FakeApi(), storage, FakeEngine(), BUCKET, tmp_path, enabled=True)
    svc = Service(r, jobs, "c1", clock=lambda: 101.0)
    [(entry, fields)] = svc.next_entries()
    assert entry == RETRY_ENTRY and json.loads(fields["event"]) == event(MATERIAL, FILE)
    assert svc.process(entry, fields) == "transcribed+transcript+captions" and r.z == {}


def test_main_refuses_unknown_arguments(capsys):
    assert main(["--force"]) == 2
