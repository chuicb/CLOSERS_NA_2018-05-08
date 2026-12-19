#!/usr/bin/env python3
"""Closers CMF ('COMBINE FILE ver. 1.0') container reader/writer helpers.

Derived from CW.EXE:
  * sub_1242E10 / sub_1242E40   entry encrypt/decrypt (528-byte records)
  * sub_1243D40 .. sub_1249430  CNKBLCombineFileManager (SaveCombineFile / LoadCombineFile)
  * sub_1252320                 LoadCombineFile
  * sub_501B10                  CNKBLUtil::XORDecrypt (3-dword xor)
  * CNKBLMain ctor (CW.EXE.c 3156517) seeds the three key tables.

Block forms
-----------
(a) inline DAT<n>.CMF (DAT/DAT<n>/DAT<n>.CMF):
      0x000  wchar_t title[50]   "COMBINE FILE ver. 1.0"
      0x064  u32 entry_count     (obfuscated, K_ENTRY[0])
      0x068  N x 528-byte entry  (obfuscated, K_ENTRY)
             wchar_t name[255] (+ NUL, padded to 510 bytes)
             u32 raw_size, u32 comp_size, u32 data_offset
             u8 compressed (1 = zlib / NKSeed, 0 = stored), pad[3]
      then payload area; data_offset is relative to payload start.

(b) UNC_HEADER.CMF / HEADER.CMF:
      u32 count (34,139) followed by count x 1168-byte block
      = 104-byte header + 528-byte entry + (u32 crc32 of DAT file, u32 DAT index).

(c) DAT/SCRIPT_PACK.CMF:
      same inline layout with 9,479 entries; payloads are NKSeed-wrapped.

Payload pipelines
----------------
  DAT<n>.CMF shards : plain zlib (entry.compressed == 1)
  DAT/SCRIPT/*.CMF  : NKSeed (SEED-CBC -> PKCS#7 -> XOR K_TABLE -> zlib)
  DAT/SCRIPT_PACK   : NKSeed (same)

NKSeed decode lives in nkseed.py (tools/seed for the block cipher).
"""
import struct, zlib, os, sys

# Three key tables seeded by the CNKBLMain ctor.
K_TABLE = struct.unpack('<3I', struct.pack('<3i', -2106799432, 1185073138, -1864615171))  # dword_1D2E048 - header / table XOR
K_ENTRY = struct.unpack('<3I', struct.pack('<3i', -1399622946, -2073448703, -600218993))   # dword_1D2E058 - 528-B entry records
K_INDEX = struct.unpack('<3I', struct.pack('<3i', -1742230326, -2109233506, -548988469))   # dword_1D2E068 - (unused by reader)

def _rot(c): return (c[0] << 24) | (c[2] << 16) | (c[1] << 8) | c[3]

def dec_entry(raw528):
    out = bytearray(528)
    for off in range(0, 528, 4):
        v = _rot(raw528[off:off+4]) ^ K_ENTRY[(off >> 2) % 3]
        struct.pack_into('<I', out, off, v)
    return bytes(out)

def enc_entry(plain528):
    out = bytearray(528)
    for off in range(0, 528, 4):
        w = struct.unpack_from('<I', plain528, off)[0] ^ K_ENTRY[(off >> 2) % 3]
        out[off] = (w >> 24) & 255; out[off+1] = (w >> 8) & 255
        out[off+2] = (w >> 16) & 255; out[off+3] = w & 255
    return bytes(out)

def dec_u32(b4): return _rot(b4) ^ K_ENTRY[0]

def enc_u32(n):
    w = n ^ K_ENTRY[0]
    return bytes([(w >> 24) & 255, (w >> 8) & 255, (w >> 16) & 255, w & 255])

def xor_crypt(data, key, a4=1):
    """sub_501B10(data, len, key, a4, 0).  a4=1: byte-reorder (0,1,2,3)->(3,1,2,0) then XOR;
    a4=0: plain little-endian XOR.  Tail bytes (<4) are XORed in place."""
    out = bytearray(len(data))
    n = len(data)
    if a4 == 1:
        for off in range(0, n, 4):
            rem = n - off
            if rem >= 4:
                v = _rot(data[off:off + 4]) ^ key[(off >> 2) % 3]
                out[off:off + 4] = v.to_bytes(4, 'little')
            else:
                k = key[(off >> 2) % 3]
                for j in range(rem):
                    out[off + j] = data[off + j] ^ ((k >> (8 * j)) & 0xFF)
    else:
        for off in range(0, n, 4):
            rem = n - off
            if rem >= 4:
                v = struct.unpack_from('<I', data, off)[0] ^ key[(off >> 2) % 3]
                out[off:off + 4] = v.to_bytes(4, 'little')
            else:
                k = key[(off >> 2) % 3]
                for j in range(rem):
                    out[off + j] = data[off + j] ^ ((k >> (8 * j)) & 0xFF)
    return bytes(out)

def decode_wstr(b):
    """Decode a NUL-terminated UTF-16LE string from a fixed-size text field."""
    for i in range(0, len(b), 2):
        if b[i] == 0 and b[i+1] == 0:
            b = b[:i]; break
    return b.decode('utf-16-le', 'replace')

class Entry:
    __slots__ = ('name','raw_size','comp_size','offset','compressed')
    def __init__(self, name='', raw_size=0, comp_size=0, offset=0, compressed=1):
        self.name, self.raw_size, self.comp_size, self.offset, self.compressed = name, raw_size, comp_size, offset, compressed
    def __repr__(self):
        return f'<Entry {self.name} raw={self.raw_size} comp={self.comp_size} off={self.offset} flag={self.compressed}>'

class DatFile:
    """Parsed CMF block (inline DAT, UNC_HEADER, or SCRIPT_PACK)."""
    def __init__(self, path, entries, payload_start, crc=0, index=0):
        self.path, self.entries, self.payload_start, self.crc, self.index = path, entries, payload_start, crc, index
        self._raw = None
    @property
    def raw(self):
        if self._raw is None:
            self._raw = open(self.path, 'rb').read()
        return self._raw
    def blob(self, e):
        r = self.raw
        # flag=0 entries are stored raw; their stored length is raw_size
        # (comp_size counts only the inner payload, excluding chunk headers).
        ln = e.comp_size if e.compressed else e.raw_size
        return r[self.payload_start + e.offset: self.payload_start + e.offset + ln]
    def read(self, e):
        """Decode payload: plain zlib (DAT shards) or NKSeed (SCRIPT*)."""
        b = self.blob(e)
        if not e.compressed:
            return b
        try:
            return zlib.decompress(b)
        except zlib.error:
            pass
        import nkseed
        return nkseed.decode_payload(b)

def parse_dat(path):
    raw = open(path, 'rb').read()
    cnt = dec_u32(raw[100:104])
    pos = 104
    entries = []
    for _ in range(cnt):
        d = dec_entry(raw[pos:pos+528]); pos += 528
        nm = decode_wstr(d[:510])
        rsz, csz, off = struct.unpack_from('<III', d, 512)
        entries.append(Entry(nm, rsz, csz, off, d[524]))
    return DatFile(path, entries, pos, 0, 0)

if __name__ == '__main__':
    df = parse_dat(sys.argv[1])
    print('entries', len(df.entries), 'payload_start', df.payload_start)
    for e in df.entries[:30]:
        print(' ', e.name, e.raw_size, e.comp_size, e.offset, e.compressed)
