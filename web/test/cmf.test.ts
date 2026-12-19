import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseDatBuffer, readEntry, entryBlob, decU32, encEntry, decEntry, parseDat } from '../src/core/cmf.ts';
import { decodePayload, encodePayload } from '../src/core/nkseed.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const fx = JSON.parse(readFileSync(ROOT + 'web/test/fixtures.json', 'utf8'));
const sha16 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 16);

test('DAT0.CMF entries match python fixture (header + payloads)', () => {
  const d = parseDatBuffer('DAT0.CMF', new Uint8Array(readFileSync(ROOT + 'DAT/DAT0/DAT0.CMF')));
  expect(d.entries.length).toBe(fx.dat0.length);
  for (let i = 0; i < fx.dat0.length; i++) {
    const e = d.entries[i], f = fx.dat0[i];
    expect(e.name).toBe(f.name);
    expect(e.rawSize).toBe(f.raw);
    expect(e.compSize).toBe(f.comp);
    expect(e.offset).toBe(f.off);
    expect(e.compressed).toBe(f.flag);
    expect(sha16(readEntry(d, e))).toBe(f.sha);
  }
  expect(decU32(d.raw, 100)).toBe(d.entries.length);
});

test('encEntry round-trips decEntry', () => {
  const raw = new Uint8Array(528).map((_, i) => (i * 37 + 11) & 0xff);
  expect(Array.from(decEntry(encEntry(raw)))).toEqual(Array.from(raw));
});

test('SCRIPT_PACK NKSeed decode matches python fixture', () => {
  const d = parseDat(ROOT + 'DAT/SCRIPT_PACK.CMF');
  for (const f of fx.sp) {
    const e = d.entries.find((x) => x.name === f.name)!;
    const raw = readEntry(d, e);
    expect(raw.length).toBe(f.len);
    expect(sha16(raw)).toBe(f.sha);
  }
});

test('encodePayload/decodePayload round-trip', () => {
  const data = new TextEncoder().encode('hello closers '.repeat(50));
  expect(new TextDecoder().decode(decodePayload(encodePayload(data)))).toBe('hello closers '.repeat(50));
});

test('entryBlob respects flag=0 stored length', () => {
  const d = parseDatBuffer('x', new Uint8Array(readFileSync(ROOT + 'DAT/DAT0/DAT0.CMF')));
  const e = d.entries[0];
  expect(entryBlob(d, e).length).toBe(e.compressed ? e.compSize : e.rawSize);
});
