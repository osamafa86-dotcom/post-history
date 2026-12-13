import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { ApiError } from '../common/errors';
import { DB, type Database } from '../database/database.module';
import { auditLog, materialFiles, productionDrafts } from '../database/schema/schema';
import type { components } from '../generated/api';
import type { Principal } from '../identity/principal';
import { downloadName, OBJECT_STORAGE, type ObjectStorage } from '../verification/object-storage';
import { canEditMaterial, canSeeProduced, clientProxyHidden, EDITOR_ONLY_KINDS, findScoped, PRODUCTION_ONLY_KINDS, voiceNoteDerivative } from './material-store';
import { canRequestRender, renderNotAllowed, renderStateFailures } from './renders.service';
import { canReviewDrafts, productionNotAllowed, rightsBlocked } from '../productions/policy';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DERIVATIVE_KINDS = ['proxy', 'hls', 'audio', 'thumbnail', 'transcript', 'captions', 'shot_list', 'circulated_render', 'produced', 'production_draft', 'production_cover'];
const DRAFT_KINDS: readonly string[] = ['production_draft', 'production_cover'];
const TTL_SECONDS = 600;

/**
 * رابط قراءة موقّع لمشتق verified من مادة يراها المستدعي (عقد v0.1). الأصل والملاحظة الصوتية وكل ما لا يُرى 404 بلا
 * تفريق، والتفريغ والترجمة لمن يملك تعديل المادة وحده (R11). مفتاح التخزين بالمعرّفات وحدها فلا يحمل الرابط اسم ملف ولا
 * مراسل. الرابط نفسه لا يُسجَّل ولا يدخل التدقيق؛ إصداره يُدقَّق، وللنوعين النصيين قراءةً حساسة بنوعهما. نسخة القالب
 * (circulated_render، ADR 0091) لأدوار طلبها وحدها، وتسقط بسقوط شرطي أصلها التحريري والحقوقي (409). ومشتق الملاحظة الصوتية
 * (ومنه audio) حكمه حكم التفريغ: لأدوار التعديل وحدها، وإصداره قراءة حساسة بمصدره (`voice_note`). والنسخة المُنتَجة
 * (produced، ADR 0104) لأدوار الإنتاج وحدها؛ المرفوعة من المونتير في حاوية الرفع، ومشتق العامل في حاوية الوسائط. وملف المسودة الآلية
 * وغلافها (ADR 0127) لأدوار المراجعة وحدها خلف PRODUCTION_DRAFTS_ENABLED، ويسقطان بسقوط الحقوق (409). المسودة العمودية تحمل ترجمة
 * محروقة من التفريغ، فإصدار رابطها، ورابط النسخة المُنتَجة المعتمدة منها، قراءة حساسة بالترجمة (`captions`).
 */
@Injectable()
export class FileDownloadService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async downloadUrl(p: Principal, materialId: string, fileId: string): Promise<components['schemas']['FileDownloadUrl']> {
    const material = UUID.test(fileId) ? await findScoped(this.db, p, materialId) : undefined;
    if (!material || !this.storage.presignGet) throw ApiError.notFound();
    const [file] = await this.db
      .select({ id: materialFiles.id, kind: materialFiles.kind, storageKey: materialFiles.storageKey, derivedFromId: materialFiles.derivedFromId, mimeType: materialFiles.mimeType })
      .from(materialFiles)
      .where(
        and(
          eq(materialFiles.id, fileId),
          eq(materialFiles.materialId, materialId),
          eq(materialFiles.state, 'verified'),
          inArray(materialFiles.kind, DERIVATIVE_KINDS),
        ),
      );
    if (!file?.storageKey || (EDITOR_ONLY_KINDS.includes(file.kind) && !canEditMaterial(p, material))) throw ApiError.notFound();
    // مشتق الملاحظة الصوتية (ومنه audio) يأخذ حكم تفريغها: لأدوار التعديل وحدها، وإصداره قراءة حساسة
    const fromVoiceNote = voiceNoteDerivative(file, await this.voiceNoteSource(materialId, file.derivedFromId));
    if (fromVoiceNote && !canEditMaterial(p, material)) throw ApiError.notFound();
    if (PRODUCTION_ONLY_KINDS.includes(file.kind) && !canSeeProduced(p, material)) throw ApiError.notFound();
    // نسخة الهاتف الخفيفة لصاحب المادة وحده (ADR 0115)
    if (clientProxyHidden(p, material, file)) throw ApiError.notFound();
    if (file.kind === 'circulated_render') {
      if (!canRequestRender(p, material)) throw ApiError.notFound();
      const failed = renderStateFailures(material);
      if (failed.length > 0) throw renderNotAllowed(failed);
    }
    if (DRAFT_KINDS.includes(file.kind)) {
      if (!this.config.PRODUCTION_DRAFTS_ENABLED || !canReviewDrafts(p, material)) throw ApiError.notFound();
      if (rightsBlocked(material)) throw productionNotAllowed(['rights_state']);
    }
    const captions = await this.burnedCaptions(file);
    // مشتقات العامل في حاوية الوسائط، والوكيل المرفوع من العميل في حاوية الرفع
    const bucket = file.derivedFromId ? this.config.S3_BUCKET_MEDIA : this.config.S3_BUCKET_UPLOADS;
    const now = new Date();
    // تنزيل لا عرض: الرابط يحمل اسم الملف (`attachment`)، فلا تنتقل الصفحة إلى الملف الخام. البث إلى المشغّل يمرّ بالـBFF ولا ينقل الترويسة.
    const url = this.storage.presignGet(bucket, file.storageKey, TTL_SECONDS, now, downloadName(file.storageKey, file.kind, materialId, file.mimeType));
    const sensitive = EDITOR_ONLY_KINDS.includes(file.kind) || fromVoiceNote || captions;
    // المشتق النصي بنوعه، ومشتق الملاحظة الصوتية الآخر بمصدره، والمسودة العمودية بترجمتها المحروقة
    const fieldKey = EDITOR_ONLY_KINDS.includes(file.kind) ? file.kind : captions ? 'captions' : 'voice_note';
    await this.db.insert(auditLog).values({
      actorId: p.userId,
      action: sensitive ? 'material.sensitive_read' : 'material_file.download_url_issued',
      targetType: sensitive ? 'material' : 'material_file',
      targetId: sensitive ? materialId : file.id,
      details: sensitive ? { material_id: materialId, file_id: file.id, field_keys: [fieldKey] } : { material_id: materialId, file_id: file.id },
      hash: Buffer.alloc(32),
    });
    return { url, expires_at: new Date(now.getTime() + TTL_SECONDS * 1000).toISOString() };
  }

  /** ملف مسودة عمودية (9:16)، أو نسخة مُنتَجة اعتُمدت منها: فيه ترجمة محروقة من التفريغ. */
  private async burnedCaptions(file: { id: string; kind: string; derivedFromId: string | null }): Promise<boolean> {
    const draftFile = file.kind === 'production_draft' ? file.id : file.kind === 'produced' ? file.derivedFromId : null;
    if (!draftFile) return false;
    const [d] = await this.db
      .select({ template: productionDrafts.template })
      .from(productionDrafts)
      .where(eq(productionDrafts.fileId, draftFile));
    return d?.template === 'vertical_story';
  }

  /** مصدر المشتق إن كان ملاحظة صوتية من المادة نفسها: مجموعة بمعرّفه، وإلا فارغة. */
  private async voiceNoteSource(materialId: string, derivedFromId: string | null): Promise<ReadonlySet<string>> {
    if (!derivedFromId) return new Set();
    const [source] = await this.db
      .select({ id: materialFiles.id })
      .from(materialFiles)
      .where(and(eq(materialFiles.id, derivedFromId), eq(materialFiles.materialId, materialId), eq(materialFiles.kind, 'voice_note')));
    return new Set(source ? [source.id] : []);
  }
}
