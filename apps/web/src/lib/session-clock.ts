// نهاية جلسة الويب (ثماني ساعات مطلقة، ADR 0014) كما يعرفها هذا التبويب. الـBFF يعيد ما بقي منها بالثواني في ترويسة ردّ `/auth/me`،
// فتُحسب النهاية بساعة الجهاز نفسها (لا فرق بين ساعتين). منها يُعرف أن 401 عند نهايتها انتهاءٌ طبيعي لا إبطال، ويُنبَّه قبلها من يرفع.
// لا تُحفظ خارج ذاكرة الصفحة: تبويب يُفتح من جديد يعرفها من أول `/auth/me`.
export const remainingHeader = "X-Session-Remaining";
/** سماح بين حساب الـBFF ووصول ردّه، ولطلب انطلق قبل النهاية بلحظات. */
export const endingGraceMs = 60000;
let deadline: number | null = null;
const listeners = new Set<() => void>();

/** ما بقي بالثواني من ترويسة الـBFF؛ قيمة لا تُقرأ تُهمل. */
export function noteSessionRemaining(value: string | null, now = Date.now()) {
  if (value === null || !/^\d{1,6}$/.test(value)) return;
  const next = now + Number(value) * 1000;
  // النهاية ثابتة للجلسة؛ فرق ثوانٍ بين ردّين زمنُ الشبكة، فلا يُعاد الرسم له.
  if (deadline !== null && Math.abs(next - deadline) < 5000) return;
  deadline = next;
  for (const listener of listeners) listener();
}
export const sessionDeadline = () => deadline;
/** 401 الآن انتهاء طبيعي: النهاية معروفة وقد حلّت (بسماح دقيقة). */
export const endedNaturally = (now = Date.now()) => deadline !== null && now >= deadline - endingGraceMs;
export function subscribeSessionClock(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** للاختبار وحده. */
export function resetSessionClock() { deadline = null; }
