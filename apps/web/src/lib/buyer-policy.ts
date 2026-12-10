import type { components } from "@/generated/schema";
import type { Me } from "./types";

// مؤسسات المشترين وأعضاؤها (v0.3، ADR 0025 الجزء 3)؛ يطابقها contract-drift مع OpenAPI، وليست نماذج بديلة.
export type Organization = components["schemas"]["BuyerOrganization"];
export type OrganizationInput = components["schemas"]["BuyerOrganizationInput"];
export type OrganizationCreate = components["schemas"]["BuyerOrganizationCreate"];
export type Member = components["schemas"]["BuyerMember"];
export type MemberInvite = components["schemas"]["BuyerMemberInvite"];
export type MemberUpdate = components["schemas"]["BuyerMemberUpdate"];
export type InviteToken = components["schemas"]["BuyerInviteToken"];
type Role = components["schemas"]["RoleName"];
export const organizationAdmins = ["system_admin", "finance"] as const satisfies readonly Role[];
export const organizationReaders = ["system_admin", "finance", "buyer_admin", "buyer_member"] as const satisfies readonly Role[];
export const organizationEditors = ["system_admin", "buyer_admin"] as const satisfies readonly Role[];
export const memberManagers = ["system_admin", "buyer_admin"] as const satisfies readonly Role[];
export const buyerRoles = ["buyer_admin", "buyer_member"] as const satisfies readonly components["schemas"]["BuyerRole"][];
export const organizationStatuses = ["pending_verification", "active", "suspended", "rejected"] as const satisfies readonly components["schemas"]["BuyerOrganizationStatus"][];
export const memberStatuses = ["active", "suspended"] as const satisfies readonly MemberUpdate["status"][];
export const organizationLimits = { legalName: 200, email: 254, seatsMin: 1, seatsMax: 1000 } as const;

/** حساب مشترٍ: مرتبط بمؤسسة، ولا يرى صفحات الطاقم. */
export const isBuyer = (me: Me) => !!me.organization_id || me.roles.some(role => (buyerRoles as readonly string[]).includes(role.name));

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const localized = (value: unknown): value is { ar: string; en: string } => plain(value) && Object.keys(value).sort().join() === "ar,en" && [value.ar, value.en].every(text => typeof text === "string" && text.trim().length > 0 && Array.from(text).length <= 4000);
const email = (value: unknown): value is string => typeof value === "string" && value.length <= organizationLimits.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const fieldKeys = ["legal_name", "display_name", "country", "billing_email", "seats", "status"];

function fields(b: Record<string, unknown>): OrganizationInput | null {
  if (typeof b.legal_name !== "string" || !b.legal_name.trim() || Array.from(b.legal_name).length > organizationLimits.legalName) return null;
  if (!localized(b.display_name) || typeof b.country !== "string" || !/^[A-Z]{2}$/.test(b.country) || !email(b.billing_email)) return null;
  if ((!Number.isSafeInteger(b.seats) || Number(b.seats) < organizationLimits.seatsMin || Number(b.seats) > organizationLimits.seatsMax)) return null;
  if (b.status !== undefined && !(organizationStatuses as readonly unknown[]).includes(b.status)) return null;
  const name = b.display_name as { ar: string; en: string };
  return {
    legal_name: b.legal_name, display_name: { ar: name.ar, en: name.en }, country: b.country, billing_email: b.billing_email,
    seats: b.seats as number, ...(b.status !== undefined ? { status: b.status as OrganizationInput["status"] } : {}),
  };
}
/** ملف المؤسسة للتعديل بقواعد العقد، أو null. الحالة والمقاعد يحكم فيهما الخادم لمدير النظام وحده. */
export function organizationInput(body: Record<string, unknown>): OrganizationInput | null {
  return Object.keys(body).some(key => !fieldKeys.includes(key)) ? null : fields(body);
}
export function organizationCreate(body: Record<string, unknown>): OrganizationCreate | null {
  if (Object.keys(body).some(key => ![...fieldKeys, "first_admin_email"].includes(key)) || !email(body.first_admin_email)) return null;
  const base = fields(body);
  return base && { ...base, first_admin_email: body.first_admin_email as string };
}
export function memberInvite(body: Record<string, unknown>): MemberInvite | null {
  if (!plain(body) || Object.keys(body).sort().join() !== "email,role" || !email(body.email) || !(buyerRoles as readonly unknown[]).includes(body.role)) return null;
  return { email: body.email, role: body.role as MemberInvite["role"] };
}
export function memberUpdate(body: Record<string, unknown>): MemberUpdate | null {
  if (!plain(body) || Object.keys(body).sort().join() !== "role,status" || !(buyerRoles as readonly unknown[]).includes(body.role) || !(memberStatuses as readonly unknown[]).includes(body.status)) return null;
  return { role: body.role as MemberUpdate["role"], status: body.status as MemberUpdate["status"] };
}
// رفض طلب الانضمام (A5، ADR 0104، 0105): لمدير النظام وحده كما في `x-roles`، وبسبب من القائمة المغلقة.
export type OrganizationRejection = components["schemas"]["BuyerOrganizationRejection"];
export type RejectionReason = components["schemas"]["BuyerOrganizationRejectionReason"];
export const organizationRejecters = ["system_admin"] as const satisfies readonly Role[];
export const rejectionReasons = ["commercial_registry", "institutional_email", "license_agreement", "duplicate_organization", "other"] as const satisfies readonly RejectionReason[];
export function rejectionInput(body: Record<string, unknown>): OrganizationRejection | null {
  return Object.keys(body).join() === "reason_code" && (rejectionReasons as readonly unknown[]).includes(body.reason_code) ? { reason_code: body.reason_code as RejectionReason } : null;
}
/** المؤسسة للمتصفح بقائمة بيضاء؛ السبب مع `rejected` وحدها، ومن القائمة المغلقة وحدها. */
export function safeOrganization(o: Organization): Organization {
  const reason = o.status === "rejected" && (rejectionReasons as readonly unknown[]).includes(o.rejection_reason) ? { rejection_reason: o.rejection_reason } : {};
  return { id: o.id, legal_name: o.legal_name, display_name: { ar: o.display_name.ar, en: o.display_name.en }, country: o.country, billing_email: o.billing_email, seats: o.seats, status: o.status, active_members: o.active_members, ...(Number.isSafeInteger(o.invited_members) && o.invited_members! >= 0 ? { invited_members: o.invited_members } : {}), verified_at: o.verified_at ?? null, ...reason, created_at: o.created_at, updated_at: o.updated_at };
}
export function safeMember(m: Member): Member {
  return { user_id: m.user_id, email: m.email, role: m.role, status: m.status, totp_enabled: m.totp_enabled, activation_pending: m.activation_pending === true, created_at: m.created_at };
}
/** المقاعد المشغولة: النشطون والمدعوون معًا. `invited` غائب حين لا يرسله الخادم، فيبقى العدّ بالنشطين وحدهم. */
export function seatsOf(o: Pick<Organization, "seats" | "active_members" | "invited_members">): { used: number; active: number; invited: number | null; seats: number } {
  const active = o.active_members ?? 0, invited = typeof o.invited_members === "number" ? o.invited_members : null;
  return { used: active + (invited ?? 0), active, invited, seats: o.seats ?? 0 };
}
export const inputOf = (o: Organization): OrganizationInput => ({ legal_name: o.legal_name, display_name: o.display_name, country: o.country, billing_email: o.billing_email, seats: o.seats, status: o.status });
export const emptyOrganization = (): OrganizationCreate => ({ legal_name: "", display_name: { ar: "", en: "" }, country: "", billing_email: "", seats: 5, first_admin_email: "" });
/** رمز الدعوة كما يعيده الخادم في رد الإنشاء الأول وحده (#289)؛ يمر إلى المتصفح ليُعرض مرة، ولا يُحفظ في أي مكان. */
export function inviteToken(value: InviteToken): InviteToken {
  const token = value.invite_token, expires = value.invite_token_expires_at;
  return typeof token === "string" && token.length >= 32 && token.length <= 256 && typeof expires === "string" && Number.isFinite(Date.parse(expires)) ? { invite_token: token, invite_token_expires_at: expires } : {};
}
