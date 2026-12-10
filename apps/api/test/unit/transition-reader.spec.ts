import { transitionForReader } from '../../src/materials/transition-reader';

const supervisor = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const record = (to: string, actor: string | null, track: 'editorial' | 'technical' | 'rights' = 'editorial') => ({
  id: '1', track, from: 'reviewing', to, reason: 'why', note_timecode_ms: 1200, actor_id: actor, actor_name: 'Desk', occurred_at: '2026-12-10T00:00:00.000Z',
});
const hidden = { reason: '', note_timecode_ms: null, actor_id: null, actor_name: null };

describe('transitionForReader (the BFF history rule, in the server)', () => {
  it('gives staff every reason, note time and actor', () => {
    for (const to of ['acknowledged', 'needs_changes', 'accepted']) {
      expect(transitionForReader(record(to, supervisor), { userId: 'x', staff: true, owner: false })).toEqual(record(to, supervisor));
    }
  });

  it('gives the owner the change request and rejection, and what they did; never a work name', () => {
    const reader = { userId: owner, staff: false, owner: true };
    expect(transitionForReader(record('needs_changes', supervisor), reader)).toMatchObject({ reason: 'why', note_timecode_ms: 1200, actor_id: supervisor, actor_name: null });
    expect(transitionForReader(record('rejected', supervisor), reader)).toMatchObject({ reason: 'why', actor_id: supervisor, actor_name: null });
    expect(transitionForReader(record('reviewing', owner), reader)).toMatchObject({ reason: 'why', actor_id: owner, actor_name: null });
    // the rights or technical track never reaches the owner by its target alone
    expect(transitionForReader(record('rejected', supervisor, 'rights'), reader)).toMatchObject(hidden);
    for (const to of ['acknowledged', 'accepted', 'in_production', 'published']) expect(transitionForReader(record(to, supervisor), reader)).toMatchObject(hidden);
    // a transition the server wrote is not the owner's own
    expect(transitionForReader(record('verified', null, 'technical'), reader)).toMatchObject(hidden);
  });

  it('gives any other reader an empty reason and a neutral actor', () => {
    const reader = { userId: owner, staff: false, owner: false };
    for (const to of ['needs_changes', 'rejected', 'acknowledged']) expect(transitionForReader(record(to, supervisor), reader)).toMatchObject(hidden);
    expect(transitionForReader(record('reviewing', owner), reader)).toMatchObject({ reason: '', actor_id: null });
  });
});
