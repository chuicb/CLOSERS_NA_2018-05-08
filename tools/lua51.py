#!/usr/bin/env python3
"""Lua 5.1 bytecode reader / disassembler for Closers .LUA chunks.

Closers ships standard Lua 5.1.5 bytecode ("\\x1bLua" + version 0x51, hence
the "LuaQ" look).  Loading goes through the stock luaL_loadbuffer
(sub_1239A20), so the undump layout is the canonical one:

  header : \\x1bLua 0x51 format=0 endian=1 int=4 size_t=4 instr=4 number=8 integral=0
  chunk  : source (string)  line_defined  last_line_defined
           nups(1) numparams(1) is_vararg(1) maxstacksize(1)
           code[]  constants[]  protos[]  lineinfo[]  locvars[]  upvalues[]
"""
import struct
import sys

OPNAMES = (
    'MOVE', 'LOADK', 'LOADBOOL', 'LOADNIL', 'GETUPVAL', 'GETGLOBAL', 'GETTABLE',
    'SETGLOBAL', 'SETUPVAL', 'SETTABLE', 'NEWTABLE', 'SELF', 'ADD', 'SUB', 'MUL',
    'DIV', 'MOD', 'POW', 'UNM', 'NOT', 'LEN', 'CONCAT', 'JMP', 'EQ', 'LT', 'LE',
    'TEST', 'TESTSET', 'CALL', 'TAILCALL', 'RETURN', 'FORLOOP', 'FORPREP',
    'TFORLOOP', 'SETLIST', 'CLOSE', 'CLOSURE', 'VARARG',
)


class Reader:
    def __init__(self, data, pos=0):
        self.d = data
        self.p = pos

    def bytes(self, n):
        b = self.d[self.p:self.p + n]
        if len(b) != n:
            raise EOFError('short read')
        self.p += n
        return b

    def u8(self):
        v = self.d[self.p]
        self.p += 1
        return v

    def u32(self):
        v = struct.unpack_from('<I', self.d, self.p)[0]
        self.p += 4
        return v

    def i32(self):
        v = struct.unpack_from('<i', self.d, self.p)[0]
        self.p += 4
        return v

    def f64(self):
        v = struct.unpack_from('<d', self.d, self.p)[0]
        self.p += 8
        return v

    def lstring(self):
        n = self.u32()
        if n == 0:
            return None
        return self.bytes(n)[:-1]  # trailing NUL


class Proto:
    __slots__ = ('source', 'line_defined', 'last_line_defined', 'nups', 'numparams',
                 'is_vararg', 'maxstacksize', 'code', 'constants', 'protos',
                 'lineinfo', 'locvars', 'upvalues')

    def __repr__(self):
        name = ''
        if self.source:
            name = self.source.decode('utf-8', 'replace')
        return f'<Proto {name} line={self.line_defined} code={len(self.code)} consts={len(self.constants)}>'


def _read_proto(r: Reader) -> Proto:
    p = Proto()
    p.source = r.lstring()
    p.line_defined = r.u32()
    p.last_line_defined = r.u32()
    p.nups = r.u8()
    p.numparams = r.u8()
    p.is_vararg = r.u8()
    p.maxstacksize = r.u8()
    p.code = [r.u32() for _ in range(r.u32())]
    consts = []
    for _ in range(r.u32()):
        t = r.u8()
        if t == 0:
            consts.append(None)
        elif t == 1:
            consts.append(bool(r.u8()))
        elif t == 3:
            consts.append(r.f64())
        elif t == 4:
            consts.append(r.lstring())
        else:
            raise ValueError(f'bad constant type {t}')
    p.constants = consts
    p.protos = [_read_proto(r) for _ in range(r.u32())]
    p.lineinfo = [r.u32() for _ in range(r.u32())]
    p.locvars = []
    for _ in range(r.u32()):
        p.locvars.append((r.lstring(), r.u32(), r.u32()))
    p.upvalues = [r.lstring() for _ in range(r.u32())]
    return p


def parse_chunk(data: bytes) -> Proto:
    """Parse a Lua 5.1 compiled chunk; returns the main Proto."""
    if data[:4] != b'\x1bLua':
        raise ValueError('not a Lua 5.1 chunk: bad signature ' + data[:8].hex())
    if data[4] != 0x51:
        raise ValueError(f'unsupported Lua version {data[4]:#x}')
    # header: sig(4) version(1) format(1) endian(1) int(1) size_t(1) instr(1) number(1) integral(1)
    r = Reader(data, 12)
    return _read_proto(r)


def dump_proto(p: Proto, out=sys.stdout, depth=0):
    ind = '  ' * depth
    src = p.source.decode('utf-8', 'replace') if p.source else '?'
    print(f'{ind}function <{src}> params={p.numparams} vararg={p.is_vararg} '
          f'maxstack={p.maxstacksize} nups={p.nups} code={len(p.code)}', file=out)
    for i, ins in enumerate(p.code):
        op = ins & 0x3F
        A = (ins >> 6) & 0xFF
        C = (ins >> 14) & 0x1FF
        B = (ins >> 23) & 0x1FF
        Bx = (ins >> 14) & 0x3FFFF
        sBx = Bx - 131071
        name = OPNAMES[op] if op < len(OPNAMES) else f'OP{op}'
        extra = ''
        if op in (1,) and 0 <= Bx < len(p.constants):  # LOADK
            extra = f' K[{Bx}]={p.constants[Bx]!r}'
        if op in (5, 6, 7, 8) and 0 <= Bx < len(p.constants):
            extra = f' K[{Bx}]={p.constants[Bx]!r}'
        if op == 22:  # JMP
            extra = f' -> {i + 1 + sBx}'
        if op in (31, 32):  # FORLOOP/FORPREP
            extra = f' -> {i + 1 + sBx}'
        if op == 36:  # CLOSURE
            extra = f' proto[{Bx}]'
        print(f'{ind}  {i:5d} [line {p.lineinfo[i] if i < len(p.lineinfo) else 0:5d}] '
              f'{name:9s} A={A:3d} B={B:3d} C={C:3d} Bx={Bx}{extra}', file=out)
    for k, c in enumerate(p.constants):
        if isinstance(c, (bytes, str)):
            print(f'{ind}  const[{k}] = {c!r}', file=out)
    for k, sub in enumerate(p.protos):
        print(f'{ind}  -- proto[{k}]', file=out)
        dump_proto(sub, out, depth + 1)


def iter_protos(p: Proto):
    yield p
    for sub in p.protos:
        yield from iter_protos(sub)


def strings(p: Proto):
    out = []
    for q in iter_protos(p):
        for c in q.constants:
            if isinstance(c, bytes):
                out.append(c)
    return out


if __name__ == '__main__':
    data = open(sys.argv[1], 'rb').read()
    proto = parse_chunk(data)
    if len(sys.argv) > 2 and sys.argv[2] == '--proto':
        print(proto)
    else:
        dump_proto(proto)
