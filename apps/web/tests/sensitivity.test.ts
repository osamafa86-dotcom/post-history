import { describe, expect, it } from "vitest";
import { sensitivityInput, sensitivityState, veiled } from "../src/lib/sensitivity";
import ar from "../messages/ar.json";
import en from "../messages/en.json";

describe("the W2 sensitivity line never reassures about data it does not have", () => {
  it("reads «unknown» when the field is missing, not an object, or lacks a flag", () => {
    for (const value of [undefined, "", 0, "yes", [], {}, { minors: false, injured: false }, { minors: false, injured: false, graphic: null }, { minors: "false", injured: false, graphic: false }])
      expect(sensitivityState(value), JSON.stringify(value)).toEqual({ known: false, notStated: false });
  });
  it("reads null as «not stated» (ADR 0126): still not known, so publishing and selling stay careful", () => {
    expect(sensitivityState(null)).toEqual({ known: false, notStated: true });
  });
  it("reads «not flagged» only when all three flags are present and false", () => {
    expect(sensitivityState({ minors: false, injured: false, graphic: false })).toEqual({ known: true, flags: [] });
  });
  it("lists the flags that are set, in the contract's order", () => {
    expect(sensitivityState({ graphic: true, minors: true, injured: false })).toEqual({ known: true, flags: ["minors", "graphic"] });
    expect(sensitivityState({ minors: false, injured: true, graphic: false })).toEqual({ known: true, flags: ["injured"] });
  });
  it("has the unknown wording and its rule in both languages", () => {
    expect(ar.shell.material.sensitivityUnknown).toBe("غير معروف");
    expect(en.shell.material.sensitivityUnknown).toBe("Unknown");
    expect(ar.shell.material.unknownRule).toBe("تعامَل معها كحساسة حتى تُعرف.");
    expect(en.shell.material.unknownRule).toBe("treat as sensitive until known.");
  });
  it("has the not-stated wording and its rule in both languages", () => {
    expect(ar.shell.material.notStated).toBe("لم تُحدَّد بعد");
    expect(en.shell.material.notStated).toBe("Not stated yet");
    expect(ar.shell.material.notStatedRule).toContain("لا تُعرض للبيع");
  });
});

describe("what is veiled in the library, the inbox and the tasks (ADR 0126)", () => {
  it("veils a flagged material and a malformed field, not a material whose sensitivity is not stated nor one stated clear", () => {
    expect(veiled({ minors: false, injured: false, graphic: true })).toBe(true);
    for (const malformed of [undefined, {}, { minors: true }, "x"]) expect(veiled(malformed), JSON.stringify(malformed)).toBe(true);
    expect(veiled(null)).toBe(false);
    expect(veiled({ minors: false, injured: false, graphic: false })).toBe(false);
  });
});

describe("the newsroom states the sensitivity with the three flags alone", () => {
  it("accepts {sensitivity} with three booleans and nothing else", () => {
    expect(sensitivityInput({ sensitivity: { minors: false, injured: true, graphic: false } })).toEqual({ sensitivity: { minors: false, injured: true, graphic: false } });
    for (const body of [{}, { sensitivity: null }, { sensitivity: { minors: false, injured: false } }, { sensitivity: { minors: false, injured: false, graphic: false, extra: true } },
      { sensitivity: { minors: "false", injured: false, graphic: false } }, { sensitivity: { minors: false, injured: false, graphic: false }, title: "x" }, { sensitivity: [false, false, false] }])
      expect(sensitivityInput(body as Record<string, unknown>), JSON.stringify(body)).toBeNull();
  });
});
