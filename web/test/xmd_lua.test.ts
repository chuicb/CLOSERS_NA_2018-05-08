import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseDat, readEntry } from '../src/core/cmf.ts';
import { parseXmd } from '../src/core/xmd.ts';
import { chunkToData } from '../src/core/luaData.ts';

const ROOT = new URL('../../', import.meta.url).pathname;

test('XMD modern parses', () => {
  const d = parseDat(ROOT + 'DAT/DAT6/DAT3222.CMF');
  const e = d.entries.find((x) => x.name === '340621601_GUST_USER_WITCH_RARE_2_A_EP_AVATAR_WEAPON_ANI.XMD')!;
  expect(e).toBeDefined();
  const raw = readEntry(d, e);
  const sc = parseXmd(raw);
  expect(sc.format).toBe('xmd');
  expect(sc.header!.format).toBe('CLOSERS_XMD_0001');
  expect(sc.sets!.length).toBe(1);
  expect(sc.sets![0].name_a).toBe('USN_ASTAND');
  expect(sc.sets![0].vec20.length).toBeGreaterThan(0);
  expect(sc.sets![0].legacy_keys).toBe(false);
  expect(sc.consumed).toBe(raw.length);
});

test('XMD legacy parses', () => {
  // find the legacy sample by scanning DAT index? use known one from memory: DAT4999
  const d = parseDat(ROOT + 'DAT/DAT6/DAT3386.CMF');
  const e = d.entries.find((x) => x.name === '499900208_GUST_INVALID_A_EP_AVATAR_ACC_HEAD_HAIR.XMD')!;
  expect(e).toBeDefined();
  const raw = readEntry(d, e);
  const sc = parseXmd(raw);
  expect(sc.format).toBe('xmd');
  expect(sc.header!.format).toBe('legacy');
  expect(sc.sets![0].legacy_keys).toBe(true);
  expect(sc.sets![0].vec20.length).toBe(600);
  expect(sc.consumed).toBe(raw.length);
});

test('LUA PLANMAP data VM matches python dump (stage1)', () => {
  const d = parseDat(ROOT + 'DAT/SCRIPT_PACK.CMF');
  const e = d.entries.find((x) => x.name === 'ABANDONED_STATION_STAGE1_PLANMAP.LUA')!;
  const data = chunkToData(readEntry(d, e), 300_000_000);
  const top = data.m_PlanMapData as any;
  expect(top.m_mapCheckPoint.length).toBe(7);
  expect(top.m_mapCollisionPlane.length).toBe(12);
  expect(top.m_mapCollisionPlane[0].m_Name).toBe('PM_DI_ABANDONED_STATION_STAGE1_SUB1_END');
  expect(top.m_mapCollisionPlane[0].VertexList.VertexCount).toBe(4);
  const py = JSON.parse(require('node:zlib').gunzipSync(readFileSync(ROOT + 'build/lua_dump/ABANDONED_STATION_STAGE1_PLANMAP.LUA.json.gz')).toString());
  expect(JSON.stringify(data)).toBe(JSON.stringify(py));
});
