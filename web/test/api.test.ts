import { describe, expect, test } from 'bun:test';
import { animFor, partsForX } from '../src/server/index.ts';

describe('server animFor / partsForX', () => {
  test('unknown set is an error instead of silently falling back', () => {
    const bad = animFor('MOTION_STRIKER.XMD', 'NO_SUCH_SET', null);
    expect(bad.error).toBe('set not found: NO_SUCH_SET');
    expect(bad.xmd).toBe('MOTION_STRIKER.XMD');
    expect(bad.sets?.length).toBeGreaterThan(0);
    const ok = animFor('MOTION_STRIKER.XMD', 'RUN', null);
    expect(ok.error).toBeUndefined();
    expect(ok.set).toBe('RUN');
    expect(ok.nkeys).toBeGreaterThan(0);
  });

  test('set list of MOTION_STRIKER has 11 sets', () => {
    const sets = animFor('MOTION_STRIKER.XMD', '', null).sets ?? [];
    expect(sets.length).toBe(11);
    expect(sets.map((s) => s.name).sort()).toEqual(['ASTAND', 'DASH_JUMP', 'DASH_JUMP_LANDING', 'IDLE', 'JUMP_DOWN', 'JUMP_DOWN_LANDING', 'JUMP_UP', 'RUN', 'RUN_END', 'WALK', '_DEFAULT']);
  });

  test('partsForX groups the Striker BASIC set', () => {
    const g = partsForX('300000102_GUST_USER_STRIKER_BASIC_EP_AVATAR_DEFENCE_HAIR.X');
    expect(g.group).toBe('GUST_USER_STRIKER_BASIC');
    expect(g.parts.map((p) => p.slot)).toEqual(['HAIR', 'FACE', 'UPBODY', 'LOWBODY', 'FOOT', 'HAND', 'WEAPON']);
  });
});
