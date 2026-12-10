import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { validateBody, validateQuery } from '../common/contract';
import { ApiError } from '../common/errors';
import { DB, type Database } from '../database/database.module';
import { userPermissions, users } from '../database/schema/schema';
import type { components } from '../generated/api';
import { type Permission, Roles } from '../identity/principal';
import { writeOutboxEvent } from '../outbox/outbox';

const PERMISSIONS: readonly Permission[] = ['sensitive_location:read', 'protected_source:read', 'reporter_identity:read'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * الصلاحيات المستقلة (ADR SEC-03، و`reporter_identity:read` في ADR 0021): تُمنح لمستخدم بعينه لا لدور، ولا تُمنح تلقائيًا
 * حتى لمدير النظام، **ولا يمنحها المدير لنفسه** (ملحق ADR SEC-03 بتاريخ 2026-12-10): يمنحها له مدير نظام آخر.
 * المنح والسحب ذاتيا التكرار؛ محفّز القاعدة يكتب كلًّا منهما في audit_log، والسبب (للمنح وللسحب) في سجل الصلاحيات لا في التدقيق.
 * المنح الجديد يكتب حدث permission.granted في المعاملة نفسها، يُنبَّه به مديرو النظام غير المانح ورئيس التحرير.
 * السحب يسري عند الطلب التالي لأن الصلاحيات تُقرأ مع كل طلب.
 */
@Controller('users/:id/permissions')
export class PermissionsController {
  constructor(@Inject(DB) private readonly db: Database) {}

  /**
   * سجل المنح والسحب لهذا المستخدم، وتغييرات `reporter_legal_name_access` (ADR 0021) لأنها تغيّر الصلاحية الفعّالة
   * للجميع، من audit_log الأحدث أولًا. المؤشر رقم آخر صف. معرّفات وأكواد فقط: سبب المنح الحر لا يُقرأ.
   */
  @Get('history')
  @Roles('system_admin')
  async history(@Param('id') userId: string, @Query() query: Record<string, unknown>): Promise<components['schemas']['PermissionHistoryPage']> {
    const q = validateQuery<{ cursor?: string; limit?: number }>('/users/{id}/permissions/history', 'get', query);
    if (q.cursor !== undefined && !/^[0-9]{1,19}$/.test(q.cursor)) throw new ApiError(400, 'bad_request', 'Invalid cursor.', { params: ['cursor'] });
    await this.assertUser(userId);
    const limit = q.limit ?? 50;
    const before = q.cursor ? sql`AND id < ${q.cursor}::bigint` : sql``;
    const { rows } = await this.db.execute<{ id: string; action: string; actor_id: string | null; occurred_at: string; details: Record<string, string> }>(sql`
      (SELECT id, action, actor_id, occurred_at, details FROM audit_log
        WHERE target_type = 'user' AND target_id = ${userId} AND action IN ('permission.granted', 'permission.revoked') ${before}
        ORDER BY id DESC LIMIT ${limit + 1})
      UNION ALL
      (SELECT id, action, actor_id, occurred_at, details FROM audit_log
        WHERE target_type = 'setting' AND target_id = 'reporter_legal_name_access' AND action = 'setting.changed' ${before}
        ORDER BY id DESC LIMIT ${limit + 1})
      ORDER BY id DESC LIMIT ${limit + 1}`);
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => {
        const setting = r.action === 'setting.changed';
        return {
          id: String(r.id),
          kind: setting ? 'setting_changed' : r.action === 'permission.granted' ? 'permission_granted' : 'permission_revoked',
          permission: setting ? null : (r.details.permission as Permission),
          setting: setting ? 'reporter_legal_name_access' : null,
          value: setting ? (r.details.value as components['schemas']['ReporterIdentityAccess']) : null,
          actor_id: r.actor_id,
          occurred_at: new Date(r.occurred_at).toISOString(),
          reason_code: setting ? (r.details.reason_code ?? null) : null,
        };
      }),
      next_cursor: rows.length > limit ? String(page[page.length - 1]!.id) : null,
    };
  }

  @Put(':permission')
  @HttpCode(204)
  @Roles('system_admin')
  async grant(@Param('id') userId: string, @Param('permission') permission: string, @Body() body: unknown, @Req() req: Request): Promise<void> {
    if (!PERMISSIONS.includes(permission as Permission)) throw ApiError.validation({ fields: ['path:permission'] });
    const { reason } = validateBody<{ reason: string }>('/users/{id}/permissions/{permission}', 'put', body);
    const actorId = req.auth!.userId;
    // كالحالة والأدوار ورابط إعادة التعيين: لا يغيّر المدير ما يملكه هو على نفسه
    if (userId === actorId) throw new ApiError(403, 'forbidden_scope', 'An administrator cannot grant a permission to their own account; another administrator must.');
    await this.assertUser(userId);
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        INSERT INTO user_permissions (user_id, permission, granted_by, reason)
        VALUES (${userId}::uuid, ${permission}, ${actorId}::uuid, ${reason})
        ON CONFLICT (user_id, permission) WHERE revoked_at IS NULL DO NOTHING
        RETURNING id`);
      // المنح القائم لا يتكرر ولا يُنبَّه به ثانية
      const [granted] = rows;
      if (!granted) return;
      await writeOutboxEvent(tx, {
        type: 'permission.granted',
        aggregateType: 'user',
        aggregateId: userId,
        idempotencyKey: `permission.granted:${granted.id}`,
        actorId,
        payload: { user_id: userId, permission },
      });
    });
  }

  @Delete(':permission')
  @HttpCode(204)
  @Roles('system_admin')
  async revoke(@Param('id') userId: string, @Param('permission') permission: string, @Body() body: unknown, @Req() req: Request): Promise<void> {
    if (!PERMISSIONS.includes(permission as Permission)) throw ApiError.notFound();
    // السحب يطلب سببًا كالمنح، يُحفظ مع المنحة لا في التدقيق
    const { reason } = validateBody<{ reason: string }>('/users/{id}/permissions/{permission}', 'delete', body);
    await this.assertUser(userId);
    await this.db
      .update(userPermissions)
      .set({ revokedAt: sql`now()`, revokedBy: req.auth!.userId, revokeReason: reason })
      .where(and(eq(userPermissions.userId, userId), eq(userPermissions.permission, permission), isNull(userPermissions.revokedAt)));
  }

  private async assertUser(id: string): Promise<void> {
    if (!UUID.test(id)) throw ApiError.notFound();
    const [user] = await this.db.select({ id: users.id }).from(users).where(eq(users.id, id));
    if (!user) throw ApiError.notFound();
  }
}
