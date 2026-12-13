// قوالب عناوين الإشعارات (موارد بالعربية والإنجليزية). العنوان يحمل رقم المادة وحالتها فقط:
// لا عنوان المادة ولا أسماء ولا موقع (ADR SEC-03)، فلا يُبنى من حقول المادة الحرة أبدًا.
export type Locale = 'ar' | 'en';

export const NOTIFICATION_TITLES: Record<string, Record<Locale, string>> = {
  'material.created': { ar: 'مادة واردة #{ref}', en: 'Incoming material #{ref}' },
  'material.urgent_received': { ar: 'مادة عاجلة واردة #{ref}', en: 'Urgent incoming material #{ref}' },
  'material.acknowledged': { ar: 'شوهدت مادتك #{ref}', en: 'Your material #{ref} was seen' },
  'material.change_requested': { ar: 'طلب تعديل على مادتك #{ref}', en: 'Changes requested on your material #{ref}' },
  'material.accepted_for_production': { ar: 'مادة #{ref} مقبولة للإنتاج', en: 'Material #{ref} accepted for production' },
  'material.published': { ar: 'نُشرت مادتك #{ref}', en: 'Your material #{ref} was published' },
  // قرار المشرف على المادة (ADR 0121): رقم المادة وحده، والسبب في سجل المادة لا في العنوان
  'material.rejected': { ar: 'رُفضت مادتك #{ref}', en: 'Your material #{ref} was rejected' },
  'material.accepted': { ar: 'قُبلت مادتك #{ref}', en: 'Your material #{ref} was accepted' },
  'material.resubmitted': { ar: 'أُعيد إرسال المادة #{ref} بعد التعديل', en: 'Material #{ref} was resubmitted after changes' },
  'notification.escalated': { ar: 'تصعيد: لم يُقرّ استلام المادة #{ref}', en: 'Escalation: material #{ref} not acknowledged' },
  // معرّف الطلب في العنوان لأن Notification في العقد لا يحمل حقلًا له؛ المشرف يحتاجه للاعتماد. لا بيانات شخصية.
  'auth.recovery_requested': { ar: 'طلب استعادة حساب بانتظار اعتمادك: {ref}', en: 'Account recovery awaiting your approval: {ref}' },
  'auth.recovery_requested.self': {
    ar: 'طُلبت استعادة حسابك؛ إن لم تطلبها فأبلغ مشرفك',
    en: 'Recovery of your account was requested; tell your supervisor if it was not you',
  },
  'auth.recovery_completed': {
    ar: 'أُكملت استعادة حسابك بكلمة مرور ومصادقة جديدتين؛ إن لم تكن أنت فأبلغ مشرفك فورًا',
    en: 'Your account recovery was completed with a new password and two-factor setup; tell your supervisor now if it was not you',
  },
  // تغيّر وسائل الدخول (ADR 0107): بلا اسم المفتاح ولا جهازه ولا الرموز
  'auth.passkey_added': {
    ar: 'أُضيف مفتاح مرور إلى حسابك؛ إن لم تكن أنت فأبلغ الإدارة فورًا',
    en: 'A passkey was added to your account; tell an administrator now if it was not you',
  },
  'auth.recovery_codes_generated': {
    ar: 'وُلّدت رموز احتياطية جديدة لحسابك وبطلت السابقة؛ إن لم تكن أنت فأبلغ الإدارة فورًا',
    en: 'New backup codes were generated for your account and the old ones stopped working; tell an administrator now if it was not you',
  },
  'setting.changed': {
    ar: 'تغيّر إعداد من يرى الاسم الحقيقي للمراسلين؛ راجع سجل التدقيق',
    en: 'The setting for who sees reporters\' legal names changed; check the audit log',
  },
  // نسخة قالب «مواد متداولة» لطالبها وحده (ADR 0091): رقم المادة وحالة النسخة، بلا عنوانها ولا مكانها
  'render.completed': {
    ar: 'نسختك من المادة #{ref} على قالب «مواد متداولة» جاهزة',
    en: 'Your circulated-template copy of material #{ref} is ready',
  },
  // ترخيص أُبطل لأن حقوق مادته سُحبت أو حُجبت أو وُسمت بالحساسية (ADR 0118): رقم الترخيص وحده، لا السبب ولا عنوان المادة
  'license.revoked': {
    ar: 'أُبطل الترخيص {ref} وتوقف تنزيله؛ لم تعد حقوق المادة تسمح باستعماله',
    en: 'License {ref} was revoked and its download stopped; the rights of the material no longer allow its use',
  },
  // حالة طلب تغيّرت بغير يد صاحبه (تأكيد الدفع، الاسترداد، الإلغاء الآلي): رقم الطلب وحده، لا الحالة ولا المبلغ ولا المادة
  'order.status_changed': {
    ar: 'تغيّرت حالة الطلب {ref}',
    en: 'The status of order {ref} changed',
  },
  'render.failed': {
    ar: 'تعذّر إنتاج نسختك من المادة #{ref} على قالب «مواد متداولة»',
    en: 'Your circulated-template copy of material #{ref} could not be made',
  },
  // نسخة قالب «الشاهد» (ADR 0109): الحدثان أنفسهما، والعنوان يسمّي القالب الذي طُلب
  'render.completed.witness': {
    ar: 'نسختك من المادة #{ref} على قالب «الشاهد» جاهزة',
    en: 'Your Witness-template copy of material #{ref} is ready',
  },
  'render.failed.witness': {
    ar: 'تعذّر إنتاج نسختك من المادة #{ref} على قالب «الشاهد»',
    en: 'Your Witness-template copy of material #{ref} could not be made',
  },
  // المسودة الآلية (ADR 0127) لطالبها أو لمن حجز المادة: رقم المادة وحالة المسودة، بلا عنوانها ولا مكانها ولا سبب الفشل
  'production.completed': {
    ar: 'المسودة الآلية للمادة #{ref} جاهزة للمراجعة',
    en: 'The automatic draft of material #{ref} is ready for review',
  },
  'production.failed': {
    ar: 'تعذّر إنتاج المسودة الآلية للمادة #{ref}',
    en: 'The automatic draft of material #{ref} could not be made',
  },
  // إسناد المادة إلى المونتير (ADR 0096): رقم المادة وحده، بلا ملاحظة ولا موعد ولا اسم
  'assignment.created': { ar: 'مهمة جديدة: المادة #{ref}', en: 'New task: material #{ref}' },
  'assignment.done': { ar: 'سُلّمت مهمة المادة #{ref}', en: 'Task on material #{ref} delivered' },
  'assignment.returned': { ar: 'أُعيدت مهمة المادة #{ref}', en: 'Task on material #{ref} returned' },
  // عنوان عام لأحداث تضبط لها الإدارة قاعدة ولا قالب خاص لها (v0.2)
  'material.generic': { ar: 'تحديث على المادة #{ref}', en: 'Update on material #{ref}' },
  'upload.verified': {
    ar: 'تم الاستلام بنجاح — المادة #{ref}، الإيصال {receipt}',
    en: 'Received successfully — material #{ref}, receipt {receipt}',
  },
};

/** رقم المادة المختصر الذي يظهر في العناوين. */
export const materialRef = (materialId: string) => materialId.slice(0, 8);

/** حساب بلا اسم عمل يُذكر به (المراسل والمشتري ومن لا اسم له): «حساب» وأول ثمانية من معرّفه، كما في الإدارة A1. */
export function accountRef(userId: string | null, locale: Locale): string {
  return userId ? (locale === 'ar' ? `حساب ${userId.slice(0, 8)}` : `account ${userId.slice(0, 8)}`) : locale === 'ar' ? 'النظام' : 'the system';
}

const PERMISSION_LABELS: Record<string, Record<Locale, string>> = {
  'sensitive_location:read': { ar: 'قراءة المواقع الحساسة', en: 'Read sensitive locations' },
  'protected_source:read': { ar: 'قراءة المصادر المحمية', en: 'Read protected sources' },
  'reporter_identity:read': { ar: 'قراءة هوية المراسل', en: 'Read reporter identities' },
};

/**
 * منح صلاحية مستقلة (ملحق ADR SEC-03 بتاريخ 2026-12-10): من مُنح ماذا ومن منح، بأسماء العمل أو «حساب <8>»، لا بريد ولا اسم حقيقي ولا سبب.
 * الصلاحية من قائمة مغلقة؛ المجهولة لا تُكتب نصًّا.
 */
export function permissionGrantedTitle(locale: Locale, vars: { target: string; permission: string; actor: string }): string {
  const label = PERMISSION_LABELS[vars.permission]?.[locale] ?? (locale === 'ar' ? 'صلاحية مستقلة' : 'an independent permission');
  return locale === 'ar'
    ? `مُنح ${vars.target} صلاحية «${label}» بيد ${vars.actor}؛ راجع سجل الصلاحيات`
    : `${vars.target} was granted “${label}” by ${vars.actor}; check the permission history`;
}

export function notificationTitle(type: string, locale: Locale, vars: { ref: string; receipt?: string }): string {
  const generic = /^(material|upload|ai)\./.test(type) ? NOTIFICATION_TITLES['material.generic'] : undefined;
  const template = (NOTIFICATION_TITLES[type] ?? generic)?.[locale];
  if (!template) throw new Error(`no notification title for ${type}`);
  return template.replace('{ref}', vars.ref).replace('{receipt}', vars.receipt ?? '');
}
