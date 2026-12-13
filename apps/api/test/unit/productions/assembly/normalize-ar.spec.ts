import { normalizeArabic, normalizedWords } from '../../../../src/productions/assembly/normalize-ar';

describe('normalizeArabic (comparison only)', () => {
  it('strips diacritics, tatweel, direction marks and punctuation, and unifies alef, yaa and taa marbuta', () => {
    expect(normalizeArabic('أُعْلِنَ')).toBe('اعلن');
    expect(normalizeArabic('إِلـــى')).toBe('الي');
    expect(normalizeArabic('آمنة.')).toBe('امنه');
    expect(normalizeArabic('\u200Fالمدينةُ،  اليوم!')).toBe('المدينه اليوم');
    expect(normalizeArabic('ٱلوفد')).toBe('الوفد');
  });

  it('drops words that are punctuation alone', () => {
    expect(normalizedWords(['وصل', '،', 'الوفد', '...'])).toEqual(['وصل', 'الوفد']);
  });
});
