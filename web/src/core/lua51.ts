// Lua 5.1 bytecode reader — port of tools/lua51.py.

export const OPNAMES = [
  'MOVE', 'LOADK', 'LOADBOOL', 'LOADNIL', 'GETUPVAL', 'GETGLOBAL', 'GETTABLE',
  'SETGLOBAL', 'SETUPVAL', 'SETTABLE', 'NEWTABLE', 'SELF', 'ADD', 'SUB', 'MUL',
  'DIV', 'MOD', 'POW', 'UNM', 'NOT', 'LEN', 'CONCAT', 'JMP', 'EQ', 'LT', 'LE',
  'TEST', 'TESTSET', 'CALL', 'TAILCALL', 'RETURN', 'FORLOOP', 'FORPREP',
  'TFORLOOP', 'SETLIST', 'CLOSE', 'CLOSURE', 'VARARG',
] as const;

export type LuaConst = null | boolean | number | Uint8Array;

export interface Proto {
  source: Uint8Array | null;
  line_defined: number;
  last_line_defined: number;
  nups: number;
  numparams: number;
  is_vararg: number;
  maxstacksize: number;
  code: number[];
  constants: LuaConst[];
  protos: Proto[];
  lineinfo: number[];
  locvars: [Uint8Array | null, number, number][];
  upvalues: (Uint8Array | null)[];
}

class Reader {
  d: Uint8Array;
  p: number;
  constructor(data: Uint8Array, pos = 0) {
    this.d = data;
    this.p = pos;
  }
  bytes(n: number): Uint8Array {
    if (this.p + n > this.d.length) throw new Error('short read');
    const b = this.d.subarray(this.p, this.p + n);
    this.p += n;
    return b;
  }
  u8(): number {
    return this.d[this.p++];
  }
  u32(): number {
    const p = this.p;
    this.p += 4;
    return (this.d[p] | (this.d[p + 1] << 8) | (this.d[p + 2] << 16) | (this.d[p + 3] << 24)) >>> 0;
  }
  f64(): number {
    const p = this.p;
    this.p += 8;
    const dv = new DataView(new ArrayBuffer(8));
    for (let i = 0; i < 8; i++) dv.setUint8(i, this.d[p + i]);
    return dv.getFloat64(0, true);
  }
  lstring(): Uint8Array | null {
    const n = this.u32();
    if (n === 0) return null;
    return this.bytes(n).subarray(0, n - 1); // strip trailing NUL
  }
}

function readProto(r: Reader): Proto {
  const p: Proto = {
    source: null, line_defined: 0, last_line_defined: 0, nups: 0, numparams: 0,
    is_vararg: 0, maxstacksize: 0, code: [], constants: [], protos: [], lineinfo: [],
    locvars: [], upvalues: [],
  };
  p.source = r.lstring();
  p.line_defined = r.u32();
  p.last_line_defined = r.u32();
  p.nups = r.u8();
  p.numparams = r.u8();
  p.is_vararg = r.u8();
  p.maxstacksize = r.u8();
  const ncode = r.u32();
  const code = new Array<number>(ncode);
  for (let i = 0; i < ncode; i++) code[i] = r.u32();
  p.code = code;
  const nconst = r.u32();
  const consts: LuaConst[] = new Array(nconst);
  for (let i = 0; i < nconst; i++) {
    const t = r.u8();
    if (t === 0) consts[i] = null;
    else if (t === 1) consts[i] = !!r.u8();
    else if (t === 3) consts[i] = r.f64();
    else if (t === 4) consts[i] = r.lstring();
    else throw new Error('bad constant type ' + t);
  }
  p.constants = consts;
  const nproto = r.u32();
  for (let i = 0; i < nproto; i++) p.protos.push(readProto(r));
  const nline = r.u32();
  for (let i = 0; i < nline; i++) p.lineinfo.push(r.u32());
  const nloc = r.u32();
  for (let i = 0; i < nloc; i++) p.locvars.push([r.lstring(), r.u32(), r.u32()]);
  const nup = r.u32();
  for (let i = 0; i < nup; i++) p.upvalues.push(r.lstring());
  return p;
}

export function parseChunk(data: Uint8Array): Proto {
  if (data[0] !== 0x1b || data[1] !== 0x4c || data[2] !== 0x75 || data[3] !== 0x61) {
    throw new Error('not a Lua 5.1 chunk: bad signature');
  }
  if (data[4] !== 0x51) throw new Error('unsupported Lua version ' + data[4].toString(16));
  return readProto(new Reader(data, 12));
}

export function* iterProtos(p: Proto): Generator<Proto> {
  yield p;
  for (const s of p.protos) yield* iterProtos(s);
}

export function strings(p: Proto): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const q of iterProtos(p)) {
    for (const c of q.constants) if (c instanceof Uint8Array) out.push(c);
  }
  return out;
}
