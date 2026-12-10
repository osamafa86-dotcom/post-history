/**
 * الوسم بشكله القوي `"<n>"` أو null (ADR 0103، ملحق الوسم الضعيف). شبكة التوزيع أمام الويب تضغط الردود فتُضعف
 * `ETag: "1"` إلى `W/"1"`؛ فتُقصّ البادئة `W/` (بالكبيرة كما يكتبها المعيار) والمسافات، ويبقى الشكل القوي وحده مقبولًا.
 * يستعمله الـBFF على `If-Match` الوارد من المتصفح وعلى `ETag` الوارد من الخادم.
 */
export function strongTag(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim(), tag = trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
  return /^\x22[0-9]{1,19}\x22$/.test(tag) ? tag : null;
}

/**
 * الاستجابة نفسها (الجسم والحالة والترويسات) بـ `ETag` قوية مكان الضعيفة التي صنعها وسيط ضاغط، فتصحّ كل شاشة تقرأ
 * `headers.get("ETag")` وتعيدها في `If-Match`. الاستجابة بلا وسم ضعيف تعود كما هي.
 */
export function withStrongEtag(response: Response): Response {
  const tag = response.headers.get("ETag");
  if (!tag || !tag.startsWith("W/")) return response;
  const headers = new Headers(response.headers);
  headers.set("ETag", tag.slice(2));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
