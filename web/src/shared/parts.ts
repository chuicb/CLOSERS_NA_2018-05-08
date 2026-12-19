// Character part-set grouping: sibling .X files share a 9-digit id prefix up to
// the last digit (e.g. 300000101..300000107 = GUST_USER_STRIKER_BASIC) and the
// same "..._EP_AVATAR_..." name middle; the trailing slot (HAIR/FACE/UPBODY/
// LOWBODY/FOOT/HAND/ONE_PIECE/WEAPON/...) identifies the body part.

export interface PartEntry { name: string; slot: string; kind: string }

export const SLOT_ORDER = ['HAIR', 'FACE', 'UPBODY', 'LOWBODY', 'FOOT', 'HAND', 'ONE_PIECE', 'WEAPON'];

/** Parse a part .X name into { prefix, setKey, slot }. Returns null for non-parts. */
export function parsePartName(name: string): { prefix: string; setKey: string; slot: string } | null {
  const m = /^(\d+)(?:_\d+)?_(.+?)\.X$/i.exec(name);
  if (!m) return null;
  const digits = m[1];
  if (digits.length < 8) return null;
  const prefix = digits.slice(0, -1);
  const rest = m[2];
  const epIdx = rest.toUpperCase().indexOf('_EP_');
  if (epIdx < 0) return null;
  const setKey = rest.slice(0, epIdx).toUpperCase();
  const tail = rest.slice(epIdx + 4).toUpperCase();
  if (!tail.startsWith('AVATAR_')) return null;
  const kind = tail.slice('AVATAR_'.length);
  const slot = kind.startsWith('DEFENCE_') ? kind.slice('DEFENCE_'.length) : kind;
  return { prefix, setKey, slot };
}

/** All sibling parts of the given part among `allNames`, ordered by slot. */
export function selectParts(name: string, allNames: Iterable<string>): { group: string | null; parts: PartEntry[] } {
  const me = parsePartName(name);
  if (!me) return { group: null, parts: [] };
  const out: PartEntry[] = [];
  for (const n of allNames) {
    if (!/\.X$/i.test(n)) continue;
    const p = parsePartName(n);
    if (!p || p.prefix !== me.prefix || p.setKey !== me.setKey) continue;
    // The last digit of the 9-digit id is the slot index (1 = WEAPON, 2 = HAIR,
    // 3 = FACE, 4 = UPBODY, 5 = LOWBODY, 6 = FOOT, 7 = HAND, 8 = ONE_PIECE).
    // Requiring the id prefix to match up to the last digit keeps accessory
    // groups that reuse a set key with a different id (e.g. 4499xxxxx ACC) out.
    const idm = /^(\d+)(?:_\d+)?_/.exec(n);
    if (!idm || idm[1].slice(0, -1) !== me.prefix) continue;
    out.push({ name: n, slot: p.slot, kind: p.slot });
  }
  const ord = (s: string): number => { const i = SLOT_ORDER.indexOf(s.toUpperCase()); return i < 0 ? 50 : i; };
  out.sort((a, b) => ord(a.slot) - ord(b.slot) || a.name.localeCompare(b.name));
  return { group: me.setKey, parts: out };
}
