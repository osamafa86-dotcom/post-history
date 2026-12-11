#!/usr/bin/env node
// فحص ما لا يعبّر عنه مخطط places.json في القائمة المرجعية (ADR 0126): المحافظات الست عشرة برموزها وأقاليمها،
// وتفرّد الرموز والأسماء، وترتيب المناطق بالاسم العربي (ترتيب ICU العربي)، ونظافة الأسماء لأنها تُخزَّن في المادة.
// بلا اعتمادات خارجية: node contracts/scripts/check-places.mjs [مسار الملف]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const file = process.argv[2] ?? join(root, "contracts/places/palestine.json");
const doc = JSON.parse(readFileSync(file, "utf8"));
const problems = [];
const fail = (msg) => problems.push(msg);

// رمز COD-AB (adm2_srcid) لكل محافظة بترتيب الجهاز المركزي للإحصاء
const expected = ["PS0101", "PS0105", "PS0110", "PS0115", "PS0120", "PS0125", "PS0130", "PS0135", "PS0140", "PS0145", "PS0150",
  "PS0255", "PS0260", "PS0265", "PS0270", "PS0275"];
const codes = doc.governorates.map((g) => g.code);
if (JSON.stringify(codes) !== JSON.stringify(expected)) fail(`governorate codes must be exactly ${expected.join(",")} in this order; got ${codes.join(",")}`);

// اسم يُخزَّن كما هو: بلا مسافة في طرفيه ولا مسافتين متتاليتين، وبلا محارف تحكم أو اتجاه (قاعدة MaterialTag نفسها)
const unclean = /^\s|\s$|\s{2,}|[\u0000-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/u;
const latin = /[A-Za-z]/;
const collator = new Intl.Collator("ar");
const govNames = new Set();
const areaCodes = new Set();
let areas = 0;
for (const g of doc.governorates) {
  const region = g.code.startsWith("PS01") ? "west_bank" : "gaza_strip";
  if (g.region !== region) fail(`${g.code}: region must be ${region}`);
  if (govNames.has(g.name_ar)) fail(`${g.code}: governorate name_ar repeated`);
  govNames.add(g.name_ar);
  for (const n of [g.name_ar, g.name_en]) if (unclean.test(n)) fail(`${g.code}: governorate name not clean: ${JSON.stringify(n)}`);
  const pcbs = g.code.slice(4);
  const names = new Set();
  g.areas.forEach((a, i) => {
    areas += 1;
    const where = `${g.code} area ${i} (${a.code ?? "no code"})`;
    if (a.code !== null) {
      if (areaCodes.has(a.code)) fail(`${where}: locality code repeated`);
      areaCodes.add(a.code);
      if (a.code.slice(0, 2) !== pcbs) fail(`${where}: locality code must start with the governorate's PCBS code ${pcbs}`);
    }
    if (names.has(a.name_ar)) fail(`${where}: name_ar repeated in the governorate`);
    names.add(a.name_ar);
    for (const n of [a.name_ar, a.name_en]) if (unclean.test(n)) fail(`${where}: name not clean: ${JSON.stringify(n)}`);
    if (latin.test(a.name_ar)) fail(`${where}: name_ar has Latin letters`);
    if (i > 0) {
      const prev = g.areas[i - 1];
      const order = collator.compare(prev.name_ar, a.name_ar) || (prev.code ?? "").localeCompare(a.code ?? "");
      if (order > 0) fail(`${where}: areas must be sorted by name_ar (Arabic collation)`);
    }
  });
}

if (problems.length) {
  for (const p of problems) console.error(`!! ${p}`);
  console.error(`places check FAILED (${problems.length}) in ${file}`);
  process.exit(1);
}
console.log(`places check OK: ${doc.governorates.length} governorates, ${areas} areas, version ${doc.version}`);
