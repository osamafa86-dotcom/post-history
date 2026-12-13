/**
 * تطبيع النص العربي للمقارنة وحدها (البدايات المتعثرة واللقطات المعادة)، لا للعرض: يحذف التشكيل والتطويل وعلامات
 * الاتجاه والترقيم، ويوحّد الألف والياء والتاء المربوطة. فـ «أُعلِنَ» و«اعلن» كلمة واحدة هنا.
 */
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL = /\u0640/g;
const BIDI_AND_CONTROL = /[\u0000-\u001F\u007F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const ALEF = /[\u0622\u0623\u0625\u0671\u0672\u0673]/g;
const PUNCTUATION = /[\p{P}\p{S}]/gu;

export function normalizeArabic(text: string): string {
  return text
    .normalize('NFC')
    .replace(BIDI_AND_CONTROL, '')
    .replace(DIACRITICS, '')
    .replace(TATWEEL, '')
    .replace(ALEF, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(PUNCTUATION, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/** كلمات مطبّعة؛ الكلمة التي تصير فارغة بعد التطبيع (علامة ترقيم وحدها) تسقط. */
export function normalizedWords(words: readonly string[]): string[] {
  return words.flatMap((w) => normalizeArabic(w).split(' ').filter(Boolean));
}
