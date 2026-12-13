import { bytea } from "../bytea"
import { pgTable, uuid, text, timestamp, index, foreignKey, unique, check, integer, jsonb, bigint, time, boolean, uniqueIndex, smallint, type AnyPgColumn, real, numeric, primaryKey, pgSequence } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"


export const schemaMigrationsIdSeq = pgSequence("schema_migrations_id_seq", {  startWith: "1", increment: "1", minValue: "1", maxValue: "2147483647", cache: "1", cycle: false })
export const receiptNumberSeq = pgSequence("receipt_number_seq", {  startWith: "1", increment: "1", minValue: "1", maxValue: "999999", cache: "1", cycle: false })

export const offices = pgTable("offices", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	nameAr: text("name_ar").notNull(),
	nameEn: text("name_en").notNull(),
	governorate: text(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

export const refreshTokens = pgTable("refresh_tokens", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	tokenHash: bytea("token_hash").notNull(),
	installationId: uuid("installation_id"),
	platform: text(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: 'string' }),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).notNull(),
	revokedAt: timestamp("revoked_at", { withTimezone: true, mode: 'string' }),
	replacedBy: uuid("replaced_by"),
}, (table) => [
	index("refresh_tokens_user_active_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")).where(sql`(revoked_at IS NULL)`),
	index("refresh_tokens_dead_idx").using("btree", sql`LEAST(expires_at, COALESCE(revoked_at, expires_at))`),
	foreignKey({
			columns: [table.replacedBy],
			foreignColumns: [table.id],
			name: "refresh_tokens_replaced_by_fkey"
		}),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "refresh_tokens_user_id_fkey"
		}).onDelete("cascade"),
	unique("refresh_tokens_token_hash_key").on(table.tokenHash),
	check("refresh_tokens_hash_len", sql`octet_length(token_hash) = 32`),
	check("refresh_tokens_platform_check", sql`(platform IS NULL) OR (platform = ANY (ARRAY['ios'::text, 'android'::text, 'web'::text]))`),
]);

export const pushDevices = pgTable("push_devices", {
	installationId: uuid("installation_id").primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	platform: text().notNull(),
	tokenEnc: bytea("token_enc").notNull(),
	appVersion: text("app_version"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	revokedAt: timestamp("revoked_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
	index("push_devices_user_active_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")).where(sql`(revoked_at IS NULL)`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "push_devices_user_id_fkey"
		}).onDelete("cascade"),
	check("push_devices_platform_check", sql`platform = ANY (ARRAY['ios'::text, 'android'::text, 'web'::text])`),
]);

export const uploadForms = pgTable("upload_forms", {
	version: integer().primaryKey().notNull(),
	materialTypes: text("material_types").array().default([""]).notNull(),
	schema: jsonb().notNull(),
	publishedAt: timestamp("published_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	publishedBy: uuid("published_by"),
}, (table) => [
	foreignKey({
			columns: [table.publishedBy],
			foreignColumns: [users.id],
			name: "upload_forms_published_by_fkey"
		}),
	check("upload_forms_material_types_known", sql`material_types <@ allowed_material_types()`),
	check("upload_forms_no_sensitive_fields_v0", sql`NOT jsonb_path_exists(schema, '$."fields"[*]?(@."sensitive" == true || @."type" == "location")'::jsonpath)`),
	check("upload_forms_schema_has_fields", sql`(schema ? 'fields'::text) AND (jsonb_typeof((schema -> 'fields'::text)) = 'array'::text)`),
	check("upload_forms_schema_is_object", sql`jsonb_typeof(schema) = 'object'::text`),
	check("upload_forms_schema_version_matches", sql`(schema ? 'version'::text) AND (((schema ->> 'version'::text))::integer = version)`),
	check("upload_forms_version_positive", sql`version >= 1`),
]);

export const materialTransitions = pgTable("material_transitions", {
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "material_transitions_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 9223372036854775807, cache: 1 }),
	materialId: uuid("material_id").notNull(),
	track: text().notNull(),
	fromState: text("from_state").notNull(),
	toState: text("to_state").notNull(),
	reason: text().notNull(),
	noteTimecodeMs: integer("note_timecode_ms"),
	actorId: uuid("actor_id"),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("material_transitions_material_idx").using("btree", table.materialId.asc().nullsLast().op("int8_ops"), table.id.asc().nullsLast().op("int8_ops")),
	foreignKey({
			columns: [table.actorId],
			foreignColumns: [users.id],
			name: "material_transitions_actor_id_fkey"
		}),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_transitions_material_id_fkey"
		}).onDelete("cascade"),
	check("material_transitions_changes_state", sql`from_state <> to_state`),
	check("material_transitions_reason_nonempty", sql`(char_length(reason) >= 1) AND (char_length(reason) <= 2000)`),
	check("material_transitions_timecode_nonneg", sql`(note_timecode_ms IS NULL) OR (note_timecode_ms >= 0)`),
	check("material_transitions_track_check", sql`track = ANY (ARRAY['technical'::text, 'editorial'::text, 'rights'::text])`),
]);

export const auditLog = pgTable("audit_log", {
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "audit_log_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 9223372036854775807, cache: 1 }),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	actorId: uuid("actor_id"),
	action: text().notNull(),
	targetType: text("target_type"),
	targetId: text("target_id"),
	installationId: uuid("installation_id"),
	details: jsonb().default({}).notNull(),
	prevHash: bytea("prev_hash"),
	hash: bytea("hash").notNull(),
}, (table) => [
	index("audit_log_actor_idx").using("btree", table.actorId.asc().nullsLast().op("int8_ops"), table.id.asc().nullsLast().op("int8_ops")).where(sql`(actor_id IS NOT NULL)`),
	index("audit_log_target_idx").using("btree", table.targetType.asc().nullsLast().op("int8_ops"), table.targetId.asc().nullsLast().op("text_ops"), table.id.asc().nullsLast().op("int8_ops")),
	check("audit_log_action_nonempty", sql`(char_length(action) >= 1) AND (char_length(action) <= 128)`),
	check("audit_log_details_is_object", sql`jsonb_typeof(details) = 'object'::text`),
	check("audit_log_details_whitelisted", sql`CHECK (audit_details_is_whitelisted(details`),
	check("audit_log_hash_len", sql`octet_length(hash) = 32`),
	check("audit_log_prev_hash_len", sql`(prev_hash IS NULL) OR (octet_length(prev_hash) = 32)`),
]);

export const uploadSessions = pgTable("upload_sessions", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	createdBy: uuid("created_by").notNull(),
	kind: text().notNull(),
	state: text().default('created').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
	filename: text().notNull(),
	mimeType: text("mime_type"),
	proxyMode: text("proxy_mode"),
	partSizeBytes: integer("part_size_bytes").notNull(),
	uploadPath: text("upload_path").default('tusd').notNull(),
	tusUploadId: text("tus_upload_id"),
	storageKey: text("storage_key"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	bytesReceived: bigint("bytes_received", { mode: "number" }).default(0).notNull(),
	clientSha256: bytea("client_sha256"),
	clientFingerprint: jsonb("client_fingerprint"),
	uploadTokenHash: bytea("upload_token_hash"),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).notNull(),
	fileId: uuid("file_id"),
	duplicateOfFileId: uuid("duplicate_of_file_id"),
	failureReason: text("failure_reason"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	hookReservedUntil: timestamp("hook_reserved_until", { withTimezone: true, mode: 'string' }),
	uploadTokenExpiresAt: timestamp("upload_token_expires_at", { withTimezone: true, mode: 'string' }),
	storageRemovedAt: timestamp("storage_removed_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
	index("upload_sessions_expiry_idx").using("btree", table.expiresAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(state = ANY (ARRAY['created'::text, 'in_progress'::text]))`),
	index("upload_sessions_inflight_idx").using("btree", table.state.asc().nullsLast().op("text_ops"), table.updatedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(state = ANY (ARRAY['created'::text, 'in_progress'::text]))`),
	index("upload_sessions_material_idx").using("btree", table.materialId.asc().nullsLast().op("timestamptz_ops"), table.createdAt.desc().nullsFirst().op("uuid_ops")),
	index("upload_sessions_owner_idx").using("btree", table.createdBy.asc().nullsLast().op("uuid_ops"), table.createdAt.desc().nullsFirst().op("uuid_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	index("upload_sessions_storage_pending_idx").using("btree", table.updatedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`((state = 'failed'::text) AND (storage_removed_at IS NULL))`),
	index("upload_sessions_scrub_idx").using("btree", table.updatedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`((state = ANY (ARRAY['verified'::text, 'failed'::text, 'deduplicated'::text])) AND (filename <> '-'::text))`),
	uniqueIndex("upload_sessions_tus_upload_id_key").using("btree", table.tusUploadId.asc().nullsLast().op("text_ops")).where(sql`(tus_upload_id IS NOT NULL)`),
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "upload_sessions_created_by_fkey"
		}),
	foreignKey({
			columns: [table.duplicateOfFileId],
			foreignColumns: [materialFiles.id],
			name: "upload_sessions_duplicate_of_file_id_fkey"
		}),
	foreignKey({
			columns: [table.fileId],
			foreignColumns: [materialFiles.id],
			name: "upload_sessions_file_id_fkey"
		}),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "upload_sessions_material_id_fkey"
		}).onDelete("cascade"),
	check("upload_sessions_bytes_received_range", sql`(bytes_received >= 0) AND (bytes_received <= size_bytes)`),
	check("upload_sessions_client_sha256_len", sql`(client_sha256 IS NULL) OR (octet_length(client_sha256) = 32)`),
	check("upload_sessions_dedup_has_target", sql`(state = 'deduplicated'::text) = (duplicate_of_file_id IS NOT NULL)`),
	check("upload_sessions_failed_has_reason", sql`(state = 'failed'::text) = (failure_reason IS NOT NULL)`),
	check("upload_sessions_failure_reason_check", sql`(failure_reason IS NULL) OR (failure_reason = ANY (ARRAY['checksum_mismatch'::text, 'invalid_file'::text, 'expired'::text, 'aborted'::text, 'storage_error'::text]))`),
	check("upload_sessions_filename_len", sql`(char_length(filename) >= 1) AND (char_length(filename) <= 255)`),
	check("upload_sessions_fingerprint_is_object", sql`(client_fingerprint IS NULL) OR (jsonb_typeof(client_fingerprint) = 'object'::text)`),
	check("upload_sessions_hook_reserved_created_only", sql`(hook_reserved_until IS NULL) OR (state = 'created'::text)`),
	check("upload_sessions_kind_check", sql`kind = ANY (ARRAY['original'::text, 'proxy'::text, 'voice_note'::text, 'produced'::text])`),
	check("upload_sessions_part_size_min", sql`part_size_bytes >= 1048576`),
	check("upload_sessions_proxy_mode_check", sql`(proxy_mode IS NULL) OR (proxy_mode = ANY (ARRAY['urgent'::text, 'normal'::text]))`),
	check("upload_sessions_proxy_mode_only_proxy", sql`(proxy_mode IS NULL) OR (kind = 'proxy'::text)`),
	check("upload_sessions_size_positive", sql`size_bytes > 0`),
	check("upload_sessions_state_check", sql`state = ANY (ARRAY['created'::text, 'in_progress'::text, 'completed'::text, 'verified'::text, 'failed'::text, 'deduplicated'::text])`),
	check("upload_sessions_token_expiry_within_session", sql`(upload_token_expires_at IS NULL) OR (upload_token_expires_at <= expires_at)`),
	check("upload_sessions_upload_path_check", sql`upload_path = ANY (ARRAY['tusd'::text, 'direct'::text, 'ietf'::text])`),
]);

export const recoveryRequests = pgTable("recovery_requests", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	state: text().default('pending_approval').notNull(),
	approvedBy: uuid("approved_by"),
	verificationNote: text("verification_note"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	decidedAt: timestamp("decided_at", { withTimezone: true, mode: 'string' }),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).notNull(),
	resetTokenHash: bytea("reset_token_hash"),
	resetTokenExpiresAt: timestamp("reset_token_expires_at", { withTimezone: true, mode: 'string' }),
	completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }),
	passwordSetAt: timestamp("password_set_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
	index("recovery_requests_pending_idx").using("btree", table.userId.asc().nullsLast().op("timestamptz_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")).where(sql`(state = 'pending_approval'::text)`),
	uniqueIndex("recovery_requests_reset_token_key").using("btree", table.resetTokenHash.asc().nullsLast().op("bytea_ops")).where(sql`(reset_token_hash IS NOT NULL)`),
	foreignKey({
			columns: [table.approvedBy],
			foreignColumns: [users.id],
			name: "recovery_requests_approved_by_fkey"
		}),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "recovery_requests_user_id_fkey"
		}).onDelete("cascade"),
	check("recovery_requests_approved_by_note", sql`(state <> 'approved'::text) OR ((approved_by IS NOT NULL) AND (verification_note IS NOT NULL))`),
	check("recovery_requests_completed_after_password", sql`(completed_at IS NULL) OR (password_set_at IS NOT NULL)`),
	check("recovery_requests_completed_needs_token", sql`(completed_at IS NULL) OR (reset_token_hash IS NOT NULL)`),
	check("recovery_requests_decision_consistent", sql`((state = 'pending_approval'::text) AND (decided_at IS NULL)) OR ((state <> 'pending_approval'::text) AND (decided_at IS NOT NULL))`),
	check("recovery_requests_reset_only_when_approved", sql`(reset_token_hash IS NULL) OR (state = 'approved'::text)`),
	check("recovery_requests_reset_token_consistent", sql`(reset_token_hash IS NULL) = (reset_token_expires_at IS NULL)`),
	check("recovery_requests_reset_token_hash_len", sql`(reset_token_hash IS NULL) OR (octet_length(reset_token_hash) = 32)`),
	check("recovery_requests_reset_token_max_24h", sql`(reset_token_expires_at IS NULL) OR (reset_token_expires_at <= (decided_at + '24:00:00'::interval))`),
	check("recovery_requests_state_check", sql`state = ANY (ARRAY['pending_approval'::text, 'approved'::text, 'rejected'::text, 'expired'::text])`),
]);

export const deviceAttestationKeys = pgTable("device_attestation_keys", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	platform: text().default('ios').notNull(),
	keyIdHash: bytea("key_id_hash").notNull(),
	publicKey: bytea("public_key").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	signCount: bigint("sign_count", { mode: "number" }).default(0).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: 'string' }),
	revokedAt: timestamp("revoked_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
	index("device_attestation_keys_user_active_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")).where(sql`(revoked_at IS NULL)`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "device_attestation_keys_user_id_fkey"
		}).onDelete("cascade"),
	unique("device_attestation_keys_key_id_hash_key").on(table.keyIdHash),
	check("device_attestation_keys_key_id_hash_len", sql`octet_length(key_id_hash) = 32`),
	check("device_attestation_keys_platform_check", sql`platform = 'ios'::text`),
	check("device_attestation_keys_sign_count_nonneg", sql`sign_count >= 0`),
]);

export const users = pgTable("users", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	email: text().notNull(),
	passwordHash: text("password_hash").notNull(),
	totpSecretEnc: bytea("totp_secret_enc"),
	totpEnabled: boolean("totp_enabled").default(false).notNull(),
	status: text().default('active').notNull(),
	officeId: uuid("office_id"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	lastLoginAt: timestamp("last_login_at", { withTimezone: true, mode: 'string' }),
	credentialResetRequired: boolean("credential_reset_required").default(false).notNull(),
	totpPendingSecretEnc: bytea("totp_pending_secret_enc"),
	legalNameEnc: bytea("legal_name_enc"),
	organizationId: uuid("organization_id"),
	workName: text("work_name"),
	membershipSuspended: boolean("membership_suspended").default(false).notNull(),
}, (table) => [
	uniqueIndex("users_email_lower_key").using("btree", sql`lower(email)`),
	index("users_office_idx").using("btree", table.officeId.asc().nullsLast().op("uuid_ops")).where(sql`(office_id IS NOT NULL)`),
	index("users_organization_idx").using("btree", table.organizationId.asc().nullsLast().op("uuid_ops")).where(sql`(organization_id IS NOT NULL)`),
	foreignKey({
			columns: [table.officeId],
			foreignColumns: [offices.id],
			name: "users_office_id_fkey"
		}),
	foreignKey({
			columns: [table.organizationId],
			foreignColumns: [buyerOrganizations.id],
			name: "users_organization_id_fkey"
		}),
	check("users_buyer_no_office", sql`(organization_id IS NULL) OR (office_id IS NULL)`),
	check("users_membership_needs_organization", sql`(NOT membership_suspended) OR (organization_id IS NOT NULL)`),
	check("users_status_check", sql`status = ANY (ARRAY['active'::text, 'suspended'::text, 'recovery'::text])`),
	check("users_totp_consistent", sql`(NOT totp_enabled) OR (totp_secret_enc IS NOT NULL)`),
	check("users_totp_pending_only_during_reset", sql`(totp_pending_secret_enc IS NULL) OR credential_reset_required`),
	check("users_work_name_format", sql`(work_name IS NULL) OR (((char_length(work_name) >= 1) AND (char_length(work_name) <= 80)) AND (work_name = btrim(work_name)) AND (work_name !~ '[\x01-\x1f\x7f\u202a-\u202e\u2066-\u2069]'::text))`),
	check("users_work_name_staff_only", sql`(work_name IS NULL) OR (organization_id IS NULL)`),
]);

export const materials = pgTable("materials", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	reporterId: uuid("reporter_id").notNull(),
	officeId: uuid("office_id"),
	title: text().notNull(),
	materialTypes: text("material_types").array().notNull(),
	governorate: text().notNull(),
	city: text().notNull(),
	shotAt: timestamp("shot_at", { withTimezone: true, mode: 'string' }),
	priority: text().notNull(),
	sensitivityMinors: boolean("sensitivity_minors"),
	sensitivityInjured: boolean("sensitivity_injured"),
	sensitivityGraphic: boolean("sensitivity_graphic"),
	displayNameMode: text("display_name_mode").notNull(),
	displayNamePseudonym: text("display_name_pseudonym"),
	gpsEnc: bytea("gps_enc"),
	formVersion: integer("form_version").notNull(),
	dynamicFields: jsonb("dynamic_fields").default({}).notNull(),
	technicalState: text("technical_state").default('pending').notNull(),
	editorialState: text("editorial_state").default('inbox').notNull(),
	rightsState: text("rights_state").default('unknown').notNull(),
	version: integer().default(1).notNull(),
	reservedBy: uuid("reserved_by"),
	reservedAt: timestamp("reserved_at", { withTimezone: true, mode: 'string' }),
	originalHeight: integer("original_height"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	originalDurationMs: bigint("original_duration_ms", { mode: "number" }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	rowVersion: bigint("row_version", { mode: "number" }).default(1).notNull(),
	acknowledgedBy: uuid("acknowledged_by"),
	acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true, mode: 'string' }),
	tags: text().array().default([""]).notNull(),
}, (table) => [
	index("materials_board_idx").using("btree", table.officeId.asc().nullsLast().op("uuid_ops"), table.editorialState.asc().nullsLast().op("timestamptz_ops"), table.priority.asc().nullsLast().op("uuid_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")),
	index("materials_office_state_created_idx").using("btree", table.officeId.asc().nullsLast().op("uuid_ops"), table.editorialState.asc().nullsLast().op("text_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("uuid_ops")),
	index("materials_cursor_idx").using("btree", table.createdAt.desc().nullsFirst().op("uuid_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	index("materials_governorate_shot_idx").using("btree", table.governorate.asc().nullsLast().op("timestamptz_ops"), table.shotAt.desc().nullsFirst().op("text_ops")),
	index("materials_reporter_idx").using("btree", table.reporterId.asc().nullsLast().op("uuid_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")),
	index("materials_reserved_idx").using("btree", table.reservedBy.asc().nullsLast().op("uuid_ops"), table.reservedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(reserved_by IS NOT NULL)`),
	index("materials_rights_idx").using("btree", table.rightsState.asc().nullsLast().op("timestamptz_ops"), table.editorialState.asc().nullsLast().op("timestamptz_ops"), table.updatedAt.desc().nullsFirst().op("timestamptz_ops")),
	index("materials_shot_cursor_idx").using("btree", table.shotAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("uuid_ops")),
	index("materials_technical_inflight_idx").using("btree", table.technicalState.asc().nullsLast().op("timestamptz_ops"), table.updatedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(technical_state = ANY (ARRAY['pending'::text, 'proxy_received'::text, 'original_received'::text]))`),
	index("materials_updated_cursor_idx").using("btree", table.updatedAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("uuid_ops")),
	foreignKey({
			columns: [table.acknowledgedBy],
			foreignColumns: [users.id],
			name: "materials_acknowledged_by_fkey"
		}),
	foreignKey({
			columns: [table.formVersion],
			foreignColumns: [uploadForms.version],
			name: "materials_form_version_fkey"
		}),
	foreignKey({
			columns: [table.officeId],
			foreignColumns: [offices.id],
			name: "materials_office_id_fkey"
		}),
	foreignKey({
			columns: [table.reporterId],
			foreignColumns: [users.id],
			name: "materials_reporter_id_fkey"
		}),
	foreignKey({
			columns: [table.reservedBy],
			foreignColumns: [users.id],
			name: "materials_reserved_by_fkey"
		}),
	check("materials_acknowledged_consistent", sql`(acknowledged_by IS NULL) = (acknowledged_at IS NULL)`),
	check("materials_display_name_mode_check", sql`display_name_mode = ANY (ARRAY['real_name'::text, 'pseudonym'::text, 'network'::text])`),
	check("materials_dynamic_fields_is_object", sql`jsonb_typeof(dynamic_fields) = 'object'::text`),
	check("materials_editorial_state_check", sql`editorial_state = ANY (ARRAY['inbox'::text, 'acknowledged'::text, 'reviewing'::text, 'needs_changes'::text, 'accepted'::text, 'in_production'::text, 'final_review'::text, 'published'::text, 'rejected'::text])`),
	check("materials_original_duration_nonneg", sql`(original_duration_ms IS NULL) OR (original_duration_ms >= 0)`),
	check("materials_original_height_positive", sql`(original_height IS NULL) OR (original_height > 0)`),
	check("materials_priority_check", sql`priority = ANY (ARRAY['urgent'::text, 'important'::text, 'normal'::text])`),
	check("materials_pseudonym_consistent", sql`(display_name_mode = 'pseudonym'::text) = (display_name_pseudonym IS NOT NULL)`),
	check("materials_reservation_consistent", sql`(reserved_by IS NULL) = (reserved_at IS NULL)`),
	check("materials_rights_state_check", sql`rights_state = ANY (ARRAY['unknown'::text, 'documented'::text, 'sellable'::text, 'blocked'::text, 'withdrawn'::text])`),
	check("materials_row_version_positive", sql`row_version >= 1`),
	check("materials_sensitivity_stated_together", sql`((sensitivity_minors IS NULL) = (sensitivity_injured IS NULL)) AND ((sensitivity_injured IS NULL) = (sensitivity_graphic IS NULL))`),
	check("materials_tags_valid", sql`CHECK (material_tags_valid(tags`),
	check("materials_technical_state_check", sql`technical_state = ANY (ARRAY['pending'::text, 'proxy_received'::text, 'original_received'::text, 'verified'::text, 'failed'::text])`),
	check("materials_title_len", sql`(char_length(title) >= 1) AND (char_length(title) <= 200)`),
	check("materials_types_known", sql`material_types <@ allowed_material_types()`),
	check("materials_types_nonempty", sql`cardinality(material_types) >= 1`),
	check("materials_version_positive", sql`version >= 1`),
]);

export const notificationRules = pgTable("notification_rules", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	name: text().notNull(),
	eventType: text("event_type").notNull(),
	priorities: text().array(),
	materialTypes: text("material_types").array(),
	scopeKind: text("scope_kind").default('all').notNull(),
	scopeId: text("scope_id").default('').notNull(),
	recipientRoles: text("recipient_roles").array().default([""]).notNull(),
	recipientPermissions: text("recipient_permissions").array().default([""]).notNull(),
	channels: text().array().notNull(),
	delaySeconds: integer("delay_seconds").default(0).notNull(),
	quietHoursStart: time("quiet_hours_start"),
	quietHoursEnd: time("quiet_hours_end"),
	quietHoursTz: text("quiet_hours_tz"),
	digestIntervalMinutes: integer("digest_interval_minutes"),
	assignment: boolean().default(false).notNull(),
	enabled: boolean().default(true).notNull(),
	rowVersion: integer("row_version").default(1).notNull(),
	createdBy: uuid("created_by"),
	updatedBy: uuid("updated_by"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("notification_rules_event_idx").using("btree", table.eventType.asc().nullsLast().op("text_ops"), table.enabled.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "notification_rules_created_by_fkey"
		}),
	foreignKey({
			columns: [table.updatedBy],
			foreignColumns: [users.id],
			name: "notification_rules_updated_by_fkey"
		}),
	check("notification_rules_channels_check", sql`(cardinality(channels) >= 1) AND (channels <@ ARRAY['in_app'::text, 'websocket'::text, 'apns'::text, 'fcm'::text, 'web_push'::text, 'email'::text, 'telegram'::text, 'whatsapp'::text, 'sms'::text])`),
	check("notification_rules_delay_range", sql`(delay_seconds >= 0) AND (delay_seconds <= 86400)`),
	check("notification_rules_digest_range", sql`(digest_interval_minutes IS NULL) OR ((digest_interval_minutes >= 15) AND (digest_interval_minutes <= 1440))`),
	check("notification_rules_event_type_check", sql`event_type = ANY (ARRAY['material.created'::text, 'material.urgent_received'::text, 'material.updated'::text, 'material.version_created'::text, 'material.technical_transition'::text, 'material.editorial_transition'::text, 'material.rights_transition'::text, 'material.acknowledged'::text, 'material.change_requested'::text, 'material.accepted_for_production'::text, 'material.reserved'::text, 'material.released'::text, 'material.contributors_set'::text, 'material.published'::text, 'upload.started'::text, 'upload.proxy_received'::text, 'upload.original_received'::text, 'upload.verified'::text, 'upload.deduplicated'::text, 'upload.failed'::text, 'ai.draft_ready'::text])`),
	check("notification_rules_has_recipient", sql`(cardinality(recipient_roles) + cardinality(recipient_permissions)) >= 1`),
	check("notification_rules_material_types_check", sql`(material_types IS NULL) OR ((cardinality(material_types) >= 1) AND (material_types <@ allowed_material_types()))`),
	check("notification_rules_name_len", sql`(char_length(name) >= 1) AND (char_length(name) <= 120)`),
	check("notification_rules_permissions_check", sql`recipient_permissions <@ ARRAY['sensitive_location:read'::text, 'protected_source:read'::text, 'reporter_identity:read'::text]`),
	check("notification_rules_priorities_check", sql`(priorities IS NULL) OR ((cardinality(priorities) >= 1) AND (priorities <@ ARRAY['urgent'::text, 'important'::text, 'normal'::text]))`),
	check("notification_rules_quiet_hours_consistent", sql`((quiet_hours_start IS NULL) = (quiet_hours_end IS NULL)) AND ((quiet_hours_start IS NULL) = (quiet_hours_tz IS NULL))`),
	check("notification_rules_roles_check", sql`recipient_roles <@ ARRAY['system_admin'::text, 'editor_in_chief'::text, 'supervisor'::text, 'producer'::text, 'finance'::text, 'reporter'::text, 'rights_officer'::text]`),
	check("notification_rules_row_version_pos", sql`row_version >= 1`),
	check("notification_rules_scope_id_check", sql`(scope_kind = 'all'::text) = (scope_id = ''::text)`),
	check("notification_rules_scope_kind_check", sql`scope_kind = ANY (ARRAY['all'::text, 'office'::text, 'governorate'::text])`),
]);

export const materialAssignments = pgTable("material_assignments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	assigneeId: uuid("assignee_id").notNull(),
	assignedBy: uuid("assigned_by").notNull(),
	state: text().default('assigned').notNull(),
	dueAt: timestamp("due_at", { withTimezone: true, mode: 'string' }).notNull(),
	note: text(),
	returnedBy: uuid("returned_by"),
	returnNote: text("return_note"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true, mode: 'string' }),
	startedAt: timestamp("started_at", { withTimezone: true, mode: 'string' }),
	closedAt: timestamp("closed_at", { withTimezone: true, mode: 'string' }),
	producedFileId: uuid("produced_file_id"),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("material_assignments_assignee_closed_idx").using("btree", table.assigneeId.asc().nullsLast().op("uuid_ops"), table.closedAt.desc().nullsFirst().op("uuid_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")).where(sql`(state = ANY (ARRAY['done'::text, 'returned'::text]))`),
	index("material_assignments_assignee_open_idx").using("btree", table.assigneeId.asc().nullsLast().op("uuid_ops"), table.dueAt.asc().nullsLast().op("uuid_ops"), table.id.asc().nullsLast().op("uuid_ops")).where(sql`(state = ANY (ARRAY['assigned'::text, 'acknowledged'::text, 'in_progress'::text]))`),
	index("material_assignments_material_idx").using("btree", table.materialId.asc().nullsLast().op("timestamptz_ops"), table.createdAt.desc().nullsFirst().op("uuid_ops")),
	uniqueIndex("material_assignments_open_key").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")).where(sql`(state = ANY (ARRAY['assigned'::text, 'acknowledged'::text, 'in_progress'::text]))`),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_assignments_material_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.assigneeId],
			foreignColumns: [users.id],
			name: "material_assignments_assignee_id_fkey"
		}),
	foreignKey({
			columns: [table.assignedBy],
			foreignColumns: [users.id],
			name: "material_assignments_assigned_by_fkey"
		}),
	foreignKey({
			columns: [table.returnedBy],
			foreignColumns: [users.id],
			name: "material_assignments_returned_by_fkey"
		}),
	foreignKey({
			columns: [table.materialId, table.producedFileId],
			foreignColumns: [materialFiles.id, materialFiles.materialId],
			name: "material_assignments_produced_file_fkey"
		}),
	check("material_assignments_produced_file_done_check", sql`(produced_file_id IS NULL) OR (state = 'done'::text)`),
	check("material_assignments_state_check", sql`state = ANY (ARRAY['assigned'::text, 'acknowledged'::text, 'in_progress'::text, 'done'::text, 'returned'::text])`),
	check("material_assignments_due_after_created", sql`due_at > created_at`),
	check("material_assignments_note_valid", sql`(note IS NULL) OR render_text_valid(note, 500)`),
	check("material_assignments_acknowledged_at_check", sql`((state = 'assigned'::text) AND (acknowledged_at IS NULL)) OR ((state = ANY (ARRAY['acknowledged'::text, 'in_progress'::text, 'done'::text])) AND (acknowledged_at IS NOT NULL)) OR (state = 'returned'::text)`),
	check("material_assignments_started_at_check", sql`((state = ANY (ARRAY['assigned'::text, 'acknowledged'::text])) AND (started_at IS NULL)) OR ((state = ANY (ARRAY['in_progress'::text, 'done'::text])) AND (started_at IS NOT NULL)) OR (state = 'returned'::text)`),
	check("material_assignments_closed_at_check", sql`(state = ANY (ARRAY['done'::text, 'returned'::text])) = (closed_at IS NOT NULL)`),
	check("material_assignments_returned_by_check", sql`(state = 'returned'::text) = (returned_by IS NOT NULL)`),
	check("material_assignments_return_note_check", sql`(return_note IS NULL) OR ((state = 'returned'::text) AND render_text_valid(return_note, 500))`),
]);

export const notifications = pgTable("notifications", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	eventId: bigint("event_id", { mode: "number" }).notNull(),
	type: text().notNull(),
	materialId: uuid("material_id"),
	title: text().notNull(),
	priority: text().default('normal').notNull(),
	state: text().default('sent').notNull(),
	assignmentState: text("assignment_state"),
	escalationLevel: integer("escalation_level").default(0).notNull(),
	escalateAt: timestamp("escalate_at", { withTimezone: true, mode: 'string' }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	readAt: timestamp("read_at", { withTimezone: true, mode: 'string' }),
	acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true, mode: 'string' }),
	recoveryRequestId: uuid("recovery_request_id"),
	ruleId: uuid("rule_id"),
	assignmentId: uuid("assignment_id"),
}, (table) => [
	index("notifications_assignment_idx").using("btree", table.assignmentId.asc().nullsLast().op("uuid_ops")).where(sql`(assignment_id IS NOT NULL)`),
	index("notifications_escalation_idx").using("btree", table.escalateAt.asc().nullsLast().op("timestamptz_ops")).where(sql`((acknowledged_at IS NULL) AND (escalate_at IS NOT NULL))`),
	index("notifications_inbox_idx").using("btree", table.userId.asc().nullsLast().op("timestamptz_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")),
	index("notifications_material_ack_due_idx").using("btree", table.materialId.asc().nullsLast().op("timestamptz_ops"), table.escalateAt.asc().nullsLast().op("timestamptz_ops")).where(sql`((assignment_state = 'assigned'::text) AND (acknowledged_at IS NULL) AND (material_id IS NOT NULL))`),
	index("notifications_material_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")).where(sql`(material_id IS NOT NULL)`),
	index("notifications_overdue_assignment_idx").using("btree", table.escalateAt.asc().nullsLast().op("timestamptz_ops")).where(sql`((assignment_state = 'assigned'::text) AND (acknowledged_at IS NULL))`),
	index("notifications_unread_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")).where(sql`(read_at IS NULL)`),
	index("notifications_read_idx").using("btree", table.readAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(read_at IS NOT NULL)`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "notifications_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.eventId],
			foreignColumns: [outboxEvents.id],
			name: "notifications_event_id_fkey"
		}),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "notifications_material_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.recoveryRequestId],
			foreignColumns: [recoveryRequests.id],
			name: "notifications_recovery_request_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.ruleId],
			foreignColumns: [notificationRules.id],
			name: "notifications_rule_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.assignmentId],
			foreignColumns: [materialAssignments.id],
			name: "notifications_assignment_id_fkey"
		}).onDelete("set null"),
	unique("notifications_user_event_key").on(table.userId, table.eventId),
	check("notifications_priority_check", sql`priority = ANY (ARRAY['urgent'::text, 'important'::text, 'normal'::text])`),
	check("notifications_state_check", sql`state = ANY (ARRAY['sent'::text, 'delivered'::text, 'read'::text, 'acknowledged'::text])`),
	check("notifications_assignment_state_check", sql`(assignment_state IS NULL) OR (assignment_state = ANY (ARRAY['assigned'::text, 'acknowledged'::text]))`),
	check("notifications_escalation_nonneg", sql`escalation_level >= 0`),
	check("notifications_read_consistent", sql`(state = ANY (ARRAY['read'::text, 'acknowledged'::text])) = (read_at IS NOT NULL)`),
	check("notifications_ack_consistent", sql`(state = 'acknowledged'::text) = (acknowledged_at IS NOT NULL)`),
]);

export const materialFiles = pgTable("material_files", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	kind: text().notNull(),
	state: text().default('uploading').notNull(),
	uploadSessionId: uuid("upload_session_id"),
	derivedFromId: uuid("derived_from_id"),
	storageKey: text("storage_key"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	sizeBytes: bigint("size_bytes", { mode: "number" }),
	sha256: bytea("sha256"),
	mimeType: text("mime_type"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	durationMs: bigint("duration_ms", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	startPtsUs: bigint("start_pts_us", { mode: "number" }),
	width: integer(),
	height: integer(),
	proxyMode: text("proxy_mode"),
	receiptNumber: text("receipt_number"),
	verifiedAt: timestamp("verified_at", { withTimezone: true, mode: 'string' }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	technical: jsonb(),
	headSha256: bytea("head_sha256"),
	tailSha256: bytea("tail_sha256"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	perceptualHash: bigint("perceptual_hash", { mode: "number" }).array(),
	alignmentOriginalFileId: uuid("alignment_original_file_id"),
	alignmentOffsetMs: integer("alignment_offset_ms"),
	alignmentConfidence: real("alignment_confidence"),
	alignmentMargin: real("alignment_margin"),
	alignmentReliable: boolean("alignment_reliable"),
	alignedAt: timestamp("aligned_at", { withTimezone: true, mode: 'string' }),
	licenseId: uuid("license_id"),
	mediaCheck: text("media_check"),
}, (table) => [
	uniqueIndex("material_files_delivery_license_key").using("btree", table.derivedFromId.asc().nullsLast().op("uuid_ops"), table.licenseId.asc().nullsLast().op("uuid_ops")).where(sql`(kind = 'delivery'::text)`),
	uniqueIndex("material_files_derived_kind_key").using("btree", table.derivedFromId.asc().nullsLast().op("uuid_ops"), table.kind.asc().nullsLast().op("uuid_ops")).where(sql`((derived_from_id IS NOT NULL) AND (kind <> ALL (ARRAY['delivery'::text, 'circulated_render'::text, 'production_draft'::text, 'production_cover'::text])))`),
	index("material_files_material_kind_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops"), table.kind.asc().nullsLast().op("uuid_ops")),
	index("material_files_recent_receipts_idx").using("btree", table.verifiedAt.desc().nullsFirst().op("timestamptz_ops")).where(sql`((receipt_number IS NOT NULL) AND (verified_at IS NOT NULL))`),
	uniqueIndex("material_files_receipt_number_key").using("btree", table.receiptNumber.asc().nullsLast().op("text_ops")).where(sql`(receipt_number IS NOT NULL)`),
	index("material_files_sha256_idx").using("btree", table.sha256.asc().nullsLast().op("bytea_ops")).where(sql`(sha256 IS NOT NULL)`),
	index("material_files_size_head_idx").using("btree", table.sizeBytes.asc().nullsLast().op("bytea_ops"), table.headSha256.asc().nullsLast().op("int8_ops")).where(sql`(head_sha256 IS NOT NULL)`),
	foreignKey({
			columns: [table.alignmentOriginalFileId],
			foreignColumns: [table.id],
			name: "material_files_alignment_original_file_id_fkey"
		}),
	foreignKey({
			columns: [table.derivedFromId],
			foreignColumns: [table.id],
			name: "material_files_derived_from_id_fkey"
		}),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_files_material_id_fkey"
		}).onDelete("cascade"),
	unique("material_files_id_material_key").on(table.id, table.materialId),
	check("material_files_alignment_check", sql`((alignment_original_file_id IS NULL) AND (alignment_offset_ms IS NULL) AND (alignment_confidence IS NULL) AND (alignment_margin IS NULL) AND (alignment_reliable IS NULL) AND (aligned_at IS NULL)) OR ((kind = 'proxy'::text) AND (alignment_original_file_id IS NOT NULL) AND (alignment_reliable IS NOT NULL) AND (aligned_at IS NOT NULL) AND ((alignment_offset_ms >= '-3600000'::integer) AND (alignment_offset_ms <= 3600000)) AND ((alignment_confidence >= (0)::double precision) AND (alignment_confidence <= (1)::double precision)) AND ((alignment_margin >= (0)::double precision) AND (alignment_margin <= (1)::double precision)))`),
	check("material_files_delivery_license_check", sql`(kind = 'delivery'::text) = (license_id IS NOT NULL)`),
	check("material_files_dims_positive", sql`((width IS NULL) OR (width > 0)) AND ((height IS NULL) OR (height > 0))`),
	check("material_files_head_sha256_len", sql`(head_sha256 IS NULL) OR (octet_length(head_sha256) = 32)`),
	check("material_files_kind_check", sql`kind = ANY (ARRAY['original'::text, 'proxy'::text, 'hls'::text, 'audio'::text, 'thumbnail'::text, 'voice_note'::text, 'export'::text, 'transcript'::text, 'captions'::text, 'watermarked_preview'::text, 'shot_list'::text, 'delivery'::text, 'produced'::text, 'circulated_render'::text, 'shots'::text, 'production_draft'::text, 'production_cover'::text])`),
	check("material_files_circulated_render_derived_check", sql`(kind <> 'circulated_render'::text) OR (derived_from_id IS NOT NULL)`),
	check("material_files_perceptual_hash_size", sql`(perceptual_hash IS NULL) OR (((cardinality(perceptual_hash) >= 1) AND (cardinality(perceptual_hash) <= 32)) AND (array_position(perceptual_hash, NULL::bigint) IS NULL))`),
	check("material_files_perceptual_hash_video_only", sql`(perceptual_hash IS NULL) OR (kind = 'original'::text)`),
	check("material_files_proxy_mode_check", sql`(proxy_mode IS NULL) OR (proxy_mode = ANY (ARRAY['urgent'::text, 'normal'::text]))`),
	check("material_files_proxy_mode_only_proxy", sql`(proxy_mode IS NULL) OR (kind = 'proxy'::text)`),
	check("material_files_receipt_format", sql`(receipt_number IS NULL) OR (receipt_number ~ '^R-[0-9]{6}-[0-9]{6}$'::text)`),
	check("material_files_receipt_only_original", sql`(receipt_number IS NULL) OR (kind = 'original'::text)`),
	check("material_files_sha256_len", sql`(sha256 IS NULL) OR (octet_length(sha256) = 32)`),
	check("material_files_size_nonneg", sql`(size_bytes IS NULL) OR (size_bytes >= 0)`),
	check("material_files_state_check", sql`state = ANY (ARRAY['uploading'::text, 'received'::text, 'verified'::text, 'failed'::text])`),
	check("material_files_tail_sha256_len", sql`(tail_sha256 IS NULL) OR (octet_length(tail_sha256) = 32)`),
	check("material_files_technical_whitelisted", sql`(technical IS NULL) OR material_file_technical_is_whitelisted(technical)`),
	check("material_files_verified_consistent", sql`(state = 'verified'::text) = (verified_at IS NOT NULL)`),
	check("material_files_verified_has_sha", sql`(state <> 'verified'::text) OR (sha256 IS NOT NULL)`),
	check("material_files_media_check_check", sql`(media_check IS NULL) OR (media_check = 'invalid'::text)`),
	check("material_files_media_check_only_original", sql`(media_check IS NULL) OR (kind = 'original'::text)`),
	check("material_files_production_derived_check", sql`(kind <> ALL (ARRAY['production_draft'::text, 'production_cover'::text])) OR (derived_from_id IS NOT NULL)`),
]);

export const materialRenders = pgTable("material_renders", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	materialVersion: integer("material_version").notNull(),
	sourceFileId: uuid("source_file_id").notNull(),
	template: text().notNull(),
	aspect: text().notNull(),
	titleLines: text("title_lines").array().notNull(),
	locationText: text("location_text"),
	label: text().notNull(),
	state: text().default('requested').notNull(),
	fileId: uuid("file_id"),
	failureReason: text("failure_reason"),
	requestedBy: uuid("requested_by").notNull(),
	requestedAt: timestamp("requested_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	startedAt: timestamp("started_at", { withTimezone: true, mode: 'string' }),
	completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("material_renders_material_idx").using("btree", table.materialId.asc().nullsLast().op("timestamptz_ops"), table.requestedAt.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_renders_material_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.sourceFileId],
			foreignColumns: [materialFiles.id],
			name: "material_renders_source_file_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.fileId],
			foreignColumns: [materialFiles.id],
			name: "material_renders_file_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.requestedBy],
			foreignColumns: [users.id],
			name: "material_renders_requested_by_fkey"
		}),
	unique("material_renders_file_id_key").on(table.fileId),
	check("material_renders_material_version_check", sql`material_version >= 1`),
	check("material_renders_template_check", sql`template = ANY (ARRAY['circulated'::text, 'witness'::text])`),
	check("material_renders_aspect_check", sql`aspect = ANY (ARRAY['vertical'::text, 'horizontal'::text, 'square'::text])`),
	check("material_renders_label_check", sql`label = ANY (ARRAY['circulated_footage'::text, 'none'::text])`),
	check("material_renders_title_lines_valid", sql`CHECK (render_title_lines_valid(title_lines`),
	check("material_renders_location_text_valid", sql`(location_text IS NULL) OR render_text_valid(location_text, 44)`),
	check("material_renders_started_at_check", sql`((state = 'requested'::text) AND (started_at IS NULL)) OR ((state = ANY (ARRAY['rendering'::text, 'ready'::text])) AND (started_at IS NOT NULL)) OR (state = 'failed'::text)`),
	check("material_renders_state_check", sql`state = ANY (ARRAY['requested'::text, 'rendering'::text, 'ready'::text, 'failed'::text])`),
	check("material_renders_ready_has_file", sql`(state = 'ready'::text) = (file_id IS NOT NULL)`),
	check("material_renders_failure_reason_check", sql`((state = 'failed'::text) = (failure_reason IS NOT NULL)) AND ((failure_reason IS NULL) OR (failure_reason = ANY (ARRAY['source_unavailable'::text, 'title_overflow'::text, 'render_failed'::text])))`),
	check("material_renders_completed_at_check", sql`(state = ANY (ARRAY['requested'::text, 'rendering'::text])) = (completed_at IS NULL)`),
]);

export const materialExports = pgTable("material_exports", {
	sourceFileId: uuid("source_file_id").primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	requestedBy: uuid("requested_by").notNull(),
	state: text().default('requested').notNull(),
	fileId: uuid("file_id"),
	failureReason: text("failure_reason"),
	requestedAt: timestamp("requested_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("material_exports_material_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.fileId],
			foreignColumns: [materialFiles.id],
			name: "material_exports_file_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_exports_material_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.requestedBy],
			foreignColumns: [users.id],
			name: "material_exports_requested_by_fkey"
		}),
	foreignKey({
			columns: [table.sourceFileId],
			foreignColumns: [materialFiles.id],
			name: "material_exports_source_file_id_fkey"
		}).onDelete("cascade"),
	check("material_exports_failure_reason_check", sql`((state = 'failed'::text) = (failure_reason IS NOT NULL)) AND ((failure_reason IS NULL) OR (failure_reason = ANY (ARRAY['source_unavailable'::text, 'build_failed'::text])))`),
	check("material_exports_ready_has_file", sql`(state = 'ready'::text) = (file_id IS NOT NULL)`),
	check("material_exports_state_check", sql`state = ANY (ARRAY['requested'::text, 'ready'::text, 'failed'::text])`),
]);

export const userPermissions = pgTable("user_permissions", {
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "user_permissions_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 9223372036854775807, cache: 1 }),
	userId: uuid("user_id").notNull(),
	permission: text().notNull(),
	grantedBy: uuid("granted_by").notNull(),
	grantedAt: timestamp("granted_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	reason: text().notNull(),
	revokedBy: uuid("revoked_by"),
	revokedAt: timestamp("revoked_at", { withTimezone: true, mode: 'string' }),
	revokeReason: text("revoke_reason"),
}, (table) => [
	uniqueIndex("user_permissions_active_key").using("btree", table.userId.asc().nullsLast().op("text_ops"), table.permission.asc().nullsLast().op("text_ops")).where(sql`(revoked_at IS NULL)`),
	index("user_permissions_user_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")).where(sql`(revoked_at IS NULL)`),
	foreignKey({
			columns: [table.grantedBy],
			foreignColumns: [users.id],
			name: "user_permissions_granted_by_fkey"
		}),
	foreignKey({
			columns: [table.revokedBy],
			foreignColumns: [users.id],
			name: "user_permissions_revoked_by_fkey"
		}),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "user_permissions_user_id_fkey"
		}).onDelete("cascade"),
	check("user_permissions_permission_check", sql`permission = ANY (ARRAY['sensitive_location:read'::text, 'protected_source:read'::text, 'reporter_identity:read'::text])`),
	check("user_permissions_reason_len", sql`(char_length(reason) >= 1) AND (char_length(reason) <= 500)`),
	check("user_permissions_revoke_consistent", sql`(revoked_by IS NULL) = (revoked_at IS NULL)`),
	check("user_permissions_revoked_after_granted", sql`(revoked_at IS NULL) OR (revoked_at >= granted_at)`),
	check("user_permissions_revoke_reason_len", sql`(revoke_reason IS NULL) OR ((char_length(revoke_reason) >= 1) AND (char_length(revoke_reason) <= 500))`),
	check("user_permissions_revoke_reason_when_revoked", sql`(revoke_reason IS NULL) OR (revoked_at IS NOT NULL)`),
]);

export const systemSettings = pgTable("system_settings", {
	key: text().primaryKey().notNull(),
	value: text().notNull(),
	updatedBy: uuid("updated_by"),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.updatedBy],
			foreignColumns: [users.id],
			name: "system_settings_updated_by_fkey"
		}),
	check("system_settings_key_check", sql`key = 'reporter_legal_name_access'::text`),
	check("system_settings_reporter_legal_name_access_check", sql`(key <> 'reporter_legal_name_access'::text) OR (value = ANY (ARRAY['separate'::text, 'protected_source'::text]))`),
]);

export const outboxEvents = pgTable("outbox_events", {
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "outbox_events_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 9223372036854775807, cache: 1 }),
	type: text().notNull(),
	aggregateType: text("aggregate_type").notNull(),
	aggregateId: uuid("aggregate_id").notNull(),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	idempotencyKey: text("idempotency_key").notNull(),
	actorId: uuid("actor_id"),
	payload: jsonb().default({}).notNull(),
	publishedAt: timestamp("published_at", { withTimezone: true, mode: 'string' }),
	attempts: integer().default(0).notNull(),
	nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	lastError: text("last_error"),
	deadAt: timestamp("dead_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
	index("outbox_events_aggregate_idx").using("btree", table.aggregateType.asc().nullsLast().op("int8_ops"), table.aggregateId.asc().nullsLast().op("uuid_ops"), table.id.asc().nullsLast().op("int8_ops")),
	index("outbox_events_claim_idx").using("btree", table.id.asc().nullsLast().op("int8_ops")).where(sql`((published_at IS NULL) AND (dead_at IS NULL))`),
	index("outbox_events_pending_idx").using("btree", table.nextAttemptAt.asc().nullsLast().op("timestamptz_ops"), table.id.asc().nullsLast().op("timestamptz_ops")).where(sql`(published_at IS NULL)`),
	index("outbox_events_type_idx").using("btree", table.type.asc().nullsLast().op("int8_ops"), table.id.asc().nullsLast().op("int8_ops")),
	foreignKey({
			columns: [table.actorId],
			foreignColumns: [users.id],
			name: "outbox_events_actor_id_fkey"
		}),
	unique("outbox_events_idempotency_key_key").on(table.idempotencyKey),
	check("outbox_events_aggregate_type_check", sql`aggregate_type = ANY (ARRAY['material'::text, 'upload'::text, 'notification'::text, 'form'::text, 'user'::text, 'listing'::text, 'license'::text, 'order'::text, 'payout'::text, 'organization'::text])`),
	check("outbox_events_attempts_nonneg", sql`attempts >= 0`),
	check("outbox_events_idempotency_key_len", sql`(char_length(idempotency_key) >= 8) AND (char_length(idempotency_key) <= 200)`),
	check("outbox_events_payload_is_object", sql`jsonb_typeof(payload) = 'object'::text`),
	check("outbox_events_payload_whitelisted", sql`CHECK (outbox_payload_is_whitelisted(type, payload`),
	check("outbox_events_type_check", sql`type = ANY (ARRAY['material.created'::text, 'material.urgent_received'::text, 'material.updated'::text, 'material.version_created'::text, 'material.technical_transition'::text, 'material.editorial_transition'::text, 'material.rights_transition'::text, 'material.acknowledged'::text, 'material.change_requested'::text, 'material.accepted_for_production'::text, 'material.reserved'::text, 'material.released'::text, 'material.contributors_set'::text, 'material.published'::text, 'material.rejected'::text, 'material.accepted'::text, 'material.resubmitted'::text, 'upload.started'::text, 'upload.progress'::text, 'upload.proxy_received'::text, 'upload.original_received'::text, 'upload.verified'::text, 'upload.deduplicated'::text, 'upload.failed'::text, 'form.published'::text, 'ai.draft_ready'::text, 'notification.escalated'::text, 'auth.recovery_requested'::text, 'auth.recovery_approved'::text, 'user.status_changed'::text, 'auth.recovery_completed'::text, 'export.requested'::text, 'setting.changed'::text, 'catalog.listing_changed'::text, 'license.delivery_requested'::text, 'order.status_changed'::text, 'license.issued'::text, 'license.revoked'::text, 'payout.status_changed'::text, 'render.requested'::text, 'render.started'::text, 'render.completed'::text, 'render.failed'::text, 'assignment.created'::text, 'assignment.state_changed'::text, 'tag.suggestions_changed'::text, 'tag.rewritten'::text, 'platform_settings.changed'::text, 'user.roles_changed'::text, 'buyer_organization.status_changed'::text, 'auth.passkey_added'::text, 'auth.passkey_revoked'::text, 'auth.recovery_codes_generated'::text, 'permission.granted'::text, 'production.requested'::text, 'production.started'::text, 'production.completed'::text, 'production.failed'::text, 'production.decided'::text])`),
]);

export const recoveryCodes = pgTable("recovery_codes", {
	userId: uuid("user_id").notNull(),
	codeHash: bytea("code_hash").notNull(),
	usedAt: timestamp("used_at", { withTimezone: true, mode: 'string' }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "recovery_codes_user_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.userId, table.codeHash], name: "recovery_codes_pkey"}),
	check("recovery_codes_hash_len", sql`octet_length(code_hash) = 32`),
]);

export const materialContributors = pgTable("material_contributors", {
	materialId: uuid("material_id").notNull(),
	userId: uuid("user_id").notNull(),
	role: text().notNull(),
	sharePercent: numeric("share_percent", { precision: 5, scale:  2 }).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_contributors_material_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "material_contributors_user_id_fkey"
		}),
	primaryKey({ columns: [table.materialId, table.userId], name: "material_contributors_pkey"}),
	check("material_contributors_role_check", sql`role = ANY (ARRAY['photographer'::text, 'reporter'::text, 'editor'::text, 'fixer'::text])`),
	check("material_contributors_share_range", sql`(share_percent >= (0)::numeric) AND (share_percent <= (100)::numeric)`),
]);

export const notificationRuleEscalations = pgTable("notification_rule_escalations", {
	ruleId: uuid("rule_id").notNull(),
	level: integer().notNull(),
	afterSeconds: integer("after_seconds").notNull(),
	recipientRoles: text("recipient_roles").array().notNull(),
	channels: text().array().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.ruleId],
			foreignColumns: [notificationRules.id],
			name: "notification_rule_escalations_rule_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.ruleId, table.level], name: "notification_rule_escalations_pkey"}),
	check("notification_rule_escalations_after_range", sql`(after_seconds >= 60) AND (after_seconds <= 86400)`),
	check("notification_rule_escalations_channels_check", sql`(cardinality(channels) >= 1) AND (channels <@ ARRAY['in_app'::text, 'websocket'::text, 'apns'::text, 'fcm'::text, 'web_push'::text, 'email'::text, 'telegram'::text, 'whatsapp'::text, 'sms'::text])`),
	check("notification_rule_escalations_level_range", sql`(level >= 1) AND (level <= 5)`),
	check("notification_rule_escalations_roles_check", sql`(cardinality(recipient_roles) >= 1) AND (recipient_roles <@ ARRAY['system_admin'::text, 'editor_in_chief'::text, 'supervisor'::text, 'producer'::text, 'finance'::text, 'reporter'::text, 'rights_officer'::text])`),
]);

export const userRoles = pgTable("user_roles", {
	userId: uuid("user_id").notNull(),
	role: text().notNull(),
	scopeKind: text("scope_kind").default('all').notNull(),
	scopeId: text("scope_id").default('').notNull(),
	grantedAt: timestamp("granted_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	grantedBy: uuid("granted_by"),
}, (table) => [
	index("user_roles_scope_idx").using("btree", table.role.asc().nullsLast().op("text_ops"), table.scopeKind.asc().nullsLast().op("text_ops"), table.scopeId.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.grantedBy],
			foreignColumns: [users.id],
			name: "user_roles_granted_by_fkey"
		}),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "user_roles_user_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.userId, table.role, table.scopeKind, table.scopeId], name: "user_roles_pkey"}),
	check("user_roles_buyer_scope_check", sql`(role = ANY (ARRAY['buyer_admin'::text, 'buyer_member'::text])) = (scope_kind = 'organization'::text)`),
	check("user_roles_role_check", sql`role = ANY (ARRAY['system_admin'::text, 'editor_in_chief'::text, 'supervisor'::text, 'producer'::text, 'finance'::text, 'reporter'::text, 'rights_officer'::text, 'buyer_admin'::text, 'buyer_member'::text])`),
	check("user_roles_scope_id_check", sql`(scope_kind = 'all'::text) = (scope_id = ''::text)`),
	check("user_roles_scope_kind_check", sql`scope_kind = ANY (ARRAY['all'::text, 'office'::text, 'governorate'::text, 'organization'::text])`),
]);

export const idempotencyKeys = pgTable("idempotency_keys", {
	userId: uuid("user_id").notNull(),
	key: text().notNull(),
	requestFingerprint: bytea("request_fingerprint").notNull(),
	state: text().default('in_progress').notNull(),
	responseStatus: smallint("response_status"),
	responseBody: jsonb("response_body"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).default(sql`(now() + '24:00:00'::interval)`).notNull(),
}, (table) => [
	index("idempotency_keys_expires_idx").using("btree", table.expiresAt.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "idempotency_keys_user_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.userId, table.key], name: "idempotency_keys_pkey"}),
	check("idempotency_keys_completed_has_response", sql`(state <> 'completed'::text) OR (response_status IS NOT NULL)`),
	check("idempotency_keys_key_len", sql`(char_length(key) >= 8) AND (char_length(key) <= 128)`),
	check("idempotency_keys_state_check", sql`state = ANY (ARRAY['in_progress'::text, 'committed'::text, 'completed'::text])`),
]);

export const notificationDeliveries = pgTable("notification_deliveries", {
	notificationId: uuid("notification_id").notNull(),
	channel: text().notNull(),
	status: text().default('pending').notNull(),
	attempts: integer().default(0).notNull(),
	lastError: text("last_error"),
	sentAt: timestamp("sent_at", { withTimezone: true, mode: 'string' }),
	deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: 'string' }),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("notification_deliveries_retry_idx").using("btree", table.updatedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(status = ANY (ARRAY['pending'::text, 'failed'::text]))`),
	foreignKey({
			columns: [table.notificationId],
			foreignColumns: [notifications.id],
			name: "notification_deliveries_notification_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.notificationId, table.channel], name: "notification_deliveries_pkey"}),
	check("notification_deliveries_attempts_nonneg", sql`attempts >= 0`),
	check("notification_deliveries_channel_check", sql`channel = ANY (ARRAY['in_app'::text, 'websocket'::text, 'apns'::text, 'fcm'::text, 'web_push'::text, 'email'::text, 'telegram'::text, 'whatsapp'::text, 'sms'::text])`),
	check("notification_deliveries_status_check", sql`status = ANY (ARRAY['pending'::text, 'sent'::text, 'delivered'::text, 'read'::text, 'failed'::text])`),
]);

export const licenseTemplates = pgTable("license_templates", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	type: text().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	createdBy: uuid("created_by").notNull(),
}, (table) => [
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "license_templates_created_by_fkey"
		}),
	check("license_templates_type_check", sql`type = ANY (ARRAY['editorial_single'::text, 'editorial_term'::text, 'exclusive_temporary'::text, 'commercial'::text])`),
]);

export const catalogListings = pgTable("catalog_listings", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	materialVersion: integer("material_version").notNull(),
	state: text().notNull(),
	suspendedReason: text("suspended_reason"),
	titleAr: text("title_ar").notNull(),
	titleEn: text("title_en").notNull(),
	descriptionAr: text("description_ar").notNull(),
	descriptionEn: text("description_en").notNull(),
	shotList: jsonb("shot_list").default([]).notNull(),
	commercialAllowed: boolean("commercial_allowed").default(false).notNull(),
	listedAt: timestamp("listed_at", { withTimezone: true, mode: 'string' }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedBy: uuid("updated_by").notNull(),
}, (table) => [
	index("catalog_listings_listed_idx").using("btree", table.listedAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")).where(sql`(state = 'listed'::text)`),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "catalog_listings_material_id_fkey"
		}),
	foreignKey({
			columns: [table.updatedBy],
			foreignColumns: [users.id],
			name: "catalog_listings_updated_by_fkey"
		}),
	unique("catalog_listings_material_id_key").on(table.materialId),
	check("catalog_listings_listed_at_check", sql`(state <> 'listed'::text) OR (listed_at IS NOT NULL)`),
	check("catalog_listings_shot_list_check", sql`(jsonb_typeof(shot_list) = 'array'::text) AND (jsonb_array_length(shot_list) <= 200)`),
	check("catalog_listings_state_check", sql`state = ANY (ARRAY['draft'::text, 'listed'::text, 'suspended'::text])`),
	check("catalog_listings_suspended_reason_check", sql`((state = 'suspended'::text) = (suspended_reason IS NOT NULL)) AND ((suspended_reason IS NULL) OR (suspended_reason = ANY (ARRAY['manual'::text, 'rights_changed'::text, 'sensitive_flagged'::text, 'editorial_changed'::text])))`),
	check("catalog_listings_text_len", sql`((char_length(title_ar) >= 1) AND (char_length(title_ar) <= 4000)) AND ((char_length(title_en) >= 1) AND (char_length(title_en) <= 4000)) AND ((char_length(description_ar) >= 1) AND (char_length(description_ar) <= 4000)) AND ((char_length(description_en) >= 1) AND (char_length(description_en) <= 4000))`),
	check("catalog_listings_version_positive", sql`material_version >= 1`),
]);

export const listingOffers = pgTable("listing_offers", {
	listingId: uuid("listing_id").notNull(),
	licenseTemplateId: uuid("license_template_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	priceOverrideMinor: bigint("price_override_minor", { mode: "number" }),
	priceOverrideCurrency: text("price_override_currency"),
}, (table) => [
	index("listing_offers_template_idx").using("btree", table.licenseTemplateId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.licenseTemplateId],
			foreignColumns: [licenseTemplates.id],
			name: "listing_offers_license_template_id_fkey"
		}),
	foreignKey({
			columns: [table.listingId],
			foreignColumns: [catalogListings.id],
			name: "listing_offers_listing_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.listingId, table.licenseTemplateId], name: "listing_offers_pkey"}),
	check("listing_offers_price_override_check", sql`((price_override_minor IS NULL) = (price_override_currency IS NULL)) AND ((price_override_minor IS NULL) OR ((price_override_minor >= 0) AND (price_override_minor <= '100000000000'::bigint))) AND ((price_override_currency IS NULL) OR (price_override_currency = ANY (ARRAY['USD'::text, 'ILS'::text])))`),
]);

export const licenseTemplateVersions = pgTable("license_template_versions", {
	templateId: uuid("template_id").notNull(),
	version: integer().notNull(),
	type: text().notNull(),
	nameAr: text("name_ar").notNull(),
	nameEn: text("name_en").notNull(),
	termsAr: text("terms_ar").notNull(),
	termsEn: text("terms_en").notNull(),
	usageMedia: text("usage_media").array().notNull(),
	territoryKind: text("territory_kind").notNull(),
	territoryCountries: text("territory_countries").array(),
	termDays: integer("term_days"),
	exclusivityHours: integer("exclusivity_hours"),
	deliverables: text().array().notNull(),
	attributionAr: text("attribution_ar").notNull(),
	attributionEn: text("attribution_en").notNull(),
	prohibitions: text().array().default([""]).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	basePriceMinor: bigint("base_price_minor", { mode: "number" }).notNull(),
	currency: text().notNull(),
	enabled: boolean().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	createdBy: uuid("created_by").notNull(),
}, (table) => [
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "license_template_versions_created_by_fkey"
		}),
	foreignKey({
			columns: [table.templateId],
			foreignColumns: [licenseTemplates.id],
			name: "license_template_versions_template_id_fkey"
		}),
	primaryKey({ columns: [table.templateId, table.version], name: "license_template_versions_pkey"}),
	check("license_template_versions_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("license_template_versions_deliverables_check", sql`(cardinality(deliverables) >= 1) AND (deliverables <@ ARRAY['original'::text, 'produced'::text, 'audio'::text, 'stills'::text])`),
	check("license_template_versions_exclusivity_check", sql`((type = 'exclusive_temporary'::text) = (exclusivity_hours IS NOT NULL)) AND ((exclusivity_hours IS NULL) OR ((exclusivity_hours >= 24) AND (exclusivity_hours <= 168)))`),
	check("license_template_versions_price_check", sql`(base_price_minor >= 0) AND (base_price_minor <= '100000000000'::bigint)`),
	check("license_template_versions_prohibitions_check", sql`prohibitions <@ ARRAY['resale'::text, 'advertising'::text, 'ai_training'::text, 're_editing'::text]`),
	check("license_template_versions_term_check", sql`((term_days IS NULL) OR ((term_days >= 1) AND (term_days <= 3650))) AND ((type <> ALL (ARRAY['editorial_term'::text, 'exclusive_temporary'::text])) OR (term_days IS NOT NULL))`),
	check("license_template_versions_territory_check", sql`((territory_kind = 'worldwide'::text) AND (territory_countries IS NULL)) OR ((territory_kind = 'countries'::text) AND ((cardinality(territory_countries) >= 1) AND (cardinality(territory_countries) <= 250)))`),
	check("license_template_versions_text_len", sql`((char_length(name_ar) >= 1) AND (char_length(name_ar) <= 4000)) AND ((char_length(name_en) >= 1) AND (char_length(name_en) <= 4000)) AND ((char_length(terms_ar) >= 1) AND (char_length(terms_ar) <= 4000)) AND ((char_length(terms_en) >= 1) AND (char_length(terms_en) <= 4000)) AND ((char_length(attribution_ar) >= 1) AND (char_length(attribution_ar) <= 4000)) AND ((char_length(attribution_en) >= 1) AND (char_length(attribution_en) <= 4000))`),
	check("license_template_versions_usage_media_check", sql`(cardinality(usage_media) >= 1) AND (usage_media <@ ARRAY['tv'::text, 'web'::text, 'social'::text, 'documentary'::text, 'advertising'::text])`),
	check("license_template_versions_version_positive", sql`version >= 1`),
]);

export const buyerOrganizations = pgTable("buyer_organizations", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	legalName: text("legal_name").notNull(),
	displayNameAr: text("display_name_ar").notNull(),
	displayNameEn: text("display_name_en").notNull(),
	country: text().notNull(),
	billingEmail: text("billing_email").notNull(),
	seats: integer().default(5).notNull(),
	status: text().default('pending_verification').notNull(),
	verifiedAt: timestamp("verified_at", { withTimezone: true, mode: 'string' }),
	verifiedBy: uuid("verified_by"),
	rejectionReason: text("rejection_reason"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("buyer_organizations_list_idx").using("btree", table.createdAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	check("buyer_organizations_country_check", sql`country ~ '^[A-Z]{2}$'::text`),
	check("buyer_organizations_seats_check", sql`(seats >= 1) AND (seats <= 1000)`),
	check("buyer_organizations_rejection_reason_check", sql`((status = 'rejected'::text) = (rejection_reason IS NOT NULL)) AND ((rejection_reason IS NULL) OR (rejection_reason = ANY (ARRAY['commercial_registry'::text, 'institutional_email'::text, 'license_agreement'::text, 'duplicate_organization'::text, 'other'::text])))`),
	check("buyer_organizations_status_check", sql`status = ANY (ARRAY['pending_verification'::text, 'active'::text, 'suspended'::text, 'rejected'::text])`),
	check("buyer_organizations_text_len", sql`((char_length(legal_name) >= 1) AND (char_length(legal_name) <= 200)) AND ((char_length(display_name_ar) >= 1) AND (char_length(display_name_ar) <= 4000)) AND ((char_length(display_name_en) >= 1) AND (char_length(display_name_en) <= 4000)) AND ((char_length(billing_email) >= 3) AND (char_length(billing_email) <= 254))`),
	check("buyer_organizations_verified_check", sql`((status = ANY (ARRAY['pending_verification'::text, 'rejected'::text])) OR (verified_at IS NOT NULL)) AND ((verified_at IS NULL) = (verified_by IS NULL))`),
]);

export const ledgerAccounts = pgTable("ledger_accounts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	kind: text().notNull(),
	ownerId: uuid("owner_id"),
	payableState: text("payable_state"),
	currency: text().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("ledger_accounts_key").using("btree", table.kind.asc().nullsLast().op("text_ops"), table.ownerId.asc().nullsLast().op("uuid_ops"), table.payableState.asc().nullsLast().op("uuid_ops"), table.currency.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.ownerId],
			foreignColumns: [users.id],
			name: "ledger_accounts_owner_id_fkey"
		}),
	check("ledger_accounts_contributor_check", sql`((kind = 'contributor_payable'::text) = (owner_id IS NOT NULL)) AND ((kind = 'contributor_payable'::text) = (payable_state IS NOT NULL))`),
	check("ledger_accounts_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("ledger_accounts_kind_check", sql`kind = ANY (ARRAY['provider_clearing'::text, 'provider_fees'::text, 'taxes'::text, 'platform_revenue'::text, 'contributor_payable'::text, 'refund_reserve'::text])`),
	check("ledger_accounts_payable_state_check", sql`(payable_state IS NULL) OR (payable_state = ANY (ARRAY['pending'::text, 'available'::text, 'in_payout'::text, 'paid'::text]))`),
]);

export const journalEntries = pgTable("journal_entries", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	kind: text().notNull(),
	referenceType: text("reference_type").notNull(),
	referenceId: uuid("reference_id").notNull(),
	details: jsonb().default({}).notNull(),
	idempotencyKey: text("idempotency_key").notNull(),
	reversesEntryId: uuid("reverses_entry_id"),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	actorId: uuid("actor_id"),
}, (table) => [
	uniqueIndex("journal_entries_correction_key").using("btree", table.reversesEntryId.asc().nullsLast().op("uuid_ops")).where(sql`(kind = 'correction'::text)`),
	index("journal_entries_reference_idx").using("btree", table.referenceType.asc().nullsLast().op("text_ops"), table.referenceId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.actorId],
			foreignColumns: [users.id],
			name: "journal_entries_actor_id_fkey"
		}),
	foreignKey({
			columns: [table.reversesEntryId],
			foreignColumns: [table.id],
			name: "journal_entries_reverses_entry_id_fkey"
		}),
	unique("journal_entries_idempotency_key_key").on(table.idempotencyKey),
	check("journal_entries_details_check", sql`(jsonb_typeof(details) = 'object'::text) AND ledger_details_is_plain(details)`),
	check("journal_entries_idempotency_key_check", sql`(char_length(idempotency_key) >= 1) AND (char_length(idempotency_key) <= 200)`),
	check("journal_entries_kind_check", sql`kind = ANY (ARRAY['sale'::text, 'refund'::text, 'release'::text, 'payout'::text, 'correction'::text])`),
	check("journal_entries_reference_type_check", sql`reference_type ~ '^[a-z_]{1,32}$'::text`),
	check("journal_entries_reverses_check", sql`(kind = ANY (ARRAY['refund'::text, 'correction'::text])) = (reverses_entry_id IS NOT NULL)`),
]);

export const postings = pgTable("postings", {
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "postings_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 9223372036854775807, cache: 1 }),
	entryId: uuid("entry_id").notNull(),
	accountId: uuid("account_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	currency: text().notNull(),
}, (table) => [
	index("postings_account_idx").using("btree", table.accountId.asc().nullsLast().op("uuid_ops")),
	index("postings_entry_idx").using("btree", table.entryId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.accountId],
			foreignColumns: [ledgerAccounts.id],
			name: "postings_account_id_fkey"
		}),
	foreignKey({
			columns: [table.entryId],
			foreignColumns: [journalEntries.id],
			name: "postings_entry_id_fkey"
		}),
	check("postings_amount_check", sql`amount_minor <> 0`),
	check("postings_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
]);

export const orders = pgTable("orders", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	organizationId: uuid("organization_id").notNull(),
	createdBy: uuid("created_by").notNull(),
	status: text().default('pending_payment').notNull(),
	cancelReason: text("cancel_reason"),
	currency: text().notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
	provider: text(),
	providerRef: text("provider_ref"),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).notNull(),
	paidAt: timestamp("paid_at", { withTimezone: true, mode: 'string' }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	orderNumber: text("order_number").default(sql`order_number_new(now())`).notNull(),
	purchaseOrderNumber: text("purchase_order_number"),
	invoiceNumber: text("invoice_number"),
}, (table) => [
	index("orders_organization_idx").using("btree", table.organizationId.asc().nullsLast().op("uuid_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("uuid_ops")),
	index("orders_pending_idx").using("btree", table.expiresAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(status = 'pending_payment'::text)`),
	uniqueIndex("orders_provider_ref_key").using("btree", table.provider.asc().nullsLast().op("text_ops"), table.providerRef.asc().nullsLast().op("text_ops")).where(sql`(provider_ref IS NOT NULL)`),
	uniqueIndex("orders_invoice_number_key").using("btree", table.invoiceNumber.asc().nullsLast().op("text_ops")).where(sql`(invoice_number IS NOT NULL)`),
	uniqueIndex("orders_order_number_key").using("btree", table.orderNumber.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.organizationId],
			foreignColumns: [buyerOrganizations.id],
			name: "orders_organization_id_fkey"
		}),
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "orders_created_by_fkey"
		}),
	check("orders_status_check", sql`status = ANY (ARRAY['pending_payment'::text, 'paid'::text, 'cancelled'::text, 'expired'::text, 'refunded'::text])`),
	check("orders_cancel_reason_check", sql`((status = 'cancelled'::text) = (cancel_reason IS NOT NULL)) AND ((cancel_reason IS NULL) OR (cancel_reason = ANY (ARRAY['buyer'::text, 'exclusivity_lost'::text, 'rights_changed'::text])))`),
	check("orders_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("orders_total_check", sql`(total_minor >= 0) AND (total_minor <= '2000000000000'::bigint)`),
	check("orders_paid_check", sql`(status = ANY (ARRAY['paid'::text, 'refunded'::text])) = (paid_at IS NOT NULL)`),
	check("orders_expiry_check", sql`(expires_at > created_at) AND (expires_at <= (created_at + '24:00:00'::interval))`),
	check("orders_provider_check", sql`((provider IS NULL) = (provider_ref IS NULL)) AND ((provider IS NULL) OR (provider = ANY (ARRAY['sandbox'::text, 'stripe'::text]))) AND ((provider_ref IS NULL) OR ((char_length(provider_ref) >= 1) AND (char_length(provider_ref) <= 128)))`),
	check("orders_order_number_check", sql`order_number ~ '^ORD-[0-9]{4}-[0-9A-HJKMNP-TV-Z]{8}$'::text`),
	check("orders_purchase_order_number_check", sql`(purchase_order_number IS NULL) OR (purchase_order_number ~ '^[A-Za-z0-9](?:[A-Za-z0-9 ._/#-]{0,62}[A-Za-z0-9])?$'::text)`),
	check("orders_invoice_number_check", sql`((paid_at IS NULL) = (invoice_number IS NULL)) AND ((invoice_number IS NULL) OR (invoice_number ~ '^INV-[0-9]{4}-[0-9]{6,}$'::text))`),
]);

export const invoiceCounters = pgTable("invoice_counters", {
	invoiceYear: integer("invoice_year").primaryKey().notNull(),
	lastValue: integer("last_value").notNull(),
}, (table) => [
	check("invoice_counters_value_check", sql`last_value >= 1`),
	check("invoice_counters_year_check", sql`(invoice_year >= 2000) AND (invoice_year <= 9999)`),
]);

export const orderItems = pgTable("order_items", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	orderId: uuid("order_id").notNull(),
	listingId: uuid("listing_id").notNull(),
	materialId: uuid("material_id").notNull(),
	materialVersion: integer("material_version").notNull(),
	licenseTemplateId: uuid("license_template_id").notNull(),
	licenseVersion: integer("license_version").notNull(),
	licenseType: text("license_type").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	priceMinor: bigint("price_minor", { mode: "number" }).notNull(),
	currency: text().notNull(),
	titleAr: text("title_ar").notNull(),
	titleEn: text("title_en").notNull(),
}, (table) => [
	index("order_items_material_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")),
	index("order_items_order_idx").using("btree", table.orderId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.licenseTemplateId, table.licenseVersion],
			foreignColumns: [licenseTemplateVersions.templateId, licenseTemplateVersions.version],
			name: "order_items_license_template_id_license_version_fkey"
		}),
	foreignKey({
			columns: [table.listingId],
			foreignColumns: [catalogListings.id],
			name: "order_items_listing_id_fkey"
		}),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "order_items_material_id_fkey"
		}),
	foreignKey({
			columns: [table.orderId],
			foreignColumns: [orders.id],
			name: "order_items_order_id_fkey"
		}),
	unique("order_items_listing_key").on(table.orderId, table.listingId),
	check("order_items_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("order_items_license_type_check", sql`license_type = ANY (ARRAY['editorial_single'::text, 'editorial_term'::text, 'exclusive_temporary'::text, 'commercial'::text])`),
	check("order_items_price_check", sql`(price_minor >= 0) AND (price_minor <= '100000000000'::bigint)`),
	check("order_items_text_len", sql`((char_length(title_ar) >= 1) AND (char_length(title_ar) <= 4000)) AND ((char_length(title_en) >= 1) AND (char_length(title_en) <= 4000))`),
	check("order_items_version_positive", sql`material_version >= 1`),
]);

export const licenses = pgTable("licenses", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	licenseNumber: text("license_number").notNull(),
	orderItemId: uuid("order_item_id").notNull(),
	organizationId: uuid("organization_id").notNull(),
	materialId: uuid("material_id").notNull(),
	licenseType: text("license_type").notNull(),
	status: text().default('active').notNull(),
	revokedReason: text("revoked_reason"),
	validFrom: timestamp("valid_from", { withTimezone: true, mode: 'string' }).notNull(),
	validUntil: timestamp("valid_until", { withTimezone: true, mode: 'string' }),
	exclusiveUntil: timestamp("exclusive_until", { withTimezone: true, mode: 'string' }),
	issuedAt: timestamp("issued_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("licenses_material_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")),
	index("licenses_organization_idx").using("btree", table.organizationId.asc().nullsLast().op("timestamptz_ops"), table.issuedAt.desc().nullsFirst().op("uuid_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "licenses_material_id_fkey"
		}),
	foreignKey({
			columns: [table.orderItemId],
			foreignColumns: [orderItems.id],
			name: "licenses_order_item_id_fkey"
		}),
	foreignKey({
			columns: [table.organizationId],
			foreignColumns: [buyerOrganizations.id],
			name: "licenses_organization_id_fkey"
		}),
	unique("licenses_number_key").on(table.licenseNumber),
	unique("licenses_order_item_id_key").on(table.orderItemId),
	check("licenses_exclusive_check", sql`((license_type = 'exclusive_temporary'::text) = (exclusive_until IS NOT NULL)) AND ((exclusive_until IS NULL) OR (exclusive_until > valid_from))`),
	check("licenses_license_type_check", sql`license_type = ANY (ARRAY['editorial_single'::text, 'editorial_term'::text, 'exclusive_temporary'::text, 'commercial'::text])`),
	check("licenses_number_check", sql`license_number ~ '^PH-[0-9]{4}-[0-9A-HJKMNP-TV-Z]{10}$'::text`),
	check("licenses_revoked_check", sql`((status = 'revoked'::text) = (revoked_reason IS NOT NULL)) AND ((revoked_reason IS NULL) OR (revoked_reason = ANY (ARRAY['refunded'::text, 'rights_withdrawn'::text, 'manual'::text])))`),
	check("licenses_status_check", sql`status = ANY (ARRAY['active'::text, 'expired'::text, 'revoked'::text])`),
	check("licenses_validity_check", sql`(valid_until IS NULL) OR (valid_until > valid_from)`),
]);

export const exclusiveHolds = pgTable("exclusive_holds", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	orderItemId: uuid("order_item_id").notNull(),
	state: text().default('held').notNull(),
	heldUntil: timestamp("held_until", { withTimezone: true, mode: 'string' }).notNull(),
	activeUntil: timestamp("active_until", { withTimezone: true, mode: 'string' }),
	releasedAt: timestamp("released_at", { withTimezone: true, mode: 'string' }),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("exclusive_holds_material_key").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")).where(sql`(state = ANY (ARRAY['held'::text, 'active'::text]))`),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "exclusive_holds_material_id_fkey"
		}),
	foreignKey({
			columns: [table.orderItemId],
			foreignColumns: [orderItems.id],
			name: "exclusive_holds_order_item_id_fkey"
		}),
	unique("exclusive_holds_order_item_id_key").on(table.orderItemId),
	check("exclusive_holds_active_check", sql`(state <> 'active'::text) OR (active_until IS NOT NULL)`),
	check("exclusive_holds_released_check", sql`(state = 'released'::text) = (released_at IS NOT NULL)`),
	check("exclusive_holds_state_check", sql`state = ANY (ARRAY['held'::text, 'active'::text, 'released'::text])`),
	check("exclusive_holds_window_check", sql`(held_until > created_at) AND (held_until <= (created_at + '00:15:00'::interval))`),
]);

export const licenseDownloadGrants = pgTable("license_download_grants", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	licenseId: uuid("license_id").notNull(),
	issuedTo: uuid("issued_to").notNull(),
	issuedAt: timestamp("issued_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
	index("license_download_grants_license_idx").using("btree", table.licenseId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.issuedTo],
			foreignColumns: [users.id],
			name: "license_download_grants_issued_to_fkey"
		}),
	foreignKey({
			columns: [table.licenseId],
			foreignColumns: [licenses.id],
			name: "license_download_grants_license_id_fkey"
		}),
	check("license_download_grants_window_check", sql`(expires_at > issued_at) AND (expires_at <= (issued_at + '24:00:00'::interval))`),
]);

export const paymentEvents = pgTable("payment_events", {
	provider: text().notNull(),
	eventId: text("event_id").notNull(),
	type: text().notNull(),
	providerRef: text("provider_ref").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	currency: text().notNull(),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }).notNull(),
	receivedAt: timestamp("received_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	orderId: uuid("order_id"),
	outcome: text().notNull(),
}, (table) => [
	index("payment_events_order_idx").using("btree", table.orderId.asc().nullsLast().op("uuid_ops")).where(sql`(order_id IS NOT NULL)`),
	index("payment_events_review_idx").using("btree", table.receivedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(outcome = 'review'::text)`),
	foreignKey({
			columns: [table.orderId],
			foreignColumns: [orders.id],
			name: "payment_events_order_id_fkey"
		}),
	primaryKey({ columns: [table.provider, table.eventId], name: "payment_events_pkey"}),
	check("payment_events_outcome_check", sql`outcome = ANY (ARRAY['applied'::text, 'ignored'::text, 'review'::text])`),
	check("payment_events_event_id_check", sql`event_id ~ '^[A-Za-z0-9_.:-]{1,128}$'::text`),
	check("payment_events_type_check", sql`type = ANY (ARRAY['payment.succeeded'::text, 'payment.failed'::text, 'refund.succeeded'::text, 'dispute.opened'::text])`),
	check("payment_events_provider_ref_check", sql`(char_length(provider_ref) >= 1) AND (char_length(provider_ref) <= 128)`),
	check("payment_events_amount_check", sql`(amount_minor >= 0) AND (amount_minor <= '2000000000000'::bigint)`),
	check("payment_events_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("payment_events_provider_check", sql`provider = ANY (ARRAY['sandbox'::text, 'stripe'::text])`),
]);

export const buyerInviteConflicts = pgTable("buyer_invite_conflicts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	organizationId: uuid("organization_id").notNull(),
	email: text().notNull(),
	existingUserId: uuid("existing_user_id").notNull(),
	role: text().notNull(),
	state: text().default('pending').notNull(),
	invitedBy: uuid("invited_by").notNull(),
	inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true, mode: 'string' }).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: 'string' }),
	resolvedBy: uuid("resolved_by"),
}, (table) => [
	uniqueIndex("buyer_invite_conflicts_open_email").using("btree", sql`organization_id`, sql`lower(email)`).where(sql`(state <> 'dismissed'::text)`),
	index("buyer_invite_conflicts_pending").using("btree", table.createdAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(state = 'pending'::text)`),
	foreignKey({
			columns: [table.existingUserId],
			foreignColumns: [users.id],
			name: "buyer_invite_conflicts_existing_user_id_fkey"
		}),
	foreignKey({
			columns: [table.invitedBy],
			foreignColumns: [users.id],
			name: "buyer_invite_conflicts_invited_by_fkey"
		}),
	foreignKey({
			columns: [table.organizationId],
			foreignColumns: [buyerOrganizations.id],
			name: "buyer_invite_conflicts_organization_id_fkey"
		}),
	foreignKey({
			columns: [table.resolvedBy],
			foreignColumns: [users.id],
			name: "buyer_invite_conflicts_resolved_by_fkey"
		}),
	check("buyer_invite_conflicts_email_check", sql`(char_length(email) >= 3) AND (char_length(email) <= 254)`),
	check("buyer_invite_conflicts_expiry_check", sql`invite_expires_at > created_at`),
	check("buyer_invite_conflicts_resolved_check", sql`((state = 'dismissed'::text) = (resolved_at IS NOT NULL)) AND ((resolved_at IS NULL) = (resolved_by IS NULL))`),
	check("buyer_invite_conflicts_role_check", sql`role = ANY (ARRAY['buyer_admin'::text, 'buyer_member'::text])`),
	check("buyer_invite_conflicts_state_check", sql`state = ANY (ARRAY['pending'::text, 'suspended'::text, 'dismissed'::text])`),
]);

export const refunds = pgTable("refunds", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	orderId: uuid("order_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	currency: text().notNull(),
	reasonCode: text("reason_code").notNull(),
	status: text().default('pending').notNull(),
	providerRefundRef: text("provider_refund_ref"),
	entryId: uuid("entry_id"),
	createdBy: uuid("created_by").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
	index("refunds_order_idx").using("btree", table.orderId.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("refunds_provider_ref_key").using("btree", table.providerRefundRef.asc().nullsLast().op("text_ops")).where(sql`(provider_refund_ref IS NOT NULL)`),
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "refunds_created_by_fkey"
		}),
	foreignKey({
			columns: [table.entryId],
			foreignColumns: [journalEntries.id],
			name: "refunds_entry_id_fkey"
		}),
	foreignKey({
			columns: [table.orderId],
			foreignColumns: [orders.id],
			name: "refunds_order_id_fkey"
		}),
	check("refunds_amount_check", sql`(amount_minor >= 1) AND (amount_minor <= '2000000000000'::bigint)`),
	check("refunds_completed_check", sql`(status = 'pending'::text) = (completed_at IS NULL)`),
	check("refunds_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("refunds_entry_check", sql`(status = 'succeeded'::text) = (entry_id IS NOT NULL)`),
	check("refunds_provider_ref_check", sql`(provider_refund_ref IS NULL) OR ((char_length(provider_refund_ref) >= 1) AND (char_length(provider_refund_ref) <= 128))`),
	check("refunds_reason_check", sql`reason_code = ANY (ARRAY['buyer_request'::text, 'duplicate'::text, 'rights_withdrawn'::text, 'dispute'::text, 'exclusivity_lost'::text, 'other'::text])`),
	check("refunds_status_check", sql`status = ANY (ARRAY['pending'::text, 'succeeded'::text, 'failed'::text])`),
]);

export const commissionRules = pgTable("commission_rules", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	scope: text().notNull(),
	scopeId: text("scope_id"),
	licenseType: text("license_type"),
	platformBasisPoints: integer("platform_basis_points").notNull(),
	effectiveFrom: timestamp("effective_from", { withTimezone: true, mode: 'string' }).notNull(),
	createdBy: uuid("created_by").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("commission_rules_key").using("btree", table.scope.asc().nullsLast().op("text_ops"), table.scopeId.asc().nullsLast().op("timestamptz_ops"), table.licenseType.asc().nullsLast().op("timestamptz_ops"), table.effectiveFrom.asc().nullsLast().op("text_ops")),
	index("commission_rules_lookup_idx").using("btree", table.scope.asc().nullsLast().op("text_ops"), table.scopeId.asc().nullsLast().op("timestamptz_ops"), table.effectiveFrom.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "commission_rules_created_by_fkey"
		}),
	check("commission_rules_license_type_check", sql`(license_type IS NULL) OR (license_type = ANY (ARRAY['editorial_single'::text, 'editorial_term'::text, 'exclusive_temporary'::text, 'commercial'::text]))`),
	check("commission_rules_points_check", sql`(platform_basis_points >= 0) AND (platform_basis_points <= 10000)`),
	check("commission_rules_scope_check", sql`scope = ANY (ARRAY['material'::text, 'reporter'::text, 'material_type'::text, 'default'::text])`),
	check("commission_rules_scope_id_check", sql`((scope = 'default'::text) AND (scope_id IS NULL)) OR ((scope = ANY (ARRAY['material'::text, 'reporter'::text])) AND (scope_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)) OR ((scope = 'material_type'::text) AND (scope_id = ANY (allowed_material_types())))`),
]);

export const refundItems = pgTable("refund_items", {
	refundId: uuid("refund_id").notNull(),
	orderItemId: uuid("order_item_id").notNull(),
}, (table) => [
	index("refund_items_item_idx").using("btree", table.orderItemId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.orderItemId],
			foreignColumns: [orderItems.id],
			name: "refund_items_order_item_id_fkey"
		}),
	foreignKey({
			columns: [table.refundId],
			foreignColumns: [refunds.id],
			name: "refund_items_refund_id_fkey"
		}),
	primaryKey({ columns: [table.refundId, table.orderItemId], name: "refund_items_pkey"}),
]);

export const payoutPolicies = pgTable("payout_policies", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	currency: text().notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	minimumMinor: bigint("minimum_minor", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	dualApprovalAboveMinor: bigint("dual_approval_above_minor", { mode: "number" }).notNull(),
	reserveBps: integer("reserve_bps").notNull(),
	effectiveFrom: timestamp("effective_from", { withTimezone: true, mode: 'string' }).notNull(),
	createdBy: uuid("created_by").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "payout_policies_created_by_fkey"
		}),
	unique("payout_policies_key").on(table.currency, table.effectiveFrom),
	check("payout_policies_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("payout_policies_dual_check", sql`(dual_approval_above_minor >= 0) AND (dual_approval_above_minor <= '100000000000'::bigint)`),
	check("payout_policies_minimum_check", sql`(minimum_minor >= 1) AND (minimum_minor <= '100000000000'::bigint)`),
	check("payout_policies_reserve_check", sql`(reserve_bps >= 0) AND (reserve_bps <= 5000)`),
]);

export const payoutRequests = pgTable("payout_requests", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	currency: text().notNull(),
	channel: text().notNull(),
	approvalsRequired: smallint("approvals_required").notNull(),
	state: text().default('requested').notNull(),
	reasonCode: text("reason_code"),
	holdEntryId: uuid("hold_entry_id").notNull(),
	settleEntryId: uuid("settle_entry_id"),
	releaseEntryId: uuid("release_entry_id"),
	channelRef: text("channel_ref"),
	requestedAt: timestamp("requested_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	decidedAt: timestamp("decided_at", { withTimezone: true, mode: 'string' }),
	completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("payout_requests_open_idx").using("btree", table.requestedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(state = ANY (ARRAY['requested'::text, 'approved'::text, 'processing'::text]))`),
	index("payout_requests_user_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops"), table.requestedAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.holdEntryId],
			foreignColumns: [journalEntries.id],
			name: "payout_requests_hold_entry_id_fkey"
		}),
	foreignKey({
			columns: [table.releaseEntryId],
			foreignColumns: [journalEntries.id],
			name: "payout_requests_release_entry_id_fkey"
		}),
	foreignKey({
			columns: [table.settleEntryId],
			foreignColumns: [journalEntries.id],
			name: "payout_requests_settle_entry_id_fkey"
		}),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "payout_requests_user_id_fkey"
		}),
	unique("payout_requests_hold_entry_id_key").on(table.holdEntryId),
	unique("payout_requests_settle_entry_id_key").on(table.settleEntryId),
	unique("payout_requests_release_entry_id_key").on(table.releaseEntryId),
	check("payout_requests_amount_check", sql`(amount_minor >= 1) AND (amount_minor <= '100000000000'::bigint)`),
	check("payout_requests_approvals_check", sql`approvals_required = ANY (ARRAY[1, 2])`),
	check("payout_requests_channel_check", sql`channel = 'sandbox'::text`),
	check("payout_requests_channel_ref_check", sql`(channel_ref IS NULL) OR ((char_length(channel_ref) >= 1) AND (char_length(channel_ref) <= 128))`),
	check("payout_requests_completed_check", sql`(state = ANY (ARRAY['paid'::text, 'failed'::text, 'rejected'::text, 'cancelled'::text])) = (completed_at IS NOT NULL)`),
	check("payout_requests_currency_check", sql`currency = ANY (ARRAY['USD'::text, 'ILS'::text])`),
	check("payout_requests_decided_check", sql`(state = ANY (ARRAY['requested'::text, 'cancelled'::text])) = (decided_at IS NULL)`),
	check("payout_requests_entries_distinct", sql`(settle_entry_id IS DISTINCT FROM hold_entry_id) AND (release_entry_id IS DISTINCT FROM hold_entry_id) AND ((settle_entry_id IS NULL) OR (release_entry_id IS NULL))`),
	check("payout_requests_reason_check", sql`((state = ANY (ARRAY['failed'::text, 'rejected'::text])) = (reason_code IS NOT NULL)) AND ((reason_code IS NULL) OR (reason_code = ANY (ARRAY['documents_missing'::text, 'suspected_fraud'::text, 'policy'::text, 'channel_failed'::text, 'other'::text])))`),
	check("payout_requests_release_check", sql`(state = ANY (ARRAY['failed'::text, 'rejected'::text, 'cancelled'::text])) = (release_entry_id IS NOT NULL)`),
	check("payout_requests_settle_check", sql`(state = 'paid'::text) = (settle_entry_id IS NOT NULL)`),
	check("payout_requests_state_check", sql`state = ANY (ARRAY['requested'::text, 'approved'::text, 'processing'::text, 'paid'::text, 'failed'::text, 'rejected'::text, 'cancelled'::text])`),
]);

export const payoutApprovals = pgTable("payout_approvals", {
	payoutRequestId: uuid("payout_request_id").notNull(),
	approverId: uuid("approver_id").notNull(),
	approvedAt: timestamp("approved_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.approverId],
			foreignColumns: [users.id],
			name: "payout_approvals_approver_id_fkey"
		}),
	foreignKey({
			columns: [table.payoutRequestId],
			foreignColumns: [payoutRequests.id],
			name: "payout_approvals_payout_request_id_fkey"
		}),
	primaryKey({ columns: [table.payoutRequestId, table.approverId], name: "payout_approvals_pkey"}),
]);

export const tagSuggestions = pgTable("tag_suggestions", {
	id: boolean().default(true).primaryKey().notNull(),
	tags: text().array().default([""]).notNull(),
	version: integer().default(1).notNull(),
	updatedBy: uuid("updated_by"),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.updatedBy],
			foreignColumns: [users.id],
			name: "tag_suggestions_updated_by_fkey"
		}),
	check("tag_suggestions_singleton", sql`CHECK (id)`),
	check("tag_suggestions_tags_valid", sql`CHECK (tag_list_valid(tags, 50`),
	check("tag_suggestions_version_positive", sql`version >= 1`),
]);

export const tagRewrites = pgTable("tag_rewrites", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	source: text().notNull(),
	target: text().notNull(),
	mode: text().notNull(),
	materialsUpdated: integer("materials_updated").notNull(),
	createdBy: uuid("created_by").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("tag_rewrites_created_idx").using("btree", table.createdAt.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.createdBy],
			foreignColumns: [users.id],
			name: "tag_rewrites_created_by_fkey"
		}),
	check("tag_rewrites_distinct", sql`source <> target`),
	check("tag_rewrites_materials_updated_check", sql`materials_updated >= 0`),
	check("tag_rewrites_mode_check", sql`mode = ANY (ARRAY['merge'::text, 'rename'::text])`),
	check("tag_rewrites_source_valid", sql`CHECK (render_text_valid(source, 40`),
	check("tag_rewrites_target_valid", sql`CHECK (render_text_valid(target, 40`),
]);

export const tagRewriteMaterials = pgTable("tag_rewrite_materials", {
	tagRewriteId: uuid("tag_rewrite_id").notNull(),
	materialId: uuid("material_id").notNull(),
}, (table) => [
	index("tag_rewrite_materials_material_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "tag_rewrite_materials_material_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tagRewriteId],
			foreignColumns: [tagRewrites.id],
			name: "tag_rewrite_materials_tag_rewrite_id_fkey"
		}),
	primaryKey({ columns: [table.tagRewriteId, table.materialId], name: "tag_rewrite_materials_pkey"}),
]);

export const passkeys = pgTable("passkeys", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	credentialId: bytea("credential_id").notNull(),
	publicKey: bytea("public_key").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	signCount: bigint("sign_count", { mode: "number" }).default(0).notNull(),
	transports: text().array().default([""]).notNull(),
	multiDevice: boolean("multi_device").notNull(),
	backedUp: boolean("backed_up").notNull(),
	name: text(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: 'string' }),
	revokedAt: timestamp("revoked_at", { withTimezone: true, mode: 'string' }),
	revokedReason: text("revoked_reason"),
}, (table) => [
	uniqueIndex("passkeys_credential_id_key").using("btree", table.credentialId.asc().nullsLast().op("bytea_ops")),
	index("passkeys_user_active_idx").using("btree", table.userId.asc().nullsLast().op("timestamptz_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")).where(sql`(revoked_at IS NULL)`),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "passkeys_user_id_fkey"
		}).onDelete("cascade"),
	check("passkeys_backed_up_multi_device", sql`(NOT backed_up) OR multi_device`),
	check("passkeys_credential_id_len", sql`(octet_length(credential_id) >= 1) AND (octet_length(credential_id) <= 1023)`),
	check("passkeys_name_valid", sql`(name IS NULL) OR render_text_valid(name, 40)`),
	check("passkeys_public_key_len", sql`(octet_length(public_key) >= 1) AND (octet_length(public_key) <= 8192)`),
	check("passkeys_revoked_consistent", sql`(revoked_at IS NULL) = (revoked_reason IS NULL)`),
	check("passkeys_revoked_reason_check", sql`(revoked_reason IS NULL) OR (revoked_reason = ANY (ARRAY['owner'::text, 'credential_reset'::text]))`),
	check("passkeys_sign_count_range", sql`(sign_count >= 0) AND (sign_count <= '4294967295'::bigint)`),
	check("passkeys_transports_valid", sql`cardinality(transports) <= 8`),
]);

export const webauthnChallenges = pgTable("webauthn_challenges", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	purpose: text().notNull(),
	userId: uuid("user_id"),
	challengeHash: bytea("challenge_hash").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
	index("webauthn_challenges_expires_idx").using("btree", table.expiresAt.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "webauthn_challenges_user_id_fkey"
		}).onDelete("cascade"),
	check("webauthn_challenges_hash_len", sql`octet_length(challenge_hash) = 32`),
	check("webauthn_challenges_lifetime", sql`(expires_at > created_at) AND (expires_at <= (created_at + '00:10:00'::interval))`),
	check("webauthn_challenges_purpose_check", sql`purpose = ANY (ARRAY['registration'::text, 'authentication'::text])`),
	check("webauthn_challenges_user_check", sql`(purpose = 'registration'::text) = (user_id IS NOT NULL)`),
]);

export const platformSettings = pgTable("platform_settings", {
	id: boolean().default(true).primaryKey().notNull(),
	platformName: text("platform_name").notNull(),
	appName: text("app_name").notNull(),
	watermarkText: text("watermark_text").notNull(),
	version: integer().default(1).notNull(),
	updatedBy: uuid("updated_by"),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.updatedBy],
			foreignColumns: [users.id],
			name: "platform_settings_updated_by_fkey"
		}),
	check("platform_settings_app_name_valid", sql`CHECK (render_text_valid(app_name, 40`),
	check("platform_settings_platform_name_valid", sql`CHECK (render_text_valid(platform_name, 60`),
	check("platform_settings_singleton", sql`CHECK (id)`),
	check("platform_settings_version_positive", sql`version >= 1`),
	check("platform_settings_watermark_text_valid", sql`CHECK (render_text_valid(watermark_text, 60`),
]);

export const materialUnderstandings = pgTable("material_understandings", {
	fileId: uuid("file_id").primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	transcriptState: text("transcript_state").notNull(),
	shotsState: text("shots_state").notNull(),
	completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("material_understandings_material_idx").using("btree", table.materialId.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.fileId, table.materialId],
			foreignColumns: [materialFiles.id, materialFiles.materialId],
			name: "material_understandings_file_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "material_understandings_material_id_fkey"
		}).onDelete("cascade"),
	check("material_understandings_shots_state_check", sql`shots_state = ANY (ARRAY['ready'::text, 'failed'::text])`),
	check("material_understandings_transcript_state_check", sql`transcript_state = ANY (ARRAY['ready'::text, 'no_audio'::text, 'failed'::text, 'disabled'::text])`),
]);

export const productionDrafts = pgTable("production_drafts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	materialId: uuid("material_id").notNull(),
	materialVersion: integer("material_version").notNull(),
	sourceFileId: uuid("source_file_id").notNull(),
	template: text().notNull(),
	aspect: text().notNull(),
	targetDurationMs: integer("target_duration_ms").notNull(),
	trigger: text().notNull(),
	regenerateOf: uuid("regenerate_of"),
	requestedBy: uuid("requested_by"),
	warningCard: boolean("warning_card").default(false).notNull(),
	titleText: text("title_text").notNull(),
	locationText: text("location_text"),
	edl: jsonb().notNull(),
	rulesVersion: text("rules_version").notNull(),
	loudnessTargetLufs: numeric("loudness_target_lufs", { precision: 4, scale:  1 }).default('-14').notNull(),
	state: text().default('requested').notNull(),
	failureReason: text("failure_reason"),
	fileId: uuid("file_id"),
	coverFileId: uuid("cover_file_id"),
	producedFileId: uuid("produced_file_id"),
	outputDurationMs: integer("output_duration_ms"),
	loudnessILufs: numeric("loudness_i_lufs", { precision: 5, scale:  2 }),
	loudnessTpDbtp: numeric("loudness_tp_dbtp", { precision: 5, scale:  2 }),
	loudnessNormalized: boolean("loudness_normalized"),
	review: text().default('pending').notNull(),
	decidedBy: uuid("decided_by"),
	decidedAt: timestamp("decided_at", { withTimezone: true, mode: 'string' }),
	rejectReason: text("reject_reason"),
	rejectNote: text("reject_note"),
	requestedAt: timestamp("requested_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	startedAt: timestamp("started_at", { withTimezone: true, mode: 'string' }),
	completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("production_drafts_auto_key").using("btree", table.sourceFileId.asc().nullsLast().op("text_ops"), table.template.asc().nullsLast().op("text_ops")).where(sql`(trigger = 'auto'::text)`),
	index("production_drafts_material_idx").using("btree", table.materialId.asc().nullsLast().op("timestamptz_ops"), table.requestedAt.desc().nullsFirst().op("timestamptz_ops")),
	index("production_drafts_unfinished_idx").using("btree", table.requestedAt.asc().nullsLast().op("timestamptz_ops")).where(sql`(state = ANY (ARRAY['requested'::text, 'rendering'::text]))`),
	foreignKey({
			columns: [table.coverFileId],
			foreignColumns: [materialFiles.id],
			name: "production_drafts_cover_file_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.decidedBy],
			foreignColumns: [users.id],
			name: "production_drafts_decided_by_fkey"
		}),
	foreignKey({
			columns: [table.fileId],
			foreignColumns: [materialFiles.id],
			name: "production_drafts_file_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.materialId],
			foreignColumns: [materials.id],
			name: "production_drafts_material_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.producedFileId],
			foreignColumns: [materialFiles.id],
			name: "production_drafts_produced_file_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.regenerateOf],
			foreignColumns: [table.id],
			name: "production_drafts_regenerate_of_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.requestedBy],
			foreignColumns: [users.id],
			name: "production_drafts_requested_by_fkey"
		}),
	foreignKey({
			columns: [table.materialId, table.sourceFileId],
			foreignColumns: [materialFiles.id, materialFiles.materialId],
			name: "production_drafts_source_fkey"
		}).onDelete("cascade"),
	unique("production_drafts_file_id_key").on(table.fileId),
	unique("production_drafts_cover_file_id_key").on(table.coverFileId),
	unique("production_drafts_produced_file_id_key").on(table.producedFileId),
	check("production_drafts_approved_has_produced", sql`(review = 'approved'::text) = (produced_file_id IS NOT NULL)`),
	check("production_drafts_completed_at_check", sql`(state = ANY (ARRAY['requested'::text, 'rendering'::text])) = (completed_at IS NULL)`),
	check("production_drafts_edl_check", sql`(jsonb_typeof(edl) = 'object'::text) AND (octet_length((edl)::text) <= 262144) AND ((edl ->> 'template'::text) = template) AND ((edl ->> 'aspect'::text) = aspect) AND ((edl ->> 'rules_version'::text) = rules_version) AND (((edl -> 'overlays'::text) -> 'warning_card'::text) = to_jsonb(warning_card))`),
	check("production_drafts_failure_reason_check", sql`((state = 'failed'::text) = (failure_reason IS NOT NULL)) AND ((failure_reason IS NULL) OR (failure_reason = ANY (ARRAY['source_unavailable'::text, 'no_usable_footage'::text, 'title_overflow'::text, 'render_failed'::text])))`),
	check("production_drafts_location_text_valid", sql`(location_text IS NULL) OR render_text_valid(location_text, 44)`),
	check("production_drafts_loudness_target_check", sql`loudness_target_lufs = ('-14'::integer)::numeric`),
	check("production_drafts_material_version_check", sql`material_version >= 1`),
	check("production_drafts_ready_has_file", sql`(state = 'ready'::text) = (file_id IS NOT NULL)`),
	check("production_drafts_ready_measured", sql`((state = 'ready'::text) = ((output_duration_ms IS NOT NULL) AND (loudness_normalized IS NOT NULL))) AND ((output_duration_ms IS NULL) OR (output_duration_ms >= 0)) AND ((state = 'ready'::text) OR ((cover_file_id IS NULL) AND (loudness_i_lufs IS NULL) AND (loudness_tp_dbtp IS NULL)))`),
	check("production_drafts_regenerate_of_check", sql`(regenerate_of IS NULL) OR (regenerate_of <> id)`),
	check("production_drafts_reject_note_check", sql`(reject_note IS NULL) OR ((review = 'rejected'::text) AND render_text_valid(reject_note, 500))`),
	check("production_drafts_reject_reason_check", sql`((review = 'rejected'::text) = (reject_reason IS NOT NULL)) AND ((reject_reason IS NULL) OR (reject_reason = ANY (ARRAY['wrong_selection'::text, 'poor_quality'::text, 'captions_wrong'::text, 'duration'::text, 'sensitive_content'::text, 'title_or_location'::text, 'other'::text])))`),
	check("production_drafts_review_check", sql`(review = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])) AND ((review = 'pending'::text) = ((decided_by IS NULL) AND (decided_at IS NULL))) AND ((review = 'pending'::text) OR ((state = 'ready'::text) AND (decided_by IS NOT NULL) AND (decided_at IS NOT NULL)))`),
	check("production_drafts_rules_version_check", sql`rules_version ~ '^assembly-v[1-9][0-9]{0,2}$'::text`),
	check("production_drafts_started_at_check", sql`((state = 'requested'::text) AND (started_at IS NULL)) OR ((state = ANY (ARRAY['rendering'::text, 'ready'::text])) AND (started_at IS NOT NULL)) OR (state = 'failed'::text)`),
	check("production_drafts_state_check", sql`state = ANY (ARRAY['requested'::text, 'rendering'::text, 'ready'::text, 'failed'::text])`),
	check("production_drafts_template_check", sql`((template = 'news_report'::text) AND (aspect = 'horizontal'::text) AND ((target_duration_ms >= 60000) AND (target_duration_ms <= 120000))) OR ((template = 'vertical_story'::text) AND (aspect = 'vertical'::text) AND ((target_duration_ms >= 30000) AND (target_duration_ms <= 60000)))`),
	check("production_drafts_title_text_valid", sql`CHECK (render_text_valid(title_text, 80`),
	check("production_drafts_trigger_check", sql`(trigger = ANY (ARRAY['auto'::text, 'on_demand'::text])) AND ((trigger = 'auto'::text) = (requested_by IS NULL))`),
]);
