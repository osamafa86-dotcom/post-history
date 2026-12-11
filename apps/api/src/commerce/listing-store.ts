import { and, desc, eq, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../database/database.module';
import { catalogListings, licenses, materialFiles } from '../database/schema/schema';
import { writeOutboxEvent } from '../outbox/outbox';

type ListingRow = typeof catalogListings.$inferSelect;

/** الأصل المتحقق منه للمادة: مصدر معاينة المشتري التي يبنيها عامل الوسائط من الحدث. */
export async function sourceFileId(executor: Executor, materialId: string): Promise<string | null> {
  const [file] = await executor
    .select({ id: materialFiles.id })
    .from(materialFiles)
    .where(and(eq(materialFiles.materialId, materialId), eq(materialFiles.kind, 'original'), eq(materialFiles.state, 'verified')))
    .orderBy(desc(materialFiles.verifiedAt))
    .limit(1);
  return file?.id ?? null;
}

/**
 * `catalog.listing_changed` في معاملة التغيير نفسها، بالمعرّفات والحالة وحدها (لا عنوان ولا سعر). مفتاح التكرار بوقت
 * التحديث بدقة القاعدة، فكل تغيير حدث واحد.
 */
export async function writeListingEvent(tx: Tx, listing: ListingRow, actorId: string | null): Promise<void> {
  const [{ at }] = (await tx.execute<{ at: string }>(sql`SELECT (extract(epoch FROM ${listing.updatedAt}::timestamptz) * 1000000)::bigint::text AS at`)).rows as [{ at: string }];
  await writeOutboxEvent(tx, {
    type: 'catalog.listing_changed',
    aggregateType: 'listing',
    aggregateId: listing.id,
    idempotencyKey: `catalog.listing_changed:${listing.id}:${at}`,
    actorId,
    payload: {
      listing_id: listing.id,
      material_id: listing.materialId,
      material_version: listing.materialVersion,
      source_file_id: await sourceFileId(tx, listing.materialId),
      state: listing.state,
      suspended_reason: listing.suspendedReason,
    },
  });
}

/**
 * ما يعلّق الإدراج المعروض آليًا: خروج الحقوق من `sellable`، أو وسم المادة بالحساسية (threat-model-commercial)، أو سقوط الاعتماد
 * التحريري للإصدار المعروض (إصدار جديد بتعديل بعد الاعتماد، أو خروج من `published`، ADR 0118).
 */
export type AutoSuspendReason = 'rights_changed' | 'sensitive_flagged' | 'editorial_changed';

/**
 * يُعلَّق الإدراج المعروض في معاملة التغيير نفسها وقبله، لأن محفّزات القاعدة ترفض التغيير ما دام معروضًا. لا يعود
 * `listed` إلا بطلب صريح يستوفي شروطه.
 */
export async function suspendListing(tx: Tx, materialId: string, reason: AutoSuspendReason, actorId: string | null): Promise<void> {
  const [suspended] = await tx
    .update(catalogListings)
    .set({ state: 'suspended', suspendedReason: reason, updatedBy: sql`COALESCE(${actorId}::uuid, ${catalogListings.updatedBy})` as never })
    .where(and(eq(catalogListings.materialId, materialId), eq(catalogListings.state, 'listed')))
    .returning();
  if (suspended) await writeListingEvent(tx, suspended, actorId);
}

/**
 * خروج حقوق المادة من `sellable` (حجب أو سحب) ووسمها بالحساسية يبطلان تراخيصها الفاعلة في المعاملة نفسها (ADR 0118): الحالة
 * `revoked` بسبب `rights_withdrawn` (القيمة في العقد والقاعدة)، فيتوقف التنزيل، و`license.revoked` لكل ترخيص بالمعرّفات وحدها ينبّه
 * المشتري. يعيد عدد التراخيص المبطَلة.
 */
export async function revokeMaterialLicenses(tx: Tx, materialId: string, actorId: string | null): Promise<number> {
  const revoked = await tx
    .update(licenses)
    .set({ status: 'revoked', revokedReason: 'rights_withdrawn', updatedAt: sql`now()` })
    .where(and(eq(licenses.materialId, materialId), eq(licenses.status, 'active')))
    .returning();
  for (const l of revoked) {
    await writeOutboxEvent(tx, {
      type: 'license.revoked',
      aggregateType: 'license',
      aggregateId: l.id,
      idempotencyKey: `license.revoked:${l.id}`,
      actorId,
      payload: { license_id: l.id, organization_id: l.organizationId, material_id: l.materialId, revoked_reason: 'rights_withdrawn' },
    });
  }
  return revoked.length;
}

type SensitivityFlags = { sensitivityMinors: boolean | null; sensitivityInjured: boolean | null; sensitivityGraphic: boolean | null };

/** المواد الموسومة بالحساسية (قاصرون، مصابون، مشاهد صادمة) خارج الكتالوج (threat-model-commercial، ملاحظة الأمن على #253). */
export function isSensitive(m: SensitivityFlags): boolean {
  return m.sensitivityMinors === true || m.sensitivityInjured === true || m.sensitivityGraphic === true;
}

/** حساسية «لم تُحدَّد» (ADR 0126): الأعلام الثلاثة NULL معًا. */
export function sensitivityNotStated(m: SensitivityFlags): boolean {
  return m.sensitivityMinors === null || m.sensitivityInjured === null || m.sensitivityGraphic === null;
}

/**
 * شرط البيع من جهة الحساسية: حُدّدت ولا علم فيها. «لم تُحدَّد» لا تُعرض ولا تُرخَّص ولا تُنزَّل حتى يحدّدها المكتب (ADR 0126)؛ الفشل
 * مغلق كما في محفّزات القاعدة (027 بعد 055، و047).
 */
export function sensitivityClear(m: SensitivityFlags): boolean {
  return !sensitivityNotStated(m) && !isSensitive(m);
}

/** أصل متحقق جديد لمادة معروضة: يُلمس الإدراج ويُكتب حدثه بـ `source_file_id` الجديد، في معاملة التحقق نفسها. */
export async function refreshListingSource(tx: Tx, materialId: string): Promise<void> {
  const [listing] = await tx
    .update(catalogListings)
    .set({ updatedAt: sql`now()` as never })
    .where(and(eq(catalogListings.materialId, materialId), eq(catalogListings.state, 'listed')))
    .returning();
  if (listing) await writeListingEvent(tx, listing, null);
}
