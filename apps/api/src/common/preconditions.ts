import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { map, type Observable } from 'rxjs';
import { ApiError } from './errors';

/**
 * يطبّع `If-Match` إلى شكله القوي `"<n>"` أو يعيد null للمشوّه (ADR 0012، ملحق الوسم الضعيف). شبكة التوزيع أمام
 * الويب تضغط الردود فتحوّل `ETag: "1"` إلى `W/"1"`، والعميل يعيدها كما قرأها؛ فتُقصّ البادئة `W/` والمسافات وتبقى
 * المقارنة على القيمة. البادئة بالكبيرة وحدها كما يكتبها المعيار (`weak = %s"W/"` حساسة للحالة)، فـ`w/"3"` و`W/3`
 * مشوّهتان تُرفضان كما كانت كل قيمة لا تطابق الشكل القوي.
 * وشكل ثانٍ من مُرمِّز الحافة: Caddy (`encode`) يُلحق اسم الترميز بالوسم القوي (`"3-gzip"`، وقد يُضعفه ما بعده إلى
 * `W/"3-gzip"`)؛ فتُقصّ لاحقة واحدة `-<حروف وأرقام>` بعد الأرقام. القيمة التي يصدرها الخادم أرقام فقط فلا التباس،
 * و`"3-"` و`"3-gzip-x"` مشوّهتان.
 */
export function normalizeIfMatch(header: string): string | null {
  const value = header.trim();
  const match = /^"([0-9]{1,19})(?:-[A-Za-z0-9]+)?"$/.exec(value.startsWith('W/') ? value.slice(2) : value);
  return match ? `"${match[1]}"` : null;
}

/**
 * `If-Match` المرسل يطابق الوسم الراهن `expected` (بشكله القوي) بعد التطبيع؛ الغائب يمر، والمشوّه لا يطابق شيئًا.
 */
export function ifMatchSatisfied(header: string | undefined, expected: string): boolean {
  return header === undefined || normalizeIfMatch(header) === expected;
}

/**
 * التزامن المتفائل (عقد v0.1، ADR 0012): `If-Match: "<n>"` اختياري؛ إن وُجد ولم يطابق القيمة الراهنة (row_version
 * للمادة، الإصدار الحالي للنموذج) يُرفض بـ 412 قبل أي كتابة. القيمة المشوّهة لا تطابق شيئًا فتُرفض كذلك، والضعيفة
 * `W/"<n>"` تُعامل كقيمتها القوية.
 */
export function assertIfMatch(header: string | undefined, current: number): void {
  if (!ifMatchSatisfied(header, `"${current}"`)) {
    throw new ApiError(412, 'precondition_failed', 'The resource has changed; read it again and retry.');
  }
}

/**
 * `ETag: "<row_version>"` على كل استجابة مادة. الاستجابة المعادة من منع التكرار لا تمر من هنا (تُكتب في
 * ErrorFilter) فتُضاف لها هناك من الجسم نفسه.
 */
@Injectable()
export class EtagInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      map((body) => {
        const version = (body as { row_version?: unknown } | null)?.row_version;
        if (typeof version === 'number' && !res.headersSent) res.setHeader('ETag', `"${version}"`);
        return body;
      }),
    );
  }
}
