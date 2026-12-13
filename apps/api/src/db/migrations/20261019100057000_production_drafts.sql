-- Up Migration
-- الإنتاج الذاتي للمواد v1 (ADR 0127، قرار المالك 2026-12-12 وموافقة المنسّق): الذكاء الاصطناعي يجهّز ولا ينشر. يلي 056.
--   * ثلاثة أنواع ملفات: shots (حدود اللقطات وجودتها من عامل الذكاء الاصطناعي، واحد لكل أصل)، وproduction_draft
--     وproduction_cover (فيديو المسودة الآلية وغلافها، مشتقان من الأصل، عدة مسودات لكل أصل وفرادتها في production_drafts).
--   * material_understandings: حالة الفهم الآلي لكل أصل (التفريغ واللقطات) كما يبلّغها العامل؛ حالات وحدها بلا نص.
--   * production_drafts: المسودة الآلية بطلبها وقائمة قصها (EDL، بمخطط contracts/schemas/production-edl.json، بلا نص كلام)
--     ولقطة العنوان والمكان، وحالتا إنتاجها ومراجعتها. مسودة آلية واحدة لكل (أصل، قالب) هي منع التكرار للمسار الآلي.
--   * خمسة أحداث بمعرّفات ورموز وحدها، وأربعة مفاتيح تدقيق.
-- الفهرس material_files_derived_kind_key يستثني النوعين الجديدين كما استثنى circulated_render (ترحيل 038): تسجيل المشتق في
-- الخادم (media.service، DERIVED_KIND_UNIQUE) يستدل الفهرس الجزئي بشرطه الحرفي، فيتغيّر الشرطان معًا في هذا الطلب، واختبار
-- الدخان يثبت أن الشرط القديم لم يعد يطابقه. والنسخة المُنتَجة من مسودة معتمدة مشتقة من ملف المسودة، فهي واحدة لكل مسودة ولا
-- تصطدم بـ produced الذي يشتقه عامل الوسائط من الأصل.
ALTER TABLE material_files DROP CONSTRAINT material_files_kind_check;
ALTER TABLE material_files ADD CONSTRAINT material_files_kind_check
  CHECK (kind IN ('original', 'proxy', 'hls', 'audio', 'thumbnail', 'voice_note', 'export', 'transcript', 'captions',
                  'watermarked_preview', 'shot_list', 'delivery', 'produced', 'circulated_render',
                  'shots', 'production_draft', 'production_cover'));
-- المسودة وغلافها مشتقان دائمًا
ALTER TABLE material_files ADD CONSTRAINT material_files_production_derived_check
  CHECK (kind NOT IN ('production_draft', 'production_cover') OR derived_from_id IS NOT NULL);
DROP INDEX material_files_derived_kind_key;
CREATE UNIQUE INDEX material_files_derived_kind_key ON material_files (derived_from_id, kind)
  WHERE derived_from_id IS NOT NULL AND kind NOT IN ('delivery', 'circulated_render', 'production_draft', 'production_cover');

CREATE TABLE material_understandings (
  file_id          uuid PRIMARY KEY,
  material_id      uuid NOT NULL REFERENCES materials (id) ON DELETE CASCADE,
  transcript_state text NOT NULL,
  shots_state      text NOT NULL,
  completed_at     timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT material_understandings_file_fkey FOREIGN KEY (file_id, material_id)
    REFERENCES material_files (id, material_id) ON DELETE CASCADE,
  CONSTRAINT material_understandings_transcript_state_check CHECK (transcript_state IN ('ready', 'no_audio', 'failed', 'disabled')),
  CONSTRAINT material_understandings_shots_state_check CHECK (shots_state IN ('ready', 'failed'))
);
CREATE INDEX material_understandings_material_idx ON material_understandings (material_id);
CREATE TRIGGER material_understandings_set_updated_at BEFORE UPDATE ON material_understandings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- القالب يحدد المقاس ومدى المدة المستهدفة (الفيديو كله بمقدمته وخاتمته)؛ العنوان لقطة من عنوان المادة الذي كتبه الإنسان
-- بقاعدة نص القالب (render_text_valid، ترحيل 037) والمكان كذلك (≤ 44). EDL كائن JSON ≤ 256 KiB نصًّا، ويوافق صفّه في القالب
-- والمقاس وإصدار القواعد وبطاقة التحذير. الجهارة المستهدفة −14 LUFS للقالبين في الإصدار الأول. الحسم للجاهزة وحدها، والاعتماد
-- يلازم النسخة المُنتَجة والرفض سببه؛ ملاحظة الرفض بقاعدة ملاحظة المهمة ولا تدخل حدثًا ولا تدقيقًا.
CREATE TABLE production_drafts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  material_id          uuid NOT NULL REFERENCES materials (id) ON DELETE CASCADE,
  material_version     integer NOT NULL,
  source_file_id       uuid NOT NULL,
  template             text NOT NULL,
  aspect               text NOT NULL,
  target_duration_ms   integer NOT NULL,
  trigger              text NOT NULL,
  regenerate_of        uuid REFERENCES production_drafts (id) ON DELETE SET NULL,
  requested_by         uuid REFERENCES users (id),
  warning_card         boolean NOT NULL DEFAULT false,
  title_text           text NOT NULL,
  location_text        text,
  edl                  jsonb NOT NULL,
  rules_version        text NOT NULL,
  loudness_target_lufs numeric(4,1) NOT NULL DEFAULT -14,
  state                text NOT NULL DEFAULT 'requested',
  failure_reason       text,
  file_id              uuid UNIQUE REFERENCES material_files (id) ON DELETE SET NULL,
  cover_file_id        uuid UNIQUE REFERENCES material_files (id) ON DELETE SET NULL,
  produced_file_id     uuid UNIQUE REFERENCES material_files (id) ON DELETE SET NULL,
  output_duration_ms   integer,
  loudness_i_lufs      numeric(5,2),
  loudness_tp_dbtp     numeric(5,2),
  loudness_normalized  boolean,
  review               text NOT NULL DEFAULT 'pending',
  decided_by           uuid REFERENCES users (id),
  decided_at           timestamptz,
  reject_reason        text,
  reject_note          text,
  requested_at         timestamptz NOT NULL DEFAULT now(),
  started_at           timestamptz,
  completed_at         timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT production_drafts_source_fkey FOREIGN KEY (source_file_id, material_id)
    REFERENCES material_files (id, material_id) ON DELETE CASCADE,
  CONSTRAINT production_drafts_material_version_check CHECK (material_version >= 1),
  CONSTRAINT production_drafts_template_check CHECK (
    (template = 'news_report' AND aspect = 'horizontal' AND target_duration_ms BETWEEN 60000 AND 120000)
    OR (template = 'vertical_story' AND aspect = 'vertical' AND target_duration_ms BETWEEN 30000 AND 60000)),
  CONSTRAINT production_drafts_trigger_check CHECK (
    trigger IN ('auto', 'on_demand') AND (trigger = 'auto') = (requested_by IS NULL)),
  CONSTRAINT production_drafts_regenerate_of_check CHECK (regenerate_of IS NULL OR regenerate_of <> id),
  CONSTRAINT production_drafts_title_text_valid CHECK (public.render_text_valid(title_text, 80)),
  CONSTRAINT production_drafts_location_text_valid CHECK (location_text IS NULL OR public.render_text_valid(location_text, 44)),
  CONSTRAINT production_drafts_edl_check CHECK (
    jsonb_typeof(edl) = 'object' AND octet_length(edl::text) <= 262144
    AND edl ->> 'template' = template AND edl ->> 'aspect' = aspect AND edl ->> 'rules_version' = rules_version
    AND edl -> 'overlays' -> 'warning_card' = to_jsonb(warning_card)),
  CONSTRAINT production_drafts_rules_version_check CHECK (rules_version ~ '^assembly-v[1-9][0-9]{0,2}$'),
  CONSTRAINT production_drafts_loudness_target_check CHECK (loudness_target_lufs = -14),
  CONSTRAINT production_drafts_state_check CHECK (state IN ('requested', 'rendering', 'ready', 'failed')),
  CONSTRAINT production_drafts_ready_has_file CHECK ((state = 'ready') = (file_id IS NOT NULL)),
  CONSTRAINT production_drafts_ready_measured CHECK (
    (state = 'ready') = (output_duration_ms IS NOT NULL AND loudness_normalized IS NOT NULL)
    AND (output_duration_ms IS NULL OR output_duration_ms >= 0)
    AND (state = 'ready' OR (cover_file_id IS NULL AND loudness_i_lufs IS NULL AND loudness_tp_dbtp IS NULL))),
  CONSTRAINT production_drafts_failure_reason_check CHECK (
    (state = 'failed') = (failure_reason IS NOT NULL)
    AND (failure_reason IS NULL OR failure_reason IN ('source_unavailable', 'no_usable_footage', 'title_overflow', 'render_failed'))),
  -- requested ثم rendering حين يلتقطها العامل ثم ready أو failed النهائيتان؛ الفشل قد يسبق الالتقاط (no_usable_footage)
  CONSTRAINT production_drafts_started_at_check CHECK (
    (state = 'requested' AND started_at IS NULL) OR (state IN ('rendering', 'ready') AND started_at IS NOT NULL)
    OR state = 'failed'),
  CONSTRAINT production_drafts_completed_at_check CHECK ((state IN ('requested', 'rendering')) = (completed_at IS NULL)),
  CONSTRAINT production_drafts_review_check CHECK (
    review IN ('pending', 'approved', 'rejected')
    AND (review = 'pending') = (decided_by IS NULL AND decided_at IS NULL)
    AND (review = 'pending' OR (state = 'ready' AND decided_by IS NOT NULL AND decided_at IS NOT NULL))),
  CONSTRAINT production_drafts_approved_has_produced CHECK ((review = 'approved') = (produced_file_id IS NOT NULL)),
  CONSTRAINT production_drafts_reject_reason_check CHECK (
    (review = 'rejected') = (reject_reason IS NOT NULL)
    AND (reject_reason IS NULL OR reject_reason IN ('wrong_selection', 'poor_quality', 'captions_wrong', 'duration',
                                                    'sensitive_content', 'title_or_location', 'other'))),
  CONSTRAINT production_drafts_reject_note_check CHECK (
    reject_note IS NULL OR (review = 'rejected' AND public.render_text_valid(reject_note, 500)))
);
CREATE INDEX production_drafts_material_idx ON production_drafts (material_id, requested_at DESC);
-- مسودة آلية واحدة لكل (أصل، قالب): منع التكرار للمسار الآلي (INSERT … ON CONFLICT DO NOTHING)
CREATE UNIQUE INDEX production_drafts_auto_key ON production_drafts (source_file_id, template) WHERE trigger = 'auto';
-- الطابور: غير المنتهية بترتيب الطلب
CREATE INDEX production_drafts_unfinished_idx ON production_drafts (requested_at) WHERE state IN ('requested', 'rendering');
CREATE TRIGGER production_drafts_set_updated_at BEFORE UPDATE ON production_drafts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE outbox_events DROP CONSTRAINT outbox_events_type_check;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_type_check CHECK (type IN (
    'material.created', 'material.urgent_received', 'material.updated', 'material.version_created',
    'material.technical_transition', 'material.editorial_transition', 'material.rights_transition',
    'material.acknowledged', 'material.change_requested', 'material.accepted_for_production',
    'material.reserved', 'material.released', 'material.contributors_set', 'material.published',
    'material.rejected', 'material.accepted', 'material.resubmitted',
    'upload.started', 'upload.progress', 'upload.proxy_received', 'upload.original_received', 'upload.verified',
    'upload.deduplicated', 'upload.failed',
    'form.published', 'ai.draft_ready', 'notification.escalated',
    'auth.recovery_requested', 'auth.recovery_approved', 'user.status_changed', 'auth.recovery_completed',
    'export.requested', 'setting.changed',
    'catalog.listing_changed', 'license.delivery_requested',
    'order.status_changed', 'license.issued', 'license.revoked',
    'payout.status_changed',
    'render.requested', 'render.started', 'render.completed', 'render.failed',
    'assignment.created', 'assignment.state_changed',
    'tag.suggestions_changed', 'tag.rewritten',
    'platform_settings.changed',
    'user.roles_changed', 'buyer_organization.status_changed',
    'auth.passkey_added', 'auth.passkey_revoked', 'auth.recovery_codes_generated',
    'permission.granted',
    'production.requested', 'production.started', 'production.completed', 'production.failed', 'production.decided'));

-- حمولة أحداث المسودة معرّفات ورموز وحدها (ADR SEC-03): لا عنوان ولا مكان ولا قائمة قص ولا ملاحظة رفض
CREATE OR REPLACE FUNCTION outbox_payload_allowed_keys(event_type text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN event_type IN ('material.created', 'material.urgent_received', 'material.updated', 'material.version_created',
                        'material.acknowledged', 'material.change_requested', 'material.accepted_for_production',
                        'material.reserved', 'material.released', 'material.contributors_set', 'material.published',
                        'material.rejected', 'material.accepted', 'material.resubmitted')
      THEN ARRAY['material_id', 'priority', 'office_id', 'material_version', 'editorial_state', 'technical_state',
                 'rights_state', 'reserved_by', 'note_timecode_ms']
    WHEN event_type IN ('material.technical_transition', 'material.editorial_transition', 'material.rights_transition')
      THEN ARRAY['material_id', 'priority', 'office_id', 'track', 'from', 'to', 'note_timecode_ms']
    WHEN event_type IN ('upload.started', 'upload.proxy_received', 'upload.original_received', 'upload.verified',
                        'upload.deduplicated', 'upload.failed')
      THEN ARRAY['material_id', 'upload_session_id', 'file_id', 'kind', 'priority', 'receipt_number', 'failure_reason',
                 'duplicate_of_file_id']
    WHEN event_type = 'upload.progress'
      THEN ARRAY['material_id', 'upload_session_id', 'kind', 'priority', 'bytes_received', 'size_bytes']
    WHEN event_type = 'form.published'          THEN ARRAY['version']
    WHEN event_type = 'ai.draft_ready'          THEN ARRAY['material_id', 'job_id', 'route']
    WHEN event_type = 'notification.escalated'  THEN ARRAY['notification_id', 'material_id', 'priority', 'escalation_level', 'escalated_to']
    WHEN event_type IN ('auth.recovery_requested', 'auth.recovery_approved') THEN ARRAY['recovery_request_id', 'office_id']
    WHEN event_type = 'user.status_changed'     THEN ARRAY['user_id', 'status', 'reason_code', 'actor_id', 'occurred_at']
    WHEN event_type = 'auth.recovery_completed' THEN ARRAY['recovery_request_id', 'office_id']
    WHEN event_type = 'export.requested'        THEN ARRAY['material_id', 'source_file_id', 'requested_by']
    WHEN event_type = 'setting.changed'         THEN ARRAY['setting', 'value', 'actor_id', 'reason_code', 'occurred_at']
    WHEN event_type = 'catalog.listing_changed' THEN ARRAY['listing_id', 'material_id', 'material_version', 'source_file_id', 'state', 'suspended_reason']
    WHEN event_type = 'license.delivery_requested' THEN ARRAY['license_id', 'material_id', 'source_file_id', 'deliverables', 'produced_file_id']
    WHEN event_type = 'order.status_changed'    THEN ARRAY['order_id', 'organization_id', 'status', 'cancel_reason']
    WHEN event_type = 'license.issued'          THEN ARRAY['license_id', 'order_id', 'organization_id', 'material_id', 'material_version', 'license_type']
    WHEN event_type = 'license.revoked'         THEN ARRAY['license_id', 'organization_id', 'material_id', 'revoked_reason']
    WHEN event_type = 'payout.status_changed'   THEN ARRAY['payout_request_id', 'user_id', 'state', 'reason_code']
    WHEN event_type = 'render.requested'        THEN ARRAY['material_id', 'render_id', 'source_file_id', 'requested_by']
    WHEN event_type = 'render.started'          THEN ARRAY['material_id', 'render_id']
    WHEN event_type = 'render.completed'        THEN ARRAY['material_id', 'render_id', 'file_id']
    WHEN event_type = 'render.failed'           THEN ARRAY['material_id', 'render_id', 'failure_reason']
    WHEN event_type = 'assignment.created'      THEN ARRAY['material_id', 'assignment_id', 'priority', 'assignee_id', 'assigned_by']
    WHEN event_type = 'assignment.state_changed' THEN ARRAY['material_id', 'assignment_id', 'priority', 'assignee_id', 'from', 'to']
    WHEN event_type = 'tag.suggestions_changed' THEN ARRAY['suggestions_version']
    WHEN event_type = 'tag.rewritten'           THEN ARRAY['tag_rewrite_id', 'mode', 'materials_updated']
    WHEN event_type = 'platform_settings.changed' THEN ARRAY['settings_version', 'changed_fields']
    WHEN event_type = 'user.roles_changed'      THEN ARRAY['user_id']
    WHEN event_type = 'buyer_organization.status_changed' THEN ARRAY['organization_id', 'from', 'to', 'reason_code']
    WHEN event_type IN ('auth.passkey_added', 'auth.passkey_revoked') THEN ARRAY['passkey_id']
    WHEN event_type = 'auth.recovery_codes_generated' THEN ARRAY['codes_count']
    WHEN event_type = 'permission.granted'      THEN ARRAY['user_id', 'permission']
    WHEN event_type = 'production.requested'    THEN ARRAY['material_id', 'production_id', 'source_file_id', 'requested_by', 'trigger']
    WHEN event_type = 'production.started'      THEN ARRAY['material_id', 'production_id']
    WHEN event_type = 'production.completed'    THEN ARRAY['material_id', 'production_id', 'file_id']
    WHEN event_type = 'production.failed'       THEN ARRAY['material_id', 'production_id', 'failure_reason']
    WHEN event_type = 'production.decided'      THEN ARRAY['material_id', 'production_id', 'decision', 'reason_code', 'file_id']
    ELSE ARRAY[]::text[]
  END
$$;

-- التدقيق: معرّف المسودة وقالبها ومحفّزها وقرارها (reason_code وfile_id وmaterial_id وresult قائمة)
CREATE OR REPLACE FUNCTION audit_details_allowed_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['permission', 'target_user_id', 'material_id', 'file_id', 'upload_session_id', 'field_keys', 'track',
               'from', 'to', 'recovery_request_id', 'session_id', 'installation_id', 'form_version', 'notification_id',
               'result', 'reason_code', 'role', 'scope_kind', 'scope_id', 'approved_by', 'rule_id', 'setting', 'value',
               'listing_id', 'license_template_id', 'license_version', 'organization_id', 'conflict_id',
               'payout_request_id', 'policy_id', 'assignment_id', 'suggestions_version', 'tag_rewrite_id', 'mode',
               'materials_updated', 'settings_version', 'passkey_id', 'passkeys_revoked', 'codes_count',
               'production_id', 'template', 'trigger', 'decision']::text[]
$$;

-- Down Migration

CREATE OR REPLACE FUNCTION audit_details_allowed_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['permission', 'target_user_id', 'material_id', 'file_id', 'upload_session_id', 'field_keys', 'track',
               'from', 'to', 'recovery_request_id', 'session_id', 'installation_id', 'form_version', 'notification_id',
               'result', 'reason_code', 'role', 'scope_kind', 'scope_id', 'approved_by', 'rule_id', 'setting', 'value',
               'listing_id', 'license_template_id', 'license_version', 'organization_id', 'conflict_id',
               'payout_request_id', 'policy_id', 'assignment_id', 'suggestions_version', 'tag_rewrite_id', 'mode',
               'materials_updated', 'settings_version', 'passkey_id', 'passkeys_revoked', 'codes_count']::text[]
$$;

CREATE OR REPLACE FUNCTION outbox_payload_allowed_keys(event_type text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN event_type IN ('material.created', 'material.urgent_received', 'material.updated', 'material.version_created',
                        'material.acknowledged', 'material.change_requested', 'material.accepted_for_production',
                        'material.reserved', 'material.released', 'material.contributors_set', 'material.published',
                        'material.rejected', 'material.accepted', 'material.resubmitted')
      THEN ARRAY['material_id', 'priority', 'office_id', 'material_version', 'editorial_state', 'technical_state',
                 'rights_state', 'reserved_by', 'note_timecode_ms']
    WHEN event_type IN ('material.technical_transition', 'material.editorial_transition', 'material.rights_transition')
      THEN ARRAY['material_id', 'priority', 'office_id', 'track', 'from', 'to', 'note_timecode_ms']
    WHEN event_type IN ('upload.started', 'upload.proxy_received', 'upload.original_received', 'upload.verified',
                        'upload.deduplicated', 'upload.failed')
      THEN ARRAY['material_id', 'upload_session_id', 'file_id', 'kind', 'priority', 'receipt_number', 'failure_reason',
                 'duplicate_of_file_id']
    WHEN event_type = 'upload.progress'
      THEN ARRAY['material_id', 'upload_session_id', 'kind', 'priority', 'bytes_received', 'size_bytes']
    WHEN event_type = 'form.published'          THEN ARRAY['version']
    WHEN event_type = 'ai.draft_ready'          THEN ARRAY['material_id', 'job_id', 'route']
    WHEN event_type = 'notification.escalated'  THEN ARRAY['notification_id', 'material_id', 'priority', 'escalation_level', 'escalated_to']
    WHEN event_type IN ('auth.recovery_requested', 'auth.recovery_approved') THEN ARRAY['recovery_request_id', 'office_id']
    WHEN event_type = 'user.status_changed'     THEN ARRAY['user_id', 'status', 'reason_code', 'actor_id', 'occurred_at']
    WHEN event_type = 'auth.recovery_completed' THEN ARRAY['recovery_request_id', 'office_id']
    WHEN event_type = 'export.requested'        THEN ARRAY['material_id', 'source_file_id', 'requested_by']
    WHEN event_type = 'setting.changed'         THEN ARRAY['setting', 'value', 'actor_id', 'reason_code', 'occurred_at']
    WHEN event_type = 'catalog.listing_changed' THEN ARRAY['listing_id', 'material_id', 'material_version', 'source_file_id', 'state', 'suspended_reason']
    WHEN event_type = 'license.delivery_requested' THEN ARRAY['license_id', 'material_id', 'source_file_id', 'deliverables', 'produced_file_id']
    WHEN event_type = 'order.status_changed'    THEN ARRAY['order_id', 'organization_id', 'status', 'cancel_reason']
    WHEN event_type = 'license.issued'          THEN ARRAY['license_id', 'order_id', 'organization_id', 'material_id', 'material_version', 'license_type']
    WHEN event_type = 'license.revoked'         THEN ARRAY['license_id', 'organization_id', 'material_id', 'revoked_reason']
    WHEN event_type = 'payout.status_changed'   THEN ARRAY['payout_request_id', 'user_id', 'state', 'reason_code']
    WHEN event_type = 'render.requested'        THEN ARRAY['material_id', 'render_id', 'source_file_id', 'requested_by']
    WHEN event_type = 'render.started'          THEN ARRAY['material_id', 'render_id']
    WHEN event_type = 'render.completed'        THEN ARRAY['material_id', 'render_id', 'file_id']
    WHEN event_type = 'render.failed'           THEN ARRAY['material_id', 'render_id', 'failure_reason']
    WHEN event_type = 'assignment.created'      THEN ARRAY['material_id', 'assignment_id', 'priority', 'assignee_id', 'assigned_by']
    WHEN event_type = 'assignment.state_changed' THEN ARRAY['material_id', 'assignment_id', 'priority', 'assignee_id', 'from', 'to']
    WHEN event_type = 'tag.suggestions_changed' THEN ARRAY['suggestions_version']
    WHEN event_type = 'tag.rewritten'           THEN ARRAY['tag_rewrite_id', 'mode', 'materials_updated']
    WHEN event_type = 'platform_settings.changed' THEN ARRAY['settings_version', 'changed_fields']
    WHEN event_type = 'user.roles_changed'      THEN ARRAY['user_id']
    WHEN event_type = 'buyer_organization.status_changed' THEN ARRAY['organization_id', 'from', 'to', 'reason_code']
    WHEN event_type IN ('auth.passkey_added', 'auth.passkey_revoked') THEN ARRAY['passkey_id']
    WHEN event_type = 'auth.recovery_codes_generated' THEN ARRAY['codes_count']
    WHEN event_type = 'permission.granted'      THEN ARRAY['user_id', 'permission']
    ELSE ARRAY[]::text[]
  END
$$;

DELETE FROM notifications WHERE type IN ('production.requested', 'production.started', 'production.completed', 'production.failed', 'production.decided');
DELETE FROM outbox_events WHERE type IN ('production.requested', 'production.started', 'production.completed', 'production.failed', 'production.decided');
ALTER TABLE outbox_events DROP CONSTRAINT outbox_events_type_check;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_type_check CHECK (type IN (
    'material.created', 'material.urgent_received', 'material.updated', 'material.version_created',
    'material.technical_transition', 'material.editorial_transition', 'material.rights_transition',
    'material.acknowledged', 'material.change_requested', 'material.accepted_for_production',
    'material.reserved', 'material.released', 'material.contributors_set', 'material.published',
    'material.rejected', 'material.accepted', 'material.resubmitted',
    'upload.started', 'upload.progress', 'upload.proxy_received', 'upload.original_received', 'upload.verified',
    'upload.deduplicated', 'upload.failed',
    'form.published', 'ai.draft_ready', 'notification.escalated',
    'auth.recovery_requested', 'auth.recovery_approved', 'user.status_changed', 'auth.recovery_completed',
    'export.requested', 'setting.changed',
    'catalog.listing_changed', 'license.delivery_requested',
    'order.status_changed', 'license.issued', 'license.revoked',
    'payout.status_changed',
    'render.requested', 'render.started', 'render.completed', 'render.failed',
    'assignment.created', 'assignment.state_changed',
    'tag.suggestions_changed', 'tag.rewritten',
    'platform_settings.changed',
    'user.roles_changed', 'buyer_organization.status_changed',
    'auth.passkey_added', 'auth.passkey_revoked', 'auth.recovery_codes_generated',
    'permission.granted'));

-- النسخة المُنتَجة من مسودة معتمدة مشتقة من ملف المسودة: تُحذف قبله، ثم المسودات وملفاتها وملفات اللقطات
DELETE FROM material_files WHERE kind = 'produced'
  AND derived_from_id IN (SELECT id FROM material_files WHERE kind = 'production_draft');
DROP TABLE production_drafts;
DROP TABLE material_understandings;
DELETE FROM material_files WHERE kind IN ('production_draft', 'production_cover', 'shots');
DROP INDEX material_files_derived_kind_key;
CREATE UNIQUE INDEX material_files_derived_kind_key ON material_files (derived_from_id, kind)
  WHERE derived_from_id IS NOT NULL AND kind NOT IN ('delivery', 'circulated_render');
ALTER TABLE material_files DROP CONSTRAINT material_files_production_derived_check;
ALTER TABLE material_files DROP CONSTRAINT material_files_kind_check;
ALTER TABLE material_files ADD CONSTRAINT material_files_kind_check
  CHECK (kind IN ('original', 'proxy', 'hls', 'audio', 'thumbnail', 'voice_note', 'export', 'transcript', 'captions',
                  'watermarked_preview', 'shot_list', 'delivery', 'produced', 'circulated_render'));
