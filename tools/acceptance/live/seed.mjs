// Seeds a throwaway database for the live acceptance runs: offices, one user per role (plus a second
// reporter and supervisor in another office), a published form, materials carrying canary values, and
// the fixtures the scope cases need. Everything is synthetic and random per run.
import { randomBytes, randomUUID, createHash, createCipheriv } from "node:crypto";
import { freshFetch } from "../lib/http.mjs";
import pg from "pg";
import { hash } from "@node-rs/argon2";
import { DEDICATED_CONTRIBUTORS } from "./contributors.mjs";

const ROLES = ["system_admin", "editor_in_chief", "supervisor", "producer", "finance", "reporter", "rights_officer"];
const sha256 = (s) => createHash("sha256").update(s).digest();

/** The server's field format (common/crypto.ts): version || iv || tag || AES-256-GCM ciphertext, the version byte as AAD. */
function encryptField(keyB64, plaintext, version = 1) {
  const v = Buffer.of(version), iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(keyB64, "base64"), iv);
  c.setAAD(v);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([v, iv, c.getAuthTag(), ct]);
}

// fieldKey (the throwaway server's FIELD_ENCRYPTION_KEY) lets the seed enrol TOTP for the admins who approve the two-person CLI
export async function seed({ databaseUrl, apiUrl, fieldKey = null }) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  const q = (text, params) => pool.query(text, params);
  const password = randomBytes(12).toString("base64url");
  const passwordHash = await hash(password);

  const office = async (gov) => (await q(`INSERT INTO offices (name_ar, name_en, governorate) VALUES ('م', 'office', $1) RETURNING id`, [gov])).rows[0].id;
  const officeA = await office("gaza");
  const officeB = await office("khan_younis");

  const user = async (label, role, { officeId = null, scopeKind = "all", scopeId = "" } = {}) => {
    const email = `${label}-${randomUUID()}@example.test`;
    const { rows } = await q(`INSERT INTO users (email, password_hash, status, office_id) VALUES ($1, $2, 'active', $3) RETURNING id`, [email, passwordHash, officeId]);
    await q(`INSERT INTO user_roles (user_id, role, scope_kind, scope_id) VALUES ($1, $2, $3, $4)`, [rows[0].id, role, scopeKind, scopeId]);
    return { id: rows[0].id, email };
  };
  const users = {};
  for (const role of ROLES) {
    users[role] = await user(role, role, role === "reporter" ? { officeId: officeA } : role === "supervisor" ? { scopeKind: "office", scopeId: officeA } : {});
  }
  users.reporter_b = await user("reporter-b", "reporter", { officeId: officeB });
  users.supervisor_b = await user("supervisor-b", "supervisor", { scopeKind: "office", scopeId: officeB });
  // receipt-notification: a reporter whose office has no supervisor, so the server finds no one in scope for their material
  users.reporter_unsupervised = await user("reporter-unsupervised", "reporter", { officeId: await office("rafah") });
  // core-gate fixtures: a second producer (reservation contention), a second admin (quorum) and a throwaway reporter the suspension checks may revoke
  users.producer_b = await user("producer-b", "producer");
  users.system_admin_b = await user("system-admin-b", "system_admin");
  users.victim_reporter = await user("victim", "reporter", { officeId: officeA });
  users.system_admin_c = await user("system-admin-c", "system_admin");
  // account-recovery (ADR 0107): a throwaway account the run resets (its sessions end, its password and TOTP change)
  users.recovery_target = await user("recovery-target", "producer");
  // one contributor per script that sells (live/contributors.mjs): no script's sale is released into another's balance
  for (const k of DEDICATED_CONTRIBUTORS) users[k] = await user(k.replace(/_/g, "-"), "reporter", { officeId: officeA });
  // v0.3 buyers: an active synthetic organization with its admin and member, so the write matrix has a token for the /orders roles
  // and a second active organization (tenant-isolation): its orders, licences and members are another tenant for the first
  const organization = async (name) => (await q(
    `INSERT INTO buyer_organizations (legal_name, display_name_ar, display_name_en, country, billing_email, status, verified_at, verified_by)
     VALUES ($3, 'مشترٍ', 'Buyer', 'PS', $1, 'active', now(), $2) RETURNING id`,
    [`billing-${randomUUID()}@example.test`, users.system_admin.id, name])).rows[0].id;
  const org = await organization("Synthetic Buyer");
  const orgB = await organization("Synthetic Buyer B");
  const buyer = async (label, role, orgId = org) => {
    const email = `${label}-${randomUUID()}@example.test`;
    const { rows } = await q(`INSERT INTO users (email, password_hash, status, organization_id) VALUES ($1, $2, 'active', $3) RETURNING id`, [email, passwordHash, orgId]);
    await q(`INSERT INTO user_roles (user_id, role, scope_kind, scope_id) VALUES ($1, $2, 'organization', $3)`, [rows[0].id, role, orgId]);
    return { id: rows[0].id, email };
  };
  users.buyer_admin = await buyer("buyer-admin", "buyer_admin");
  users.buyer_member = await buyer("buyer-member", "buyer_member");
  users.buyer_admin_b = await buyer("buyer-admin-b", "buyer_admin", orgB);

  const login = async (u) => {
    const res = await freshFetch(`${apiUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: u.email, password }) });
    if (res.status !== 200) throw new Error(`seed login failed (${res.status}) for ${u.email.split("-")[0]}`);
    return (await res.json()).access_token;
  };
  const tokens = {};
  for (const [k, u] of Object.entries(users)) tokens[k] = await login(u);

  const { rows: v } = await q(`SELECT COALESCE(max(version), 0) + 1 AS v FROM upload_forms`);
  const formVersion = v[0].v;
  await q(`INSERT INTO upload_forms (version, schema) VALUES ($1, $2)`, [formVersion, { version: formVersion, fields: [] }]);

  const write = async (token, method, path, body) => {
    const res = await freshFetch(`${apiUrl}${path}`, { method, headers: { authorization: `Bearer ${token}`, "idempotency-key": randomUUID(), "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await res.text();
    if (res.status >= 300) throw new Error(`seed ${method} ${path} -> ${res.status}`);
    return text ? JSON.parse(text) : null;
  };
  // canary coordinates: unrealistic on purpose, distinct per material, 8 decimals so a collision is not plausible
  const canaries = { coordinates: [], titles: [] };
  const create = async (token, tag, lat, lng, governorate) => {
    const title = `canary-title-${tag}-${randomBytes(4).toString("hex")}`;
    canaries.coordinates.push(String(lat), String(lng));
    canaries.titles.push(title);
    return write(token, "POST", "/materials", {
      title, material_types: ["report"], governorate, city: "c", priority: "urgent",
      sensitivity: { minors: false, injured: false, graphic: false }, display_name: { mode: "network" },
      form_version: formVersion, dynamic_fields: {}, gps: { lat, lng }, shot_at: "2026-10-19T09:30:00Z",
    });
  };
  const mA = await create(tokens.reporter, "a", 12.34567891, 98.76543219, "gaza");
  const mB = await create(tokens.reporter_b, "b", 23.45678912, 87.65432198, "khan_younis");

  // supervisor B acknowledges B's material: reporter B gets a notification that reporter A must not reach
  await write(tokens.supervisor_b, "POST", `/materials/${mB.id}/transitions`, { track: "editorial", to: "acknowledged", reason: "seen" });
  let notificationB = null;
  for (let i = 0; i < 50 && !notificationB; i++) {
    notificationB = (await q(`SELECT id FROM notifications WHERE user_id = $1 LIMIT 1`, [users.reporter_b.id])).rows[0]?.id ?? null;
    if (!notificationB) await new Promise((r) => setTimeout(r, 200));
  }

  // upload sessions come from POST /uploads like a reporter's app would make them; the database is touched only to
  // push a session into a state the API cannot reach quickly (expired) or without a media file (completed)
  // client_sha256 is required: each seeded session declares a deterministic stand-in file of its size
  const apiSession = async (token, materialId, size = 1000) => {
    const stand = createHash("sha256").update(Buffer.alloc(size, 0x5a)).digest("hex");
    const r = await write(token, "POST", "/uploads", { material_id: materialId, kind: "original", size_bytes: size, filename: "clip.mp4", client_sha256: stand });
    return { id: r.id, token: r.upload_token, size };
  };
  const session = (await apiSession(tokens.reporter_b, mB.id)).id;
  const sessionA = (await apiSession(tokens.reporter, mA.id)).id;
  const hookSessions = {
    ok: [await apiSession(tokens.reporter, mA.id), await apiSession(tokens.reporter, mA.id), await apiSession(tokens.reporter, mA.id), await apiSession(tokens.reporter, mA.id)],
    expired: await apiSession(tokens.reporter, mA.id),
    finished: await apiSession(tokens.reporter, mA.id),
  };
  // v0.1: the upload token cannot outlive its session (check upload_sessions_token_expiry_within_session), so both move
  await q(
    `UPDATE upload_sessions SET expires_at = now() - interval '1 minute',
       upload_token_expires_at = least(upload_token_expires_at, now() - interval '1 minute') WHERE id = $1`,
    [hookSessions.expired.id],
  );
  await q(`UPDATE upload_sessions SET state = 'completed' WHERE id = $1`, [hookSessions.finished.id]);

  // TOTP is enabled last: the logins above ran without it, and these sessions stay valid
  const totp = {};
  // ADR 0021: canary legal name for reporter A, readable only through the permission the admin setting names
  const legalName = fieldKey ? `acceptance-legal-${randomBytes(6).toString("hex")}` : null;
  if (fieldKey) await q(`UPDATE users SET legal_name_enc = $1 WHERE id = $2`, [encryptField(fieldKey, Buffer.from(legalName)), users.reporter.id]);
  if (fieldKey) {
    for (const k of ["system_admin", "system_admin_c", "editor_in_chief"]) {
      const secret = randomBytes(20);
      await q(`UPDATE users SET totp_secret_enc = $1, totp_enabled = true WHERE id = $2`, [encryptField(fieldKey, secret), users[k].id]);
      totp[k] = secret.toString("hex");
    }
  }
  await pool.end();
  const { reporter_b: _b, supervisor_b: _sb, producer_b: _pb, system_admin_b: _ab, system_admin_c: _ac, victim_reporter: _vr, recovery_target: _rt, buyer_admin_b: _bb, ...rest } = tokens;
  // one token per role for the role sweeps: the dedicated contributors are reporters too, and stay out of it
  const roleTokens = Object.fromEntries(Object.entries(rest).filter(([k]) => !DEDICATED_CONTRIBUTORS.includes(k)));
  return {
    tokens: roleTokens, allTokens: tokens, users, password, totp, legalName,
    fixtures: {
      other_reporter_material_id: mB.id, out_of_scope_material_id: mB.id,
      other_reporter_upload_id: session, other_reporter_notification_id: notificationB,
      own_material_id: mA.id, sensitive_field_keys: [],
      // the order and licence of the second organization come from live/tenant-commerce.mjs (it needs a payment provider)
      own_org_id: org, other_org_id: orgB,
    },
    canaries, formVersion, uploads: { sessionB: session, sessionA, materialA: mA.id, materialB: mB.id, hookSessions },
  };
}
