// Lua 5.1 data-chunk VM — port of tools/lua_data.py.
// Executes top-level chunks that only build tables (no CALL/CLOSURE) and
// returns the global table as JSON-compatible data.
import { parseChunk, OPNAMES, type LuaConst, type Proto } from './lua51.ts';

export class VMError extends Error {}

export type LuaVal = null | boolean | number | string | LuaTable;

let nextTableId = 1;

export class LuaTable {
  map = new Map<unknown, LuaVal>();
  id: number;
  /** array part 1..n (tracked for LEN and toPy) */
  arr: LuaVal[] = [];

  constructor() {
    this.id = nextTableId++;
  }

  static norm(k: LuaVal): unknown {
    if (typeof k === 'number') {
      if (Number.isInteger(k)) return k;
      if (Number.isNaN(k)) return 'nan';
      return k;
    }
    if (k === null || k === undefined) throw new VMError('table index is nil');
    if (typeof k === 'boolean') return k;
    return k; // string | LuaTable (identity)
  }

  set(k: LuaVal, v: LuaVal): void {
    const nk = LuaTable.norm(k);
    this.map.set(nk, v);
    if (typeof nk === 'number' && Number.isInteger(nk) && nk >= 1) {
      while (this.arr.length < nk) this.arr.push(null);
      this.arr[nk - 1] = v;
    }
  }

  get(k: LuaVal): LuaVal {
    const nk = LuaTable.norm(k);
    const v = this.map.get(nk);
    return v === undefined ? null : (v as LuaVal);
  }

  toPy(): unknown {
    const keys = Array.from(this.map.keys());
    const n = keys.length;
    let isArray = n > 0;
    if (isArray) {
      for (let i = 1; i <= n; i++) if (!this.map.has(i)) { isArray = false; break; }
      if (isArray && this.arr.length !== n) isArray = this.map.size === n && Array.from({ length: n }, (_, i) => i + 1).every((k) => this.map.has(k));
    }
    if (isArray) {
      const out: unknown[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = toPyVal(this.arr[i]);
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of this.map) {
      let ks: string;
      if (typeof k === 'string') ks = k;
      else if (k instanceof LuaTable) ks = '<table:' + k.id.toString(16) + '>';
      else ks = String(k);
      out[ks] = toPyVal(v);
    }
    return out;
  }
}

export function toPyVal(v: LuaVal | undefined): unknown {
  if (v === undefined || v === null) return null;
  if (v instanceof LuaTable) return v.toPy();
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  return v;
}

function tonum(v: LuaVal): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return 0;
    const n = Number(t);
    return Number.isNaN(n) ? 0 : n;
  }
  throw new VMError('table arithmetic');
}

function truthy(v: LuaVal): boolean {
  return !(v === null || v === undefined || v === false);
}

function constStr(c: LuaConst | undefined): string {
  if (c instanceof Uint8Array) return new TextDecoder('utf-8').decode(c);
  if (c === null || c === undefined) return 'nil';
  return String(c);
}

function rk(proto: Proto, regs: LuaVal[], x: number): LuaVal {
  if (x < 256) return regs[x] ?? null;
  const idx = x - 256;
  if (idx >= proto.constants.length) throw new VMError('const index ' + idx + ' out of range');
  return decConst(proto.constants[idx]);
}

function decConst(c: LuaConst | undefined): LuaVal {
  if (c instanceof Uint8Array) return new TextDecoder('utf-8').decode(c);
  if (c === undefined) return null;
  return c;
}

function luaNumToStr(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(n);
}

export function run(proto: Proto, maxSteps = 50_000_000): LuaTable {
  const g = new LuaTable();
  call(proto, g, maxSteps);
  return g;
}

function call(proto: Proto, globals: LuaTable, maxSteps: number): LuaVal[] {
  const regs: LuaVal[] = new Array(Math.max(64, proto.maxstacksize + 8)).fill(null);
  let pc = 0;
  const code = proto.code;
  let steps = 0;
  while (pc < code.length) {
    steps++;
    if (steps > maxSteps) throw new VMError('step limit');
    const ins = code[pc];
    const op = ins & 0x3f;
    const A = (ins >>> 6) & 0xff;
    const C = (ins >>> 14) & 0x1ff;
    const B = (ins >>> 23) & 0x1ff;
    const Bx = (ins >>> 14) & 0x3ffff;
    const sBx = Bx - 131071;
    pc++;
    if (op === 0) { // MOVE
      regs[A] = regs[B] ?? null;
    } else if (op === 1) { // LOADK
      regs[A] = decConst(proto.constants[Bx]);
    } else if (op === 2) { // LOADBOOL
      regs[A] = B !== 0;
      if (C) pc++;
    } else if (op === 3) { // LOADNIL
      for (let r = A; r <= B; r++) regs[r] = null;
    } else if (op === 4) { // GETUPVAL
      regs[A] = null;
    } else if (op === 5) { // GETGLOBAL
      const k = proto.constants[Bx];
      regs[A] = globals.get(k instanceof Uint8Array ? new TextDecoder('utf-8').decode(k) : constStr(k));
    } else if (op === 6) { // GETTABLE
      const t = regs[B];
      const k = rk(proto, regs, C);
      regs[A] = t instanceof LuaTable ? t.get(k) : null;
    } else if (op === 7) { // SETGLOBAL
      const k = constStr(proto.constants[Bx]);
      globals.set(k, regs[A] ?? null);
    } else if (op === 8) { // SETUPVAL
      // unused
    } else if (op === 9) { // SETTABLE
      const t = regs[A];
      const k = rk(proto, regs, B);
      const v = rk(proto, regs, C);
      if (t instanceof LuaTable) t.set(k, v);
    } else if (op === 10) { // NEWTABLE
      regs[A] = new LuaTable();
    } else if (op === 11) { // SELF
      const t = regs[B];
      const k = rk(proto, regs, C);
      regs[A + 1] = t;
      regs[A] = t instanceof LuaTable ? t.get(k) : null;
    } else if (op >= 12 && op <= 17) { // ADD SUB MUL DIV MOD POW
      let b = rk(proto, regs, B);
      let c = rk(proto, regs, C);
      if (b instanceof LuaTable || c instanceof LuaTable) throw new VMError('table arithmetic');
      const bn = tonum(b), cn = tonum(c);
      let r: number;
      if (op === 12) r = bn + cn;
      else if (op === 13) r = bn - cn;
      else if (op === 14) r = bn * cn;
      else if (op === 15) r = bn / cn;
      else if (op === 16) r = bn - Math.floor(bn / cn) * cn;
      else r = Math.pow(bn, cn);
      regs[A] = r;
    } else if (op === 18) { // UNM
      regs[A] = -tonum(rk(proto, regs, B));
    } else if (op === 19) { // NOT
      regs[A] = !truthy(rk(proto, regs, B));
    } else if (op === 20) { // LEN
      const b = regs[B];
      if (b instanceof LuaTable) regs[A] = b.arr.length;
      else if (typeof b === 'string') regs[A] = b.length;
      else regs[A] = 0;
    } else if (op === 21) { // CONCAT
      let s = '';
      for (let r = B; r <= C; r++) {
        const v = regs[r];
        if (typeof v === 'string') s += v;
        else if (typeof v === 'number') s += luaNumToStr(v);
        else s += String(v);
      }
      regs[A] = s;
    } else if (op === 22) { // JMP
      pc += sBx;
    } else if (op === 23) { // EQ
      const a = rk(proto, regs, B), b = rk(proto, regs, C);
      const eq = eqLua(a, b);
      if (eq !== (A !== 0)) pc++;
    } else if (op === 24) { // LT
      const a = rk(proto, regs, B), b = rk(proto, regs, C);
      if ((ltLua(a, b)) !== (A !== 0)) pc++;
    } else if (op === 25) { // LE
      const a = rk(proto, regs, B), b = rk(proto, regs, C);
      if ((leLua(a, b)) !== (A !== 0)) pc++;
    } else if (op === 26) { // TEST
      if (truthy(regs[A]) !== (C !== 0)) pc++;
    } else if (op === 27) { // TESTSET
      if (truthy(regs[B]) === (C !== 0)) regs[A] = regs[B];
      else pc++;
    } else if (op === 28) { // CALL
      const fn = regs[A];
      if (typeof fn === 'function') {
        const args = B > 0 ? regs.slice(A + 1, A + 1 + B - 1) : regs.slice(A + 1);
        regs[A] = (fn as (...a: LuaVal[]) => LuaVal)(...args);
      } else {
        throw new VMError('unsupported CALL at pc ' + (pc - 1));
      }
    } else if (op === 29) { // TAILCALL
      throw new VMError('TAILCALL unsupported');
    } else if (op === 30) { // RETURN
      if (B > 0) {
        const out: LuaVal[] = [];
        for (let i = 0; i < B - 1; i++) out.push(regs[A + i] ?? null);
        return out;
      }
      return [];
    } else if (op === 31) { // FORLOOP
      regs[A] = (regs[A] as number) + (regs[A + 2] as number);
      const idx = regs[A] as number, lim = regs[A + 1] as number, step = regs[A + 2] as number;
      if ((step > 0 && idx <= lim) || (step <= 0 && idx >= lim)) {
        pc += sBx;
        regs[A + 3] = idx;
      }
    } else if (op === 32) { // FORPREP
      regs[A] = (regs[A] as number) - (regs[A + 2] as number);
      pc += sBx;
    } else if (op === 33) { // TFORLOOP
      const t = regs[A] as unknown as LuaVal[];
      regs[A + 2] = Array.isArray(t) ? t[0] : null;
      pc++;
    } else if (op === 34) { // SETLIST
      const t = regs[A];
      let c = C;
      if (c === 0) {
        c = code[pc];
        pc++;
      }
      const base = (c - 1) * 50 + 1;
      let n = B;
      if (n === 0) {
        n = 0;
        for (let r = A + 1; r < regs.length; r++) {
          if (regs[r] === null || regs[r] === undefined) break;
          n++;
        }
      }
      if (t instanceof LuaTable) {
        for (let i = 0; i < n; i++) t.set(base + i, regs[A + 1 + i] ?? null);
      }
    } else if (op === 35) { // CLOSE
      // unused
    } else if (op === 36) { // CLOSURE
      throw new VMError('CLOSURE unsupported');
    } else if (op === 37) { // VARARG
      for (let r = A; r < A + B - 1; r++) regs[r] = null;
    } else {
      throw new VMError('unknown opcode ' + op + ' at pc ' + (pc - 1));
    }
  }
  return [];
}

function eqLua(a: LuaVal, b: LuaVal): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  if (a instanceof LuaTable && b instanceof LuaTable) return a === b;
  return false;
}
function ltLua(a: LuaVal, b: LuaVal): boolean {
  if ((a === null || a === undefined) || (b === null || b === undefined)) throw new VMError('compare nil');
  if (typeof a === 'number' && typeof b === 'number') return a < b;
  if (typeof a === 'string' && typeof b === 'string') return a < b;
  throw new VMError('compare ' + typeof a + '/' + typeof b);
}
function leLua(a: LuaVal, b: LuaVal): boolean {
  if ((a === null || a === undefined) || (b === null || b === undefined)) throw new VMError('compare nil');
  if (typeof a === 'number' && typeof b === 'number') return a <= b;
  if (typeof a === 'string' && typeof b === 'string') return a <= b;
  throw new VMError('compare ' + typeof a + '/' + typeof b);
}

export function chunkToData(data: Uint8Array, maxSteps = 50_000_000): Record<string, unknown> {
  const proto = parseChunk(data);
  const g = run(proto, maxSteps);
  const out: Record<string, unknown> = {};
  for (const [k, v] of g.map) {
    out[typeof k === 'string' ? k : String(k)] = toPyVal(v);
  }
  return out;
}
