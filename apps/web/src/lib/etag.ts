/**
 * الوسم بشكله القوي `"<n>"` أو null (ADR 0103، ملحق الوسم الضعيف). شبكة التوزيع أمام الويب تضغط الردود فتُضعف
 * `ETag: "1"` إلى `W/"1"`؛ فتُقصّ البادئة `W/` (بالكبيرة كما يكتبها المعيار) والمسافات، ويبقى الشكل القوي وحده مقبولًا.
 * وشكل ثانٍ من مُرمِّز الحافة (Caddy بـ `encode`): اسم الترميز ملحق بالوسم القوي (`"3-gzip"`، وقد يُضعَف إلى `W/"3-gzip"`)،
 * فتُقصّ لاحقة واحدة `-<حروف وأرقام>` بعد الأرقام؛ `"3-"` و`"3-gzip-x"` مشوّهتان.
 * يستعمله الـBFF على `If-Match` الوارد من المتصفح وعلى `ETag` الوارد من الخادم.
 */
export function strongTag(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim(), match = /^\x22([0-9]{1,19})(?:-[A-Za-z0-9]+)?\x22$/.exec(trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed);
  return match ? `"${match[1]}"` : null;
}

/**
 * الاستجابة نفسها (الجسم والحالة والترويسات) بـ `ETag` قوية مكان الضعيفة أو الموسومة بالترميز التي صنعها وسيط ضاغط، فتصحّ كل شاشة تقرأ
 * `headers.get("ETag")` وتعيدها في `If-Match`. الاستجابة بلا وسم ضعيف تعود كما هي.
 */
export function withStrongEtag(response: Response): Response {
  const tag = response.headers.get("ETag"), strong = strongTag(tag);
  if (!tag || !strong || strong === tag) return response;
  const headers = new Headers(response.headers);
  headers.set("ETag", strong);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
