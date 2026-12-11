import { describe, expect, it } from "vitest";
import { baseErrors, uploadNeed } from "../src/lib/upload-policy";
import { validate, visibleFields } from "../src/lib/forms";
import type { Form, MaterialType } from "../src/lib/types";
import ar from "../messages/ar.json";
import en from "../messages/en.json";

describe("the desktop upload no longer asks the sensitivity question (ADR 0126)", () => {
  it("names what is missing before the material can be created, in the order of the form: the type, then the tags", () => {
    expect(uploadNeed({ types: [], tags: [] })).toBe("type");
    expect(uploadNeed({ types: ["report"], tags: [] })).toBe("tags");
    expect(uploadNeed({ types: ["report", "photos"], tags: ["وسم"] })).toBeNull();
  });
  it("has no sensitivity question or follow-up left in either language", () => {
    for (const upload of [ar.upload, en.upload] as Record<string, unknown>[]) {
      for (const key of ["sensitivityQuestion", "sensitivityHelp", "followups"]) expect(upload[key], key).toBeUndefined();
      expect(Object.keys(upload.need as object)).toEqual(["type", "tags"]);
    }
  });
});

describe("the governorate comes from the places list, the area from the list or written (ADR 0126)", () => {
  const base = { title: "عنوان المادة", governorate: "غزة", city: "مخيم الشاطئ", shot_at: "", mode: "network", pseudonym: "" }, now = Date.parse("2026-12-11T10:00:00Z");
  const governorates = new Set(["غزة", "خانيونس", "رام الله والبيرة"]);
  it("accepts a governorate of the list and any area text", () => {
    expect(baseErrors(base, now, governorates)).toEqual([]);
    expect(baseErrors({ ...base, city: "تجمع صغير ليس في القائمة" }, now, governorates)).toEqual([]);
  });
  it("marks a governorate outside the list and an empty area", () => {
    for (const governorate of ["gaza", "خان يونس", "رام الله", ""]) expect(baseErrors({ ...base, governorate }, now, governorates), governorate).toEqual(["governorate"]);
    expect(baseErrors({ ...base, city: "  " }, now, governorates)).toEqual(["city"]);
  });
  it("labels the second field «Area» in both languages", () => {
    expect([ar.upload.city, en.upload.city, ar.city, en.city]).toEqual(["المنطقة", "Area", "المنطقة", "Area"]);
  });
});

describe("a material of several types takes the office-form fields of each of them, as the server validates it", () => {
  const label = { ar: "حقل", en: "Field" };
  const schema = { version: 3, fields: [
    { key: "guest", type: "short_text", label, required: true, material_types: ["interview"] },
    { key: "altitude", type: "number", label, required: false, material_types: ["aerial"] },
    { key: "note", type: "short_text", label, required: false },
  ] } as unknown as Form;
  const keys = (types: MaterialType | MaterialType[]) => visibleFields(schema, types, {}).map(field => field.key);
  it("shows a field when any of the material's types matches it", () => {
    expect(keys("interview")).toEqual(["guest", "note"]);
    expect(keys(["aerial", "interview"])).toEqual(["guest", "altitude", "note"]);
    expect(keys(["report"])).toEqual(["note"]);
    expect(keys([])).toEqual(["note"]);
  });
  it("requires the required field of a second type too", () => {
    expect(validate(schema, ["aerial", "interview"], {}).errors).toEqual([{ field: "guest", code: "required" }]);
    expect(validate(schema, ["aerial"], {}).valid).toBe(true);
  });
});
