#!/usr/bin/env python3
"""Closers .XMD animation container decoder.

Reconstructed from CW.EXE:
  sub_11D67C0-ish loader:  sub_13A6670 -> magic string, 2 x u32, vector of
  animation sets (sub_13A6380), each read by sub_13A59C0 -> sub_13A5470:

    string  name_a       (varint byte_len + UTF-16LE)
    string  name_b       (varint byte_len + UTF-16LE)
    u32/float  value     (4 raw bytes, seen as 1.0 / 2.1 floats)
    u8      flag         (1 if true)
    vec     vec40        (varint n; n x { varint m; m x 40 raw bytes })
    vec     vec20        (varint n; n x { u32; vec40; vec28 })
                         vec28 = varint n; n x { varint m; m x 28 raw bytes }

The varint encoding is little-endian 7-bit groups where the *last* group has
bit 7 set (the reverse of LEB128): read bytes while bit7==0, stop when bit7==1.
"""
import struct
import sys


class XmdError(Exception):
    pass


class Reader:
    def __init__(self, buf):
        self.b = buf
        self.p = 0

    def u8(self):
        if self.p >= len(self.b):
            raise XmdError('eof at %d' % self.p)
        v = self.b[self.p]
        self.p += 1
        return v

    def take(self, n):
        if self.p + n > len(self.b):
            raise XmdError('eof at %d (+%d)' % (self.p, n))
        v = self.b[self.p:self.p + n]
        self.p += n
        return v

    def u32(self):
        return struct.unpack('<I', self.take(4))[0]

    def f32(self):
        return struct.unpack('<f', self.take(4))[0]

    def varint(self):
        v = 0
        sh = 0
        while True:
            c = self.u8()
            v |= (c & 0x7F) << sh
            sh += 7
            if c & 0x80:
                return v
            if sh > 35:
                raise XmdError('varint too long at %d' % self.p)

    def wstring(self):
        n = self.varint()
        if n == 0:
            return ''
        b = self.take(n)
        s = b[:n & ~1].decode('utf-16le', 'replace')
        if n & 1:
            s += b[-1:].decode('latin1')
        return s.rstrip('\x00')

    def astring(self):
        n = self.varint()
        return self.take(n).decode('latin1').rstrip('\x00') if n else ''

    def rawlist(self, item_size):
        # count followed by n fixed-size records (no per-item length)
        n = self.varint()
        return [self.take(item_size) for _ in range(n)]


def _f40(b):
    return list(struct.unpack('<10f', b))


def _f28(b):
    return list(struct.unpack('<7f', b))


def parse_xmd(raw: bytes):
    r = Reader(raw)
    header = None
    if raw[:1] in (b'\x91', b'\x90'):
        magic = r.astring()
        if magic != 'CLOSERS_XMD_0001':
            raise XmdError('bad magic %r' % magic)
        a = r.u32()
        b = r.u32()
        header = {'format': 'CLOSERS_XMD_0001', 'u32': [a, b]}
    elif raw[:16] == b'xof 0303txt 0032' or raw[:2] == b'\x1f\x00' or raw[:4] == b'xof ':
        # some XMDs are DirectX animation files (.x) - leave to xparse
        return {'format': 'x', 'raw_size': len(raw)}
    else:
        # legacy format: a single u32 version tag, then the same stream
        # legacy layout: a u32 tag (small or large ID), then the same stream
        tag = struct.unpack_from('<I', raw, 0)[0]
        if tag > 0x100000 or not (raw[4] & 0x80):
            raise XmdError('unknown XMD header ' + repr(raw[:16]))
        r.p = 4
        header = {'format': 'legacy', 'tag': tag}
    nset = r.varint()
    sets = []
    for _ in range(nset):
        name_a = r.wstring()
        name_b = r.wstring()
        v = r.u32()
        flag = r.u8()
        vec40 = r.rawlist(40)
        n20 = r.varint()
        vec20 = []
        # legacy format (u32 version tag, no magic): keys carry only the
        # 40-byte record stream, no 28-byte stream.
        legacy_keys = header['format'] == 'legacy'
        for _ in range(n20):
            u = r.u32()
            v40 = r.rawlist(40)
            v28 = [] if legacy_keys else r.rawlist(28)
            vec20.append({'time_u32': u,
                          'time': struct.unpack('<f', struct.pack('<I', u))[0],
                          'v40': [{'floats': _f40(x)} for x in v40],
                          'v28': [{'floats': _f28(x)} for x in v28]})
        sets.append({'name_a': name_a, 'name_b': name_b,
                     'value_u32': v, 'value_f32': struct.unpack('<f', struct.pack('<I', v))[0],
                     'flag': flag,
                     'vec40': [{'floats': _f40(x)} for x in vec40],
                     'vec20': vec20, 'legacy_keys': legacy_keys})
    return {'format': 'xmd', 'header': header, 'sets': sets,
            'consumed': r.p, 'size': len(raw)}


if __name__ == '__main__':
    import json
    d = open(sys.argv[1], 'rb').read()
    sc = parse_xmd(d)
    print('consumed', sc.get('consumed'), 'of', sc.get('size'))
    print(json.dumps(sc, indent=1)[:3000])
