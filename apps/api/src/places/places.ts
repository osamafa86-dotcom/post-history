import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ApiError } from '../common/errors';
import type { components } from '../generated/api';

type Places = components['schemas']['Places'];

/**
 * قائمة الأماكن المرجعية (ADR 0126): ملف العقد `contracts/places/palestine.json` نفسه، يُقرأ مرة من موضعه بجوار العقد (التخطيط نفسه في
 * صورة الخادم، `common/contract.ts`). المحافظة المخزنة `name_ar` إحدى المحافظات فيه؛ المنطقة (`city`) نص حر لا يُفحص بالقائمة.
 * الوسم بصمة بايتات الملف: يتغيّر مع أي تعديل فيه وحده.
 */
const PLACES_FILE = resolve(__dirname, '../../../../contracts/places/palestine.json');

interface Loaded {
  readonly document: Places;
  readonly etag: string;
  readonly governorates: ReadonlySet<string>;
}

let loaded: Loaded | undefined;

export function places(): Loaded {
  if (!loaded) {
    const bytes = readFileSync(PLACES_FILE);
    const document = JSON.parse(bytes.toString('utf8')) as Places;
    const governorates = new Set(document.governorates.map((g) => g.name_ar));
    // ملف يتحقق منه CI العقود بمخططه؛ هنا حارس أدنى كي لا يقلع الخادم على قائمة فارغة أو مكررة فيرفض كل إرسال
    if (governorates.size === 0 || governorates.size !== document.governorates.length) throw new Error('places: governorate names must be present and unique');
    loaded = { document, etag: `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`, governorates };
  }
  return loaded;
}

/** المحافظة اسم `name_ar` لإحدى محافظات القائمة كما هو، بلا تطبيع: ما يُخزَّن هو ما يُفلتر به. */
export function isGovernorate(value: string): boolean {
  return places().governorates.has(value);
}

/** 422 بمؤشر الحقل حين لا تكون القيمة محافظة من القائمة (شكل الخطأ القائم). */
export function assertGovernorate(value: string | undefined, pointer = '/governorate'): void {
  if (value !== undefined && !isGovernorate(value)) throw ApiError.validation({ fields: [pointer] });
}

/**
 * `If-None-Match` بالمقارنة الضعيفة (RFC 9110): `*` أو أحد الوسوم يطابق. البادئة `W/` تُقص، ولاحقة مُرمِّز الحافة (`"…-gzip"`،
 * كما في `normalizeIfMatch`) كذلك؛ الوسم ست عشري بلا شرطة فلا التباس.
 */
export function ifNoneMatchSatisfied(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((raw) => {
    const value = raw.trim();
    if (value === '*') return true;
    const match = /^"([0-9a-f]+)(?:-[A-Za-z0-9]+)?"$/.exec(value.startsWith('W/') ? value.slice(2) : value);
    return match !== null && `"${match[1]}"` === etag;
  });
}
