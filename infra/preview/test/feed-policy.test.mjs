// قواعد موزّع المعاينة (feed-policy.mjs): المهمتان الثقيلتان لا تجتمعان (قرار المنسّق 2026-12-12، البند 7).
//   node --test infra/preview/test/*.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { AI_MARGIN, AI_STALE_MS, GIB, aiActive, aiAlive, aiBudget, aiGate, renderActive, renderBudget, renderGate } from "../feed-policy.mjs";

const idle = { waiting: 0, in_progress: 0 };
const aiIdle = { waiting: 0, in_progress: 0, stale: 0, consumer_idle_ms: 4000 };

test("a render is given only while the AI worker has nothing running, waiting or deferred", () => {
  assert.equal(renderGate({ rows: 1, render: idle, ai: aiIdle, retry: 0 }), "ready");
  assert.equal(renderGate({ rows: 1, render: idle, ai: { ...aiIdle, in_progress: 1 }, retry: 0 }), "ai_running");
  assert.equal(renderGate({ rows: 1, render: idle, ai: { ...aiIdle, waiting: 1 }, retry: 0 }), "ai_running");
  assert.equal(renderGate({ rows: 1, render: idle, ai: aiIdle, retry: 1 }), "ai_running");
});

test("AI understanding is given only with no render running, waiting, or given in the same cycle", () => {
  assert.equal(aiGate({ rows: 1, ai: aiIdle, retry: 0, render: idle, renderGiven: false }), "ready");
  assert.equal(aiGate({ rows: 1, ai: aiIdle, retry: 0, render: { waiting: 0, in_progress: 1 }, renderGiven: false }), "render_running");
  assert.equal(aiGate({ rows: 1, ai: aiIdle, retry: 0, render: { waiting: 1, in_progress: 0 }, renderGiven: false }), "render_running");
  assert.equal(aiGate({ rows: 1, ai: aiIdle, retry: 0, render: idle, renderGiven: true }), "render_running");
});

test("the AI worker gets one job at a time: nothing while one runs, waits or is deferred", () => {
  for (const ai of [{ ...aiIdle, in_progress: 1 }, { ...aiIdle, waiting: 1 }]) {
    assert.equal(aiGate({ rows: 3, ai, retry: 0, render: idle, renderGiven: false }), "worker_busy");
  }
  assert.equal(aiGate({ rows: 3, ai: aiIdle, retry: 2, render: idle, renderGiven: false }), "worker_busy");
});

test("whatever the state, one cycle never allows both heavy jobs (exhaustive over small states)", () => {
  const counts = [0, 1, 2];
  for (const rw of counts) for (const rp of counts) for (const aw of counts) for (const ap of counts) for (const retry of [0, 1])
    for (const consumerIdle of [0, AI_STALE_MS + 1, Infinity]) for (const renderNull of [false, true]) for (const aiNull of [false, true]) {
      const render = renderNull ? null : { waiting: rw, in_progress: rp };
      const ai = aiNull ? null : { waiting: aw, in_progress: ap, stale: 0, consumer_idle_ms: consumerIdle };
      const r = renderGate({ rows: 1, render, ai, retry });
      const renderGiven = r === "ready";
      const a = aiGate({ rows: 1, ai, retry, render, renderGiven });
      const label = JSON.stringify({ render, ai, retry });
      assert.ok(!(renderGiven && a === "ready"), `both given: ${label}`);
      // A render given while the AI worker is alive and has work, or AI given while a render runs or waits: never.
      if (renderGiven) assert.ok(!aiActive(ai, retry), `render beside AI work: ${label}`);
      if (a === "ready") assert.ok(!renderActive(render), `AI beside a render: ${label}`);
    }
});

test("an AI worker that stopped does not hold renders back, and keeps at most one event waiting for it", () => {
  const down = { waiting: 1, in_progress: 0, stale: 1, consumer_idle_ms: AI_STALE_MS + 1 };
  assert.equal(aiAlive(down), false);
  assert.equal(renderGate({ rows: 1, render: idle, ai: down, retry: 0 }), "ready");
  assert.equal(aiGate({ rows: 1, ai: down, retry: 0, render: idle, renderGiven: false }), "worker_busy");
  // A group with no consumer yet (Infinity): given its first event, holding nothing back until a worker reads it.
  const fresh = { waiting: 0, in_progress: 0, stale: 0, consumer_idle_ms: Infinity };
  assert.equal(aiGate({ rows: 1, ai: fresh, retry: 0, render: idle, renderGiven: false }), "ready");
  assert.equal(renderGate({ rows: 1, render: idle, ai: { ...fresh, waiting: 1 }, retry: 0 }), "ready");
  // A long job in progress keeps it alive however long the consumer has been quiet.
  assert.equal(aiAlive({ ...down, in_progress: 1 }), true);
  assert.equal(renderGate({ rows: 1, render: idle, ai: { ...down, in_progress: 1 }, retry: 0 }), "ai_running");
});

test("no AI group (worker not deployed) and no render group: nothing given, nothing held back", () => {
  assert.equal(aiGate({ rows: 1, ai: null, retry: 0, render: idle, renderGiven: false }), "worker_not_ready");
  assert.equal(renderGate({ rows: 1, render: idle, ai: null, retry: 0 }), "ready");
  assert.equal(renderGate({ rows: 1, render: null, ai: aiIdle, retry: 0 }), "worker_not_ready");
  assert.equal(aiGate({ rows: 1, ai: aiIdle, retry: 0, render: null, renderGiven: false }), "ready");
});

test("one render may wait behind a running one, as before the AI worker", () => {
  assert.equal(renderGate({ rows: 2, render: { waiting: 0, in_progress: 1 }, ai: aiIdle, retry: 0 }), "ready");
  assert.equal(renderGate({ rows: 2, render: { waiting: 1, in_progress: 1 }, ai: aiIdle, retry: 0 }), "worker_busy");
});

test("disk budgets: a render needs its source + 1 GiB, an understanding job its proxy + 512 MiB, both over the minimum", () => {
  const min = 8 * GIB;
  assert.equal(renderBudget(min, { size_bytes: "1000" }), min + 1000 + GIB);
  assert.equal(renderBudget(min, { size_bytes: 1000, margin: 1.5 * GIB }), min + 1000 + 1.5 * GIB);
  assert.equal(aiBudget(min, { proxy_bytes: "2000" }), min + 2000 + AI_MARGIN);
});
