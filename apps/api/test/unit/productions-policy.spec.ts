import { loadConfig } from '../../src/config/config';
import type { Principal, RoleGrant } from '../../src/identity/principal';
import type { MaterialRow } from '../../src/materials/material-store';
import { approvalFailures, canReviewDrafts, productionStateFailures, sensitivityFlagged, titleSnapshot } from '../../src/productions/policy';

// قواعد المسودة الآلية (ADR 0127): من يراجع، ومتى تُنتج، ومتى تُعتمد، ولقطة العنوان
const material = (over: Partial<MaterialRow> = {}): MaterialRow =>
  ({
    id: 'm',
    officeId: 'office-a',
    officeGovernorate: 'gov-a',
    editorialState: 'accepted',
    rightsState: 'unknown',
    priority: 'normal',
    sensitivityMinors: false,
    sensitivityInjured: false,
    sensitivityGraphic: false,
    ...over,
  }) as MaterialRow;
const principal = (...roles: Array<Partial<RoleGrant> & { role: RoleGrant['role'] }>): Principal => ({
  userId: 'u',
  officeId: null,
  organizationId: null,
  roles: roles.map((r) => ({ scopeKind: 'all', scopeId: '', ...r }) as RoleGrant),
  permissions: new Set(),
});

describe('automatic draft policy', () => {
  it('reviews drafts as producer (production-visible states), supervisor in scope and editor in chief; never system_admin', () => {
    expect(canReviewDrafts(principal({ role: 'editor_in_chief' }), material({ editorialState: 'inbox' }))).toBe(true);
    expect(canReviewDrafts(principal({ role: 'producer' }), material())).toBe(true);
    expect(canReviewDrafts(principal({ role: 'producer' }), material({ editorialState: 'inbox', priority: 'urgent' }))).toBe(false);
    expect(canReviewDrafts(principal({ role: 'supervisor', scopeKind: 'office', scopeId: 'office-a' }), material({ editorialState: 'inbox' }))).toBe(true);
    expect(canReviewDrafts(principal({ role: 'supervisor', scopeKind: 'office', scopeId: 'office-b' }), material())).toBe(false);
    expect(canReviewDrafts(principal({ role: 'system_admin' }), material())).toBe(false);
    expect(canReviewDrafts(principal({ role: 'rights_officer' }), material())).toBe(false);
    expect(canReviewDrafts(principal({ role: 'reporter' }), material())).toBe(false);
  });

  it('produces accepted or in-production materials, and urgent ones unless rejected; never blocked or withdrawn rights', () => {
    expect(productionStateFailures(material())).toEqual([]);
    expect(productionStateFailures(material({ editorialState: 'in_production' }))).toEqual([]);
    expect(productionStateFailures(material({ editorialState: 'inbox' }))).toEqual(['editorial_state']);
    expect(productionStateFailures(material({ editorialState: 'inbox', priority: 'urgent' }))).toEqual([]);
    expect(productionStateFailures(material({ editorialState: 'rejected', priority: 'urgent' }))).toEqual(['editorial_state']);
    expect(productionStateFailures(material({ editorialState: 'published' }))).toEqual(['editorial_state']);
    expect(productionStateFailures(material({ rightsState: 'blocked' }))).toEqual(['rights_state']);
    expect(productionStateFailures(material({ rightsState: 'withdrawn', editorialState: 'reviewing' }))).toEqual(['editorial_state', 'rights_state']);
  });

  it('treats sensitivity not stated (three NULL flags) as not flagged, and any true flag as flagged', () => {
    expect(sensitivityFlagged(material({ sensitivityMinors: null, sensitivityInjured: null, sensitivityGraphic: null }))).toBe(false);
    expect(sensitivityFlagged(material())).toBe(false);
    expect(sensitivityFlagged(material({ sensitivityGraphic: true }))).toBe(true);
  });

  it('approves from accepted onwards with rights clear, and needs the warning card while the material is flagged', () => {
    expect(approvalFailures(material({ editorialState: 'published' }), false)).toEqual([]);
    expect(approvalFailures(material({ editorialState: 'inbox', priority: 'urgent' }), false)).toEqual(['editorial_state']);
    expect(approvalFailures(material({ rightsState: 'withdrawn' }), false)).toEqual(['rights_state']);
    expect(approvalFailures(material({ sensitivityInjured: true }), false)).toEqual(['warning_card']);
    expect(approvalFailures(material({ sensitivityInjured: true }), true)).toEqual([]);
  });

  it('snapshots the human title without control or direction characters, and marks a title past 80 code points as not fitting', () => {
    expect(titleSnapshot('  عنوان\u202e  المادة\u0007 ')).toEqual({ text: 'عنوان المادة', fits: true });
    const long = 'ع'.repeat(81);
    expect(titleSnapshot(long)).toEqual({ text: 'ع'.repeat(80), fits: false });
    expect(titleSnapshot('😀'.repeat(80)).fits).toBe(true);
    expect(titleSnapshot('\u2066\u2069').fits).toBe(false);
  });
});

describe('automatic draft configuration', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    JWT_SECRET: 'j'.repeat(40),
    FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    TUSD_HOOK_SECRET: 't'.repeat(40),
    S3_BUCKET_UPLOADS: 'uploads',
  };
  const load = (env: Record<string, string>) => loadConfig({ ...base, ...env } as NodeJS.ProcessEnv);

  it('is off by default, with both templates and the plan intervals', () => {
    const c = load({});
    expect(c.PRODUCTION_DRAFTS_ENABLED).toBe(false);
    expect(c.PRODUCTION_AUTO_ENABLED).toBe(false);
    expect(c.PRODUCTION_AUTO_TEMPLATES).toEqual(['news_report', 'vertical_story']);
    expect(c.PRODUCTION_AUTO_INTERVAL_S).toBe(15);
    expect(c.PRODUCTION_MAX_SOURCE_MS).toBe(1_800_000);
  });

  it('accepts a template subset and rejects unknown templates', () => {
    expect(load({ PRODUCTION_AUTO_TEMPLATES: 'vertical_story' }).PRODUCTION_AUTO_TEMPLATES).toEqual(['vertical_story']);
    expect(() => load({ PRODUCTION_AUTO_TEMPLATES: 'news_report,report_16x9' })).toThrow(/PRODUCTION_AUTO_TEMPLATES/);
  });

  it('needs the drafts flag for the sweep, and never runs drafts at the production stage', () => {
    expect(() => load({ PRODUCTION_AUTO_ENABLED: 'true' })).toThrow(/PRODUCTION_AUTO_ENABLED/);
    expect(load({ PRODUCTION_DRAFTS_ENABLED: 'true', PRODUCTION_AUTO_ENABLED: 'true' }).PRODUCTION_AUTO_ENABLED).toBe(true);
    expect(() => load({ PRODUCTION_DRAFTS_ENABLED: 'true', DEPLOY_STAGE: 'production' })).toThrow(/PRODUCTION_DRAFTS_ENABLED/);
    expect(load({ PRODUCTION_DRAFTS_ENABLED: 'true', DEPLOY_STAGE: 'trial', UPLOAD_MAX_BYTES: '2147483648' }).PRODUCTION_DRAFTS_ENABLED).toBe(true);
  });
});
