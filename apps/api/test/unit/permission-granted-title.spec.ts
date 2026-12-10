import { accountRef, permissionGrantedTitle } from '../../src/notifications/messages';

describe('the title of a permission grant notice', () => {
  it('names who was granted what by whom in both languages', () => {
    expect(permissionGrantedTitle('ar', { target: 'مشرفة الصباح', permission: 'reporter_identity:read', actor: 'المدير' })).toBe(
      'مُنح مشرفة الصباح صلاحية «قراءة هوية المراسل» بيد المدير؛ راجع سجل الصلاحيات',
    );
    expect(permissionGrantedTitle('en', { target: 'Morning desk', permission: 'protected_source:read', actor: 'Admin' })).toBe(
      'Morning desk was granted “Read protected sources” by Admin; check the permission history',
    );
  });

  it('never writes an unknown permission as text, and names an unnamed account by its id prefix', () => {
    expect(permissionGrantedTitle('en', { target: 'x', permission: 'materials:delete', actor: 'y' })).toContain('an independent permission');
    expect(accountRef('3c4d5e6f-7081-4923-a4b5-c6d7e8f90a1b', 'ar')).toBe('حساب 3c4d5e6f');
    expect(accountRef(null, 'en')).toBe('the system');
  });
});
