import { afterEach, describe, expect, it } from "vitest";
import { endedNaturally, noteSessionRemaining, resetSessionClock, sessionDeadline, subscribeSessionClock } from "../src/lib/session-clock";

const now = Date.parse("2026-12-10T16:50:00Z");
afterEach(() => resetSessionClock());

describe("the tab knows when its session ends, from what the BFF says is left", () => {
  it("counts the end on this device's clock, and a 401 at the end is the session's natural end", () => {
    expect(endedNaturally(now)).toBe(false);
    noteSessionRemaining("600", now);
    expect(sessionDeadline()).toBe(now + 600000);
    expect(endedNaturally(now)).toBe(false); expect(endedNaturally(now + 500000)).toBe(false);
    // دقيقة سماح قبل النهاية، وما بعدها
    expect(endedNaturally(now + 540000)).toBe(true); expect(endedNaturally(now + 3600000)).toBe(true);
  });
  it("ignores a value it cannot read, and does not redraw for network jitter", () => {
    for (const bad of [null, "", "-5", "1e3", "12.5", "9999999", "abc"]) noteSessionRemaining(bad, now);
    expect(sessionDeadline()).toBeNull();
    let changes = 0; const stop = subscribeSessionClock(() => changes++);
    noteSessionRemaining("28800", now); noteSessionRemaining("28799", now + 2000); expect(changes).toBe(1);
    noteSessionRemaining("0", now + 10000); expect(changes).toBe(2); expect(endedNaturally(now + 10000)).toBe(true);
    stop();
  });
});
