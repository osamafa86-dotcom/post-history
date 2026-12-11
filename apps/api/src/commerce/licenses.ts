import { Controller, Get, Header, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Request } from 'express';
import type { BlockList } from 'node:net';
import { clientBucket } from '../common/client-address';
import { validateQuery } from '../common/contract';
import { ApiError } from '../common/errors';
import { APP_CONFIG, type AppConfig, blockListOf } from '../config/config';
import { DB, type Database, type Executor } from '../database/database.module';
import { buyerOrganizations, licenseDownloadGrants, licenseTemplateVersions, licenses, materialFiles, materials, orderItems, orders, refundItems, refunds } from '../database/schema/schema';
import type { components } from '../generated/api';
import { Public } from '../identity/auth.guard';
import { type Principal, Roles } from '../identity/principal';
import type { RateLimiter } from '../identity/rate-limiter';
import { RateLimitsService } from '../identity/rate-limits.service';
import { iso } from '../materials/material-store';
import { validTimestamp } from '../uploads/uploads.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../verification/object-storage';
import { licenseTerms } from './license-templates.service';
import { sensitivityClear } from './listing-store';
import type { Currency } from './money';

type License = components['schemas']['License'];
type LicenseDownloadUrl = components['schemas']['LicenseDownloadUrl'];
type LicenseStatus = components['schemas']['LicenseStatus'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUYER_ROLES = ['buyer_admin', 'buyer_member'] as const;

const isBuyer = (p: Principal) => p.roles.some((r) => (BUYER_ROLES as readonly string[]).includes(r.role));
/** المشتري يرى تراخيص مؤسسته وحدها (العضو والمدير سواء)؛ الطاقم الكل. */
const scope = (p: Principal) => (isBuyer(p) ? eq(licenses.organizationId, p.organizationId ?? '00000000-0000-0000-0000-000000000000') : undefined);

/**
 * التراخيص الصادرة ورابط تنزيل حزمتها (العقد #303، ADR 0025 الجزءان 4 و9). الرابط موقّع قصير العمر
 * (LICENSE_DOWNLOAD_URL_SECONDS)، لا يُخزَّن في القاعدة (المنحة وحدها سجل) ولا في جدول منع التكرار (withoutTokens يحذف
 * `url`) ولا يُسجَّل. كل منحة تُحصى بقفل صف الترخيص حتى LICENSE_DOWNLOAD_LIMIT.
 */
@Injectable()
export class LicensesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async list(
    p: Principal,
    q: { status?: LicenseStatus; organization_id?: string; revoked_reason?: NonNullable<License['revoked_reason']>; refunded?: boolean; cursor?: string; limit?: number },
  ): Promise<components['schemas']['LicensePage']> {
    const limit = q.limit ?? 50;
    const after = q.cursor ? decodeCursor(q.cursor) : null;
    // بند الترخيص له استرداد قائم أو مكتمل؛ الفاشل لا يُحسب (قائمة المالية: ما أُبطل لسبب حقوقي ولم يُردّ ثمنه)
    const refunded = sql`EXISTS (SELECT 1 FROM ${refundItems} ri JOIN ${refunds} r ON r.id = ri.refund_id WHERE ri.order_item_id = ${licenses.orderItemId} AND r.status <> 'failed')`;
    const rows = await this.db
      .select({ id: licenses.id, at: sql<string>`${licenses.issuedAt}::text` })
      .from(licenses)
      .where(
        and(
          scope(p),
          !isBuyer(p) && q.organization_id ? eq(licenses.organizationId, q.organization_id) : undefined,
          q.status ? eq(licenses.status, q.status) : undefined,
          q.revoked_reason ? eq(licenses.revokedReason, q.revoked_reason) : undefined,
          q.refunded === undefined ? undefined : q.refunded ? refunded : sql`NOT ${refunded}`,
          after ? sql`(${licenses.issuedAt}, ${licenses.id}) < (${after.at}::timestamptz, ${after.id}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(licenses.issuedAt), desc(licenses.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await readMany(
        this.db,
        page.map((r) => r.id),
      ),
      next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.at, last.id])).toString('base64url') : null,
    };
  }

  /**
   * ما يُبطله خروج حقوق المادة من `sellable` (ADR 0118): عدد تراخيصها الفاعلة وعدد مؤسساتها، بالشرط نفسه الذي يُبطل به
   * `revokeMaterialLicenses`. عددان وحدهما، لأدوار على مستوى المؤسسة كلها (حارس الدور قبل البحث بالمعرّف).
   */
  async activeOnMaterial(materialId: string): Promise<components['schemas']['MaterialActiveLicenses']> {
    if (!UUID.test(materialId)) throw ApiError.notFound();
    const [material] = await this.db.select({ id: materials.id }).from(materials).where(eq(materials.id, materialId));
    if (!material) throw ApiError.notFound();
    const [r] = await this.db
      .select({ n: count(), organizations: sql<string>`count(DISTINCT ${licenses.organizationId})` })
      .from(licenses)
      .where(and(eq(licenses.materialId, materialId), eq(licenses.status, 'active')));
    return { active_licenses: Number(r?.n ?? 0), organizations: Number(r?.organizations ?? 0) };
  }

  async get(p: Principal, id: string): Promise<License> {
    if (!UUID.test(id)) throw ApiError.notFound();
    const [l] = await this.db.select({ id: licenses.id }).from(licenses).where(and(eq(licenses.id, id), scope(p)));
    if (!l) throw ApiError.notFound();
    return read(this.db, id);
  }

  async downloadUrl(p: Principal, id: string): Promise<LicenseDownloadUrl> {
    if (!UUID.test(id) || !this.storage.presignGet) throw ApiError.notFound();
    const ttl = this.config.LICENSE_DOWNLOAD_URL_SECONDS;
    const max = this.config.LICENSE_DOWNLOAD_LIMIT;
    const granted = await this.db.transaction(async (tx) => {
      // قفل صف الترخيص يسلسل المنح، فلا يتجاوز طلبان متزامنان الحد
      const [l] = await tx.select().from(licenses).where(and(eq(licenses.id, id), scope(p))).for('update');
      if (!l) throw ApiError.notFound();
      const [org] = await tx.select({ status: buyerOrganizations.status }).from(buyerOrganizations).where(eq(buyerOrganizations.id, l.organizationId));
      if (org?.status !== 'active') throw new ApiError(403, 'forbidden_scope', 'The organization cannot download until it is active.');
      const lapsed = l.validUntil !== null && Date.parse(iso(l.validUntil)!) <= Date.now();
      // لا رابط إلا والترخيص فاعل وحقوق مادته sellable وهي غير موسومة بالحساسية (ADR 0118)، ولو لم يُبطَل الترخيص بعد
      const [m] = await tx
        .select({
          rightsState: materials.rightsState,
          sensitivityMinors: materials.sensitivityMinors,
          sensitivityInjured: materials.sensitivityInjured,
          sensitivityGraphic: materials.sensitivityGraphic,
        })
        .from(materials)
        .where(eq(materials.id, l.materialId));
      const sellable = m !== undefined && m.rightsState === 'sellable' && sensitivityClear(m);
      if (l.status !== 'active' || lapsed || !sellable) throw new ApiError(409, 'license_not_active', 'The license is not active.');
      const [file] = await tx
        .select({ storageKey: materialFiles.storageKey })
        .from(materialFiles)
        .where(and(eq(materialFiles.licenseId, l.id), eq(materialFiles.kind, 'delivery'), eq(materialFiles.state, 'verified')))
        .orderBy(desc(materialFiles.verifiedAt))
        .limit(1);
      if (!file?.storageKey) throw new ApiError(409, 'delivery_not_ready', 'The delivery package is not ready yet.');
      const [{ n }] = (await tx.select({ n: count() }).from(licenseDownloadGrants).where(eq(licenseDownloadGrants.licenseId, l.id))) as [{ n: number }];
      if (Number(n) >= max) throw new ApiError(409, 'download_limit_reached', 'The download limit of this license is reached.');
      const [grant] = await tx
        .insert(licenseDownloadGrants)
        .values({ licenseId: l.id, issuedTo: p.userId, expiresAt: sql`now() + make_interval(secs => ${ttl})` })
        .returning({ expiresAt: licenseDownloadGrants.expiresAt });
      return { storageKey: file.storageKey, number: l.licenseNumber, expiresAt: iso(grant!.expiresAt)!, remaining: max - Number(n) - 1 };
    });
    // الحزمة تُحفظ باسم رقم الترخيص الذي يعرفه المشتري ويتحقق منه (`PH-…`)
    const url = this.storage.presignGet(this.config.S3_BUCKET_MEDIA, granted.storageKey, ttl, undefined, `${granted.number}.zip`);
    return { url, expires_at: granted.expiresAt, downloads_remaining: granted.remaining };
  }
}

async function read(executor: Executor, id: string): Promise<License> {
  return (await readMany(executor, [id]))[0]!;
}

/** التراخيص بترتيب `ids`، في جملتين مهما كان عددها: صفحة القائمة لا تنفّذ جملة لكل صف. */
async function readMany(executor: Executor, ids: string[]): Promise<License[]> {
  if (ids.length === 0) return [];
  const rows = await executor
    .select({ l: licenses, item: orderItems, v: licenseTemplateVersions, orderNumber: orders.orderNumber })
    .from(licenses)
    .innerJoin(orderItems, eq(orderItems.id, licenses.orderItemId))
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(licenseTemplateVersions, and(eq(licenseTemplateVersions.templateId, orderItems.licenseTemplateId), eq(licenseTemplateVersions.version, orderItems.licenseVersion)))
    .where(inArray(licenses.id, ids));
  const delivered = await executor
    .selectDistinct({ licenseId: materialFiles.licenseId })
    .from(materialFiles)
    .where(and(inArray(materialFiles.licenseId, ids), eq(materialFiles.kind, 'delivery'), eq(materialFiles.state, 'verified')));
  const ready = new Set(delivered.map((d) => d.licenseId));
  const byId = new Map(rows.map((r) => [r.l.id, r]));
  return ids.map((id) => {
    const { l, item, v, orderNumber } = byId.get(id)!;
    return {
      id: l.id,
      license_number: l.licenseNumber,
      order_id: item.orderId,
      order_number: orderNumber,
      order_item_id: item.id,
      organization_id: l.organizationId,
      listing_id: item.listingId,
      material_version: item.materialVersion,
      title: { ar: item.titleAr, en: item.titleEn },
      license_template_id: item.licenseTemplateId,
      license_version: item.licenseVersion,
      terms: licenseTerms(v),
      price: { amount_minor: item.priceMinor, currency: item.currency as Currency },
      status: l.status as LicenseStatus,
      revoked_reason: l.revokedReason as License['revoked_reason'],
      valid_from: iso(l.validFrom)!,
      valid_until: iso(l.validUntil),
      exclusive_until: iso(l.exclusiveUntil),
      issued_at: iso(l.issuedAt)!,
      delivery_ready: ready.has(l.id),
    };
  });
}

function decodeCursor(cursor: string): { at: string; id: string } {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [unknown, unknown];
    if (typeof at === 'string' && validTimestamp(at) && typeof id === 'string' && UUID.test(id)) return { at, id };
  } catch {
    // يقع إلى 400 أدناه
  }
  throw new ApiError(400, 'bad_request', 'Invalid cursor.', { params: ['cursor'] });
}

/** ما على المادة من تراخيص فاعلة، لحوار تحويل الحقوق وللمالية (قرار المنسّق 2026-11-15). الأدوار كما في x-roles بالعقد. */
@Controller('materials/:id/active-licenses')
export class MaterialLicensesController {
  constructor(private readonly licensesService: LicensesService) {}

  @Get()
  @Roles('system_admin', 'editor_in_chief', 'rights_officer', 'finance')
  get(@Param('id') id: string): Promise<components['schemas']['MaterialActiveLicenses']> {
    return this.licensesService.activeOnMaterial(id);
  }
}

@Controller('licenses')
export class LicensesController {
  constructor(private readonly licensesService: LicensesService) {}

  @Get()
  @Roles('system_admin', 'finance', 'rights_officer', 'buyer_admin', 'buyer_member')
  list(@Query() query: Record<string, unknown>, @Req() req: Request): Promise<components['schemas']['LicensePage']> {
    return this.licensesService.list(req.principal!, validateQuery('/licenses', 'get', query));
  }

  @Get(':licenseId')
  @Roles('system_admin', 'finance', 'rights_officer', 'buyer_admin', 'buyer_member')
  get(@Param('licenseId') id: string, @Req() req: Request): Promise<License> {
    return this.licensesService.get(req.principal!, id);
  }

  @Post(':licenseId/download-url')
  @Roles('buyer_admin', 'buyer_member')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  downloadUrl(@Param('licenseId') id: string, @Req() req: Request): Promise<LicenseDownloadUrl> {
    return this.licensesService.downloadUrl(req.principal!, id);
  }
}

const LICENSE_NUMBER = /^PH-[0-9]{4}-[0-9A-HJKMNP-TV-Z]{10}$/;

/**
 * صفحة التحقق العامة (#406): بلا مصادقة ولا كوكي، وبثلاثة حقول وحدها (الرقم والحالة والنهاية)، فرقم متداول لا يكشف ما
 * رُخّص ولا لمن. محدودة المعدل لكل عنوان، والرقم المجهول أو غير الصالح 404 واحد لا يميّز بينهما.
 */
@Controller('license-verifications')
export class LicenseVerificationsController {
  private readonly bff: BlockList;
  private readonly byIp: RateLimiter;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) config: AppConfig,
    limits: RateLimitsService,
  ) {
    this.bff = blockListOf(config.BFF_SOURCE_ADDRESSES);
    this.byIp = limits.create('license-verify-ip', config.LICENSE_VERIFY_RATE_LIMIT_MAX);
  }

  @Public()
  @Get(':licenseNumber')
  @Header('Cache-Control', 'no-store')
  async verify(@Param('licenseNumber') licenseNumber: string, @Req() req: Request): Promise<components['schemas']['LicenseVerification']> {
    // IPv6 بشبكته /64 لا بعنوانه، فلا يتجاوز الحد بالدوران على عناوين شبكته
    const ip = clientBucket(req, this.bff);
    const wait = await this.byIp.retryAfter(ip);
    if (wait > 0) throw new ApiError(429, 'rate_limited', 'Too many attempts.', undefined, { 'Retry-After': String(wait) });
    await this.byIp.record(ip);
    if (!LICENSE_NUMBER.test(licenseNumber)) throw ApiError.notFound();
    const [l] = await this.db
      .select({ licenseNumber: licenses.licenseNumber, status: licenses.status, validUntil: licenses.validUntil })
      .from(licenses)
      .where(eq(licenses.licenseNumber, licenseNumber));
    if (!l) throw ApiError.notFound();
    return { license_number: l.licenseNumber, status: l.status as LicenseStatus, valid_until: iso(l.validUntil) };
  }
}
