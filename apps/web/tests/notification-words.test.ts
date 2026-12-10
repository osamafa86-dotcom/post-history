import { describe, expect, it } from "vitest";
import { asksAck, notificationKind, ownerNews, standsAlone } from "../src/lib/notification-kind";
import { groupNotifications } from "../src/lib/editor";
import { defaultFanout, pendingChannels, ruleEvents } from "../src/lib/notification-policy";
import { safeNotification } from "../src/lib/privacy";
import { reasonReaches } from "../src/lib/review";
import type { Notification } from "../src/lib/types";
import ar from "../messages/ar.json";
import en from "../messages/en.json";

const note = (patch: Partial<Notification>): Notification => ({ id: "70000000-0000-4000-8000-000000000001", type: "material.updated", title: "", material_id: "20000000-0000-4000-8000-000000000001", priority: "normal", state: "sent", assignment_state: null, escalation_level: 0, created_at: "2026-11-15T09:00:00Z", read_at: null, acknowledged_at: null, ...patch } as Notification);

describe("a notification says what happened", () => {
  it("has a word for each event that reaches the owner of a material", () => {
    const words = { "material.acknowledged": "seen", "material.change_requested": "changes", "material.rejected": "rejected", "material.accepted": "accepted", "material.published": "published", "upload.verified": "received" } as const;
    expect([...ownerNews].sort()).toEqual(Object.keys(words).sort());
    for (const [type, word] of Object.entries(words)) expect(notificationKind(note({ type })).word, type).toBe(word);
    expect(ar.shell.bell.kinds).toMatchObject({ seen: "شوهدت مادتك", changes: "طُلب تعديل على مادتك", rejected: "رُفضت مادتك", accepted: "قُبلت مادتك", published: "نُشرت مادتك", received: "وصل ملفك" });
    for (const m of [ar, en]) for (const word of Object.values(words)) expect((m.shell.bell.kinds as Record<string, string>)[word]).toBeTruthy();
  });
  it("keeps the word when the material is urgent, and marks urgency beside it", () => {
    expect(notificationKind(note({ type: "material.change_requested", priority: "urgent" }))).toEqual({ word: "changes", icon: "pencil", urgent: true });
    expect(notificationKind(note({ type: "material.acknowledged" })).urgent).toBe(false);
    expect((ar.shell.bell.kinds as Record<string, string>).urgent).toBeUndefined();
  });
  it("calls an arriving material an arrival, not a task assigned to the reader", () => {
    for (const type of ["material.created", "material.urgent_received"]) expect(notificationKind(note({ type, assignment_state: "assigned" })).word).toBe("incoming");
    expect(ar.shell.bell.kinds.incoming).toBe("مادة واردة");
    expect(notificationKind(note({ type: "material.resubmitted" })).word).toBe("resubmitted");
    expect(notificationKind(note({ type: "material.accepted_for_production", assignment_state: "assigned" })).word).toBe("production");
    expect(notificationKind(note({ type: "notification.escalated", assignment_state: "assigned" })).word).toBe("escalated");
    // مهمة المونتير وطلب الاستعادة كما كانا
    expect(notificationKind(note({ type: "assignment.created", assignment_id: "80000000-0000-4000-8000-000000000001" })).word).toBe("task");
    expect(notificationKind(note({ type: "auth.recovery_requested", material_id: null, recovery_request_id: "90000000-0000-4000-8000-000000000001" }))).toEqual({ word: "account", icon: "key", urgent: false });
    expect(notificationKind(note({ type: "material.updated", assignment_state: "assigned" })).word).toBe("task");
    for (const m of [ar, en]) for (const word of ["incoming", "resubmitted", "production", "escalated", "task", "account", "permission", "update", "store", "money", "upload"]) expect((m.shell.bell.kinds as Record<string, string>)[word], word).toBeTruthy();
    // منح صلاحية مستقلة كلمة واحدة بعنوانه (من منح من ماذا)
    expect(notificationKind(note({ type: "permission.granted", material_id: null }))).toEqual({ word: "permission", icon: "shield", urgent: false });
  });
  it("passes the server's title of a permission grant to staff alone, cleaned, and no other free title", () => {
    const grant = note({ type: "permission.granted", material_id: null, title: "مُنح مشرفة الصباح صلاحية «قراءة المواقع الحساسة» بيد المدير\u202e؛ راجع سجل الصلاحيات" });
    expect(safeNotification(grant, true).title).toBe("مُنح مشرفة الصباح صلاحية «قراءة المواقع الحساسة» بيد المدير؛ راجع سجل الصلاحيات");
    expect(safeNotification(grant, false).title).toBe("");
    expect(safeNotification({ ...grant, title: "x".repeat(400) }, true).title).toHaveLength(300);
    expect(safeNotification(note({ type: "material.created", title: "never-display-canary" }), true).title).toBe("");
  });
  it("asks no acknowledgement from the owner of a material, urgent or not", () => {
    for (const type of ownerNews) {
      expect(asksAck(note({ type, priority: "urgent" }))).toBe(false);
      expect(groupNotifications([note({ type, priority: "urgent" })], Date.parse("2026-11-15T10:00:00Z"))[0].name).toBe("today");
    }
    expect(asksAck(note({ type: "material.urgent_received", priority: "urgent", assignment_state: "assigned" }))).toBe(true);
    expect(groupNotifications([note({ type: "material.urgent_received", priority: "urgent", assignment_state: "assigned" })], Date.parse("2026-11-15T10:00:00Z"))[0].name).toBe("needsAck");
    expect(asksAck(note({ type: "material.urgent_received", priority: "urgent", state: "acknowledged" }))).toBe(false);
  });
  it("gives a change request and a rejection a row of their own, never folded into the material's other news nor into each other", () => {
    const now = Date.parse("2026-11-15T10:00:00Z"), at = (minutes: number) => new Date(now - minutes * 60000).toISOString(), m1 = "20000000-0000-4000-8000-000000000001", m2 = "20000000-0000-4000-8000-000000000002";
    const id = (n: number) => `70000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
    const items = [
      note({ id: id(1), type: "material.acknowledged", material_id: m1, created_at: at(50) }), note({ id: id(2), type: "material.change_requested", material_id: m1, created_at: at(40), priority: "urgent" }),
      note({ id: id(3), type: "material.change_requested", material_id: m1, created_at: at(30) }), note({ id: id(4), type: "material.accepted", material_id: m1, created_at: at(10) }),
      note({ id: id(5), type: "material.acknowledged", material_id: m2, created_at: at(25) }), note({ id: id(6), type: "material.rejected", material_id: m2, created_at: at(20) }),
    ];
    const groups = groupNotifications(items, now).flatMap(s => s.groups);
    expect(groups.map(g => g.items.map(n => n.id))).toEqual([[id(4), id(1)], [id(6)], [id(5)], [id(3)], [id(2)]]);
    expect(groups.filter(g => g.items.some(standsAlone)).every(g => g.items.length === 1)).toBe(true);
    for (const type of ["material.change_requested", "material.rejected"]) expect(standsAlone(note({ type }))).toBe(true);
    for (const type of ["material.acknowledged", "material.accepted", "material.published", "upload.verified", "material.created"]) expect(standsAlone(note({ type }))).toBe(false);
    // ما سواهما يبقى مجمّعًا بالمادة كما كان
    expect(groupNotifications([note({ id: id(7), type: "material.published", created_at: at(5) }), note({ id: id(8), type: "material.accepted", created_at: at(6) })], now)[0].groups[0].items).toHaveLength(2);
  });
  it("names the link of a recovery request and of a task", () => {
    for (const m of [ar, en]) { expect(m.notice.openRequest).toBeTruthy(); expect(m.notice.openRequest).not.toBe(m.notice.open); }
    expect(ar.notice.openRequest).toBe("افتح الطلب");
  });
});

describe("the rules page shows what happens without a rule", () => {
  it("lists the default routing of every event that notifies someone", () => {
    expect(defaultFanout.map(row => row.event)).toEqual(["material.created", "material.urgent_received", "material.acknowledged", "material.change_requested", "material.rejected", "material.accepted", "material.resubmitted", "material.accepted_for_production", "material.published", "upload.verified", "notification.escalated"]);
    expect(defaultFanout.filter(row => row.audience === "reporter").map(row => row.event)).toEqual(["material.acknowledged", "material.change_requested", "material.rejected", "material.accepted", "material.published", "upload.verified"]);
    expect(defaultFanout.filter(row => row.task).map(row => row.event)).toEqual(["material.created", "material.urgent_received", "material.accepted_for_production", "notification.escalated"]);
    // ما تستبدله قاعدة الإدارة: أحداث القواعد وحدها
    expect(defaultFanout.filter(row => row.ruleable).every(row => (ruleEvents as string[]).includes(row.event))).toBe(true);
    expect(defaultFanout.filter(row => !row.ruleable).map(row => row.event)).toEqual(["material.rejected", "material.accepted", "material.resubmitted", "notification.escalated"]);
    for (const m of [ar, en]) {
      for (const row of defaultFanout) expect((m.rules.defaults.events as Record<string, string>)[row.event], row.event).toBeTruthy();
      for (const audience of ["supervisors", "reporter", "producers", "chain"]) expect((m.rules.defaults.audiences as Record<string, string>)[audience]).toBeTruthy();
      expect(m.rules.replacesDefault).toContain("{event}");
    }
  });
  it("marks the channels nothing sends on yet", () => {
    expect(pendingChannels).toEqual(["web_push", "email", "telegram", "whatsapp", "sms"]);
    expect(ar.rules.notYet).toBe("غير مفعّل بعد"); expect(en.rules.notYet).toBeTruthy();
  });
});

describe("the transition dialog says where the reason goes", () => {
  it("reaches the reporter only for a change request and a rejection on the editorial track", () => {
    expect(reasonReaches("editorial", "needs_changes")).toBe(true); expect(reasonReaches("editorial", "rejected")).toBe(true);
    for (const to of ["acknowledged", "reviewing", "accepted", "final_review", "published", "in_production"]) expect(reasonReaches("editorial", to), to).toBe(false);
    for (const to of ["documented", "sellable", "blocked", "withdrawn"]) expect(reasonReaches("rights", to), to).toBe(false);
    expect(reasonReaches("technical", "pending")).toBe(false);
    for (const m of [ar, en]) { expect(m.review.reasonStays).toBeTruthy(); expect(m.review.reasonStays).not.toBe(m.review.previewText); }
  });
});
