import { describe, expect, test } from 'bun:test';
import { parseWorld } from '../src/shared/world.ts';
import { worldFor } from '../src/server/index.ts';

describe('world (WORLD_TEMPLET)', () => {
  test('WI_DUNGEON_AIRPORT_INNER1_STAGE1: objects, sky, planmap refs', () => {
    const r = worldFor('WI_DUNGEON_AIRPORT_INNER1_STAGE1.LUA');
    if ('error' in r) throw new Error(r.error);
    const w = r.world;
    expect(w.id).toBe('WI_DUNGEON_AIRPORT_INNER1_STAGE1');
    expect(w.bgm).toBe('CM_DUNGEON_BGM1.MP3');
    expect(w.planMapLua).toBe('DI_AIRPORT_INNER1_STAGE1_PLAN_MAP.lua');
    expect(w.planMapLuaResolved).toBe('DI_AIRPORT_INNER1_STAGE1_PLAN_MAP.LUA');
    expect(w.planMapMeshes).toEqual(['DI_AIRPORT_INNER1_STAGE1_PLAN_MAP.X']);
    expect(w.stats.objects).toBe(70);
    expect(w.stats.sky).toBeGreaterThanOrEqual(3);
    expect(w.stats.layers.length).toBeGreaterThan(0);
    expect(w.placements.length).toBe(w.stats.objects + w.stats.sky);
    // the sky dome meshes are the first entries
    const skyP = w.placements.filter((p) => p.isSky);
    expect(skyP[0].meshName).toBe('Dungeon_Rooftop_Sky.x');
    expect(skyP[0].move).toEqual([0, -10000, 0]);
    // rotation placement
    const rot = w.placements.find((p) => p.meshName === 'WI_DUNGEON_AIRPORT_LEMSKEEPER1.X');
    expect(rot).toBeDefined();
    expect(rot!.rotateDeg).toEqual([0, 90, 0]);
    expect(rot!.move).toEqual([40000, -7000, 10000]);
    expect(rot!.layer).toBe('ROL_SKY_9');
    expect(rot!.lightColor).toEqual([-10, -5, -1]);
    // starting pos & light data
    expect(w.startingPos).toEqual([-3599, 0, -7341]);
    expect(w.light!.worldPos).toEqual([5000, 20000, -20000]);
    expect(w.fog!.color.length).toBe(4);
  });

  test('a world without WORLD_TEMPLET is reported as an error', () => {
    const r = worldFor('ABANDONED_STATION_STAGE1_PLANMAP.LUA') as any;
    expect(r.error).toBe('no WORLD_TEMPLET in ABANDONED_STATION_STAGE1_PLANMAP.LUA');
    expect((worldFor('NO_SUCH.LUA') as any).error).toContain('not found');
    expect(parseWorld({})).toBeNull();
  });

  test('placements without a matching asset are dropped when an exists() predicate is given', () => {
    const raw = { WORLD_TEMPLET: { m_WorldID: 'W', m_vecWorldObjData: [
      { m_MeshName: 'A.X', m_Matrix: { Move: [1, 2, 3] } },
      { m_MeshName: 'B.X', m_Matrix: { Move: [4, 5, 6], Scale: [2, 2, 2] } },
    ] } };
    const w = parseWorld(raw, (n) => n === 'A.X')!;
    expect(w.placements.map((p) => p.meshName)).toEqual(['A.X']);
    expect(w.stats.missingMeshes).toEqual(['B.X']);
    expect(w.stats.objects).toBe(1);
  });
});
