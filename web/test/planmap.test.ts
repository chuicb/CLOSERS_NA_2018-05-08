import { describe, expect, test } from 'bun:test';
import { planMapFor } from '../src/server/index.ts';
import { parsePlanMap } from '../src/shared/planmap.ts';

describe('planmap (m_PlanMapData)', () => {
  test('ABANDONED_STATION_STAGE1_PLANMAP: planes, checkpoints, bounds', () => {
    const r = planMapFor('ABANDONED_STATION_STAGE1_PLANMAP.LUA');
    expect('error' in r).toBe(false);
    if ('error' in r) return;
    const pm = r.planmap;
    expect(pm.stats.planes).toBe(12);
    expect(pm.stats.checkpoints).toBe(7);
    expect(pm.stats.vertices).toBeGreaterThan(20);
    expect(pm.stats.triangles).toBeGreaterThan(20);
    expect(pm.stats.min).not.toBeNull();
    expect(pm.stats.max![0]).toBeGreaterThan(pm.stats.min![0]);
    // first plane is the 4-vertex _END quad
    const p0 = pm.planes.find((p) => p.name.endsWith('_END'))!;
    expect(p0).toBeDefined();
    expect(p0.vertices.length).toBe(4);
    expect(p0.triangles.length).toBe(2);
    // Missing m_IdN fields default to 0: the tri list references vertex 0.
    expect(p0.triangles.some((t) => t.includes(0))).toBe(true);
    for (const t of p0.triangles) for (const i of t) expect(i).toBeLessThan(p0.vertices.length);
    // checkpoints: CP0 has no m_Pos and its Next position is the first 4471.35
    expect(pm.checkpoints[0].id).toBe(10000);
    expect(pm.checkpoints[0].pos).toBeNull();
    expect(pm.checkpoints[0].nextIds).toEqual([10001]);
    expect(pm.checkpoints[0].nextPos[0]![0]).toBeCloseTo(4471.35, 2);
    // every triangle index in every plane is in bounds
    for (const pl of pm.planes) {
      for (const t of pl.triangles) for (const i of t) expect(i).toBeLessThan(pl.vertices.length);
    }
  });

  test('routes: DI_GANGNAM_DEFENCE_STAGE1_PLAN_MAP has m_mapRoute polylines', () => {
    const r = planMapFor('DI_GANGNAM_DEFENCE_STAGE1_PLAN_MAP.LUA');
    if ('error' in r) throw new Error(r.error);
    expect(r.planmap.routes.length).toBeGreaterThan(0);
    const rt = r.planmap.routes[0];
    expect(rt.points.length).toBeGreaterThan(2);
    for (const p of rt.points) expect(p.length).toBe(3);
  });

  test('non-planmap LUA and missing assets are reported as errors', () => {
    expect('error' in planMapFor('STRING_TABLE_USA.LUA')).toBe(true);
    expect('error' in planMapFor('NO_SUCH_FILE.LUA')).toBe(true);
    expect(parsePlanMap({})).toBeNull();
  });
});
