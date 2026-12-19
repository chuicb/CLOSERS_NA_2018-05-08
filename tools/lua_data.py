#!/usr/bin/env python3
"""Minimal Lua 5.1 bytecode interpreter for Closers data scripts.

Closers ships compiled Lua 5.1 chunks that build plain global tables
(`m_PlanMapData = { ... }`, `XET` texture-swap tables, item/character
templates, etc.).  This tiny VM executes the subset of opcodes used by
those data scripts and returns the resulting globals as Python objects,
so game data can be extracted to JSON without a Lua runtime.

Supported: MOVE, LOADK, LOADBOOL, LOADNIL, GETGLOBAL, GETTABLE, SETGLOBAL,
SETTABLE, NEWTABLE, SELF, ADD..UNM, NOT, LEN, CONCAT, JMP, EQ, LT, LE,
TEST, TESTSET, CALL (a few builtins), RETURN, FORLOOP, FORPREP, TFORLOOP,
SETLIST, CLOSE, CLOSURE, VARARG.
"""
import math
import struct
import sys

sys.path.insert(0, 'tools')
import lua51

OP = {n: i for i, n in enumerate(lua51.OPNAMES)}


class LuaTable(dict):
    """Lua table: integer keys 1..n are the 'array part'."""
    def __init__(self):
        super().__init__()
        self._arr = []

    @staticmethod
    def _k(k):
        if isinstance(k, bytes):
            return k.decode('utf-8', 'replace')
        if isinstance(k, float):
            if k.is_integer():
                return int(k)
            if k != k:  # NaN as key raises in Lua; treat as unique string
                return 'nan'
        if isinstance(k, bool):
            return k
        if isinstance(k, LuaTable):
            # Lua allows a table as a key (identity semantics); use its id.
            return ('@table', id(k))
        return k

    def set(self, k, v):
        k = self._k(k)
        if isinstance(k, int) and k >= 1:
            while len(self._arr) < k:
                self._arr.append(None)
            self._arr[k - 1] = v
            super().__setitem__(k, v)
        else:
            super().__setitem__(k, v)

    def get(self, k):
        return super().get(self._k(k))

    def to_py(self):
        """Convert to nested plain JSON-compatible structures.
        A table whose only keys are 1..n becomes a list."""
        keys = list(super().keys())
        n = len(keys)
        if n > 0 and all(isinstance(k, int) and 1 <= k <= n for k in keys) and \
                len({k for k in keys}) == n and n == len(self._arr):
            return [_pg(v) for v in self._arr]
        out = {}
        for k, v in super().items():
            if isinstance(k, str):
                ks = k
            elif isinstance(k, tuple) and k and k[0] == '@table':
                ks = '<table:%x>' % k[1]
            else:
                ks = str(k)
            out[ks] = _pg(v)
        return out


def _pg(v):
    if isinstance(v, LuaTable):
        return v.to_py()
    if isinstance(v, bytes):
        return v.decode('utf-8', 'replace')
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v


class VMError(Exception):
    pass



def _tonum(v):
    """Lua arithmetic coercion: numeric strings -> numbers, None -> 0."""
    if v is None:
        return 0
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, bytes):
        v = v.decode('utf-8', 'replace')
    if isinstance(v, str):
        t = v.strip()
        try:
            if t.lower().startswith(('0x', '-0x')):
                return int(t, 16)
            if any(c in t for c in '.eE'):
                return float(t)
            return int(t)
        except ValueError:
            return 0
    raise VMError(f'cannot convert {type(v).__name__} to number')


def _rk(proto, regs, x):
    if x < 256:
        return regs[x]
    idx = x - 256
    return _const(proto, idx)


def _const(proto, idx):
    if idx >= len(proto.constants):
        raise VMError(f'const index {idx} out of range')
    return proto.constants[idx]


def _truthy(v):
    return not (v is None or v is False)


def run(proto: lua51.Proto, max_steps=50_000_000):
    """Execute a chunk; returns dict of globals (LuaTable values)."""
    globals_ = LuaTable()
    _call(proto, globals_, max_steps)
    return globals_


def _call(proto, globals_, max_steps):
    regs = [None] * max(64, proto.maxstacksize + 8)
    pc = 0
    code = proto.code
    steps = 0
    vars_ = []  # to-be-closed / upvalues unused in data chunks
    while pc < len(code):
        steps += 1
        if steps > max_steps:
            raise VMError('step limit')
        ins = code[pc]
        op = ins & 0x3F
        A = (ins >> 6) & 0xFF
        C = (ins >> 14) & 0x1FF
        B = (ins >> 23) & 0x1FF
        Bx = (ins >> 14) & 0x3FFFF
        sBx = Bx - 131071
        pc += 1
        try:
            if op == 0:  # MOVE
                regs[A] = regs[B]
            elif op == 1:  # LOADK
                regs[A] = proto.constants[Bx]
            elif op == 2:  # LOADBOOL
                regs[A] = (B != 0)
                if C:
                    pc += 1
            elif op == 3:  # LOADNIL
                for r in range(A, B + 1):
                    regs[r] = None
            elif op == 4:  # GETUPVAL
                regs[A] = None
            elif op == 5:  # GETGLOBAL
                regs[A] = globals_.get(proto.constants[Bx].decode('utf-8', 'replace') if isinstance(proto.constants[Bx], bytes) else proto.constants[Bx])
            elif op == 6:  # GETTABLE
                t = regs[B]; k = _rk(proto, regs, C)
                regs[A] = t.get(k) if isinstance(t, LuaTable) else None
            elif op == 7:  # SETGLOBAL
                k = proto.constants[Bx]
                if isinstance(k, bytes): k = k.decode('utf-8', 'replace')
                globals_.set(k, regs[A])
            elif op == 8:  # SETUPVAL
                pass
            elif op == 9:  # SETTABLE
                t = regs[A]; k = _rk(proto, regs, B); v = _rk(proto, regs, C)
                if isinstance(t, LuaTable):
                    t.set(k, v)
            elif op == 10:  # NEWTABLE
                regs[A] = LuaTable()
            elif op == 11:  # SELF
                t = regs[B]; k = _rk(proto, regs, C)
                regs[A + 1] = t
                regs[A] = t.get(k) if isinstance(t, LuaTable) else None
            elif op in (12, 13, 14, 15, 16, 17):  # ADD SUB MUL DIV MOD POW
                b = _rk(proto, regs, B); c = _rk(proto, regs, C)
                if isinstance(b, LuaTable) or isinstance(c, LuaTable):
                    raise VMError('table arithmetic')
                b = _tonum(b); c = _tonum(c)
                if op == 12: regs[A] = b + c
                elif op == 13: regs[A] = b - c
                elif op == 14: regs[A] = b * c
                elif op == 15: regs[A] = b / c
                elif op == 16: regs[A] = b - math.floor(b / c) * c
                else: regs[A] = b ** c
            elif op == 18:  # UNM
                b = _rk(proto, regs, B)
                regs[A] = -_tonum(b)
            elif op == 19:  # NOT
                regs[A] = not _truthy(_rk(proto, regs, B))
            elif op == 20:  # LEN
                b = regs[B]
                if isinstance(b, LuaTable): regs[A] = len(b._arr)
                elif isinstance(b, (bytes, str)): regs[A] = len(b)
                else: regs[A] = 0
            elif op == 21:  # CONCAT
                parts = []
                for r in range(B, C + 1):
                    v = regs[r]
                    if isinstance(v, bytes): v = v.decode('utf-8', 'replace')
                    parts.append(str(v))
                regs[A] = ''.join(parts).encode('utf-8')
            elif op == 22:  # JMP
                pc += sBx
            elif op == 23:  # EQ
                a = _rk(proto, regs, B); b = _rk(proto, regs, C)
                eq = (a == b) and not (type(a) != type(b) and isinstance(a, bool) or isinstance(b, bool))
                if (a == b) != (A != 0):
                    pc += 1
            elif op == 24:  # LT
                a = _rk(proto, regs, B); b = _rk(proto, regs, C)
                if (a < b) != (A != 0):
                    pc += 1
            elif op == 25:  # LE
                a = _rk(proto, regs, B); b = _rk(proto, regs, C)
                if (a <= b) != (A != 0):
                    pc += 1
            elif op == 26:  # TEST
                if _truthy(regs[A]) != (C != 0):
                    pc += 1
            elif op == 27:  # TESTSET
                if _truthy(regs[B]) == (C != 0):
                    regs[A] = regs[B]
                else:
                    pc += 1
            elif op == 28:  # CALL
                # limited builtins: pairs/ipairs not needed for data; ignore table method calls
                fn = regs[A]
                if callable(fn):
                    args = regs[A + 1: A + 1 + B - 1] if B > 0 else regs[A + 1:]
                    res = fn(*args)
                    regs[A] = res
                else:
                    raise VMError(f'unsupported CALL to {fn!r} at pc {pc-1}')
            elif op == 29:  # TAILCALL
                raise VMError('TAILCALL unsupported')
            elif op == 30:  # RETURN
                return [regs[A + i] for i in range(B - 1)] if B > 0 else []
            elif op == 31:  # FORLOOP
                regs[A] += regs[A + 2]
                if (regs[A + 2] > 0 and regs[A] <= regs[A + 1]) or (regs[A + 2] <= 0 and regs[A] >= regs[A + 1]):
                    pc += sBx
                    regs[A + 3] = regs[A]
            elif op == 32:  # FORPREP
                regs[A] -= regs[A + 2]
                pc += sBx
            elif op == 33:  # TFORLOOP
                regs[A + 2] = regs[A][0]  # nil iterator -> stop
                pc += 1
            elif op == 34:  # SETLIST
                t = regs[A]
                c = C
                if c == 0:
                    # Lua 5.1 lcode.c luaK_setlist: block index in next raw instruction
                    c = code[pc]
                    pc += 1
                base = (c - 1) * 50 + 1
                n = B
                if n == 0:
                    # multret: take values from A+1 up to current stack top
                    n = 0
                    for r in range(A + 1, len(regs)):
                        if regs[r] is None:
                            break
                        n += 1
                for i in range(n):
                    t.set(base + i, regs[A + 1 + i])
            elif op == 35:  # CLOSE
                pass
            elif op == 36:  # CLOSURE
                raise VMError('CLOSURE unsupported')
            elif op == 37:  # VARARG
                for r in range(A, A + B - 1):
                    regs[r] = None
            else:
                raise VMError(f'unknown opcode {op} at pc {pc-1}')
        except (IndexError, TypeError, ZeroDivisionError) as ex:
            raise VMError(f'at pc {pc-1} op {lua51.OPNAMES[op] if op < len(lua51.OPNAMES) else op}: {ex}')
    return []


def chunk_to_data(data: bytes, max_steps=50_000_000):
    proto = lua51.parse_chunk(data)
    g = run(proto, max_steps)
    return {k: _pg(v) for k, v in g.items()}


if __name__ == '__main__':
    import json
    data = open(sys.argv[1], 'rb').read()
    print(json.dumps(chunk_to_data(data), ensure_ascii=False, indent=1)[:20000])
