import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { safePlaces, type Places } from "@/lib/places";
import { requireOk, type Api } from "./auth";
import { WebError } from "./errors";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", "Pragma": "no-cache", "Vary": "Cookie" };

/**
 * `GET /places` عبر الـBFF (ADR 0126): القائمة نفسها لكل مستخدم، فتُحفظ آخر نسخة بوسمها في ذاكرة العملية ويُسأل الخادم بـ
 * `If-None-Match`؛ 304 تعيد المحفوظة. ما يصل المتصفح القائمة البيضاء (`safePlaces`) وحدها. الطلب بعد التحقق من الجلسة كغيره.
 */
let cached: { etag: string; places: Places } | null = null;
// الوسم كما أرسله الخادم بعد قصّ `W/` ولاحقة المُرمِّز (ADR 0103): ست عشري بين علامتي تنصيص
const placesTag = (value: string | null) => {
  const trimmed = value?.trim() ?? "", match = /^"([0-9a-f]{1,64})(?:-[A-Za-z0-9]+)?"$/.exec(trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed);
  return match ? `"${match[1]}"` : null;
};

export async function placesRead(request: NextRequest, api: Api) {
  if (request.nextUrl.search) throw new WebError(400, "request_failed");
  const known = cached;
  const result = await api.GET("/places", known ? { headers: { "If-None-Match": known.etag } } : {});
  let places: Places;
  if (result.response.status === 304 && known) places = known.places;
  else {
    const safe = safePlaces(requireOk(result));
    if (!safe) throw new WebError(503, "temporarily_unavailable");
    const etag = placesTag(result.response.headers.get("ETag"));
    cached = etag ? { etag, places: safe } : null;
    places = safe;
  }
  return NextResponse.json(places, { headers: privateHeaders });
}

/** للاختبار وحده: ينسى المحفوظ. */
export function forgetPlaces() { cached = null; }
