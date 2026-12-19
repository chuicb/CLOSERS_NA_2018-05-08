#!/usr/bin/env python3
"""Closers .X mesh container decoder.

Two variants exist in the DAT shards:

  A. flag=0 (stored): banner `xof 0303bzip0032` + u32 (uncompressed+16)
     + chunks { u16 out_len, u16 in_len, "CK", raw-deflate data[in_len-2] }.
     Chunks inflate independently; later chunks may reference the previous
     32 KiB window (preset dictionary).  Result is a *binary* DirectX .x
     token stream (`1f 00 01 00 05 00 00 00 "Frame" ...`).
     A small number of streams end in a non-standard stored block whose
     header is LEN(2 bytes) only (no NLEN); `xdeflate.inflate` handles that.

  B. flag=1 (compressed): plain zlib stream whose payload is a *text* DirectX
     .x file starting with `xof 0303txt 0032` (or `xof 0303bin 0032` /
     `xof 0303bzip0032` in a few cases).

`unpack_any(blob)` handles both and returns (kind, raw_bytes).
"""
import struct
import sys
import zlib

import xdeflate

MAGIC = b'xof 0303bzip0032'
CHUNK_MAGIC = 0x4B43  # 'CK'


def unpack_bzip(data: bytes) -> bytes:
    """Inflate variant-A container to the binary DirectX token stream."""
    if data[:16] != MAGIC:
        raise ValueError('not a .X bzip container: ' + repr(data[:16]))
    total = struct.unpack_from('<I', data, 16)[0]
    pos = 20
    out = bytearray()
    n = len(data)
    while pos + 6 <= n and len(out) + 16 < total:
        out_len, in_len, magic = struct.unpack_from('<HHH', data, pos)
        if magic != CHUNK_MAGIC:
            raise ValueError(f'bad chunk magic {magic:#06x} at {pos}')
        clen = in_len - 2
        pos += 6
        if pos + clen > n:
            raise ValueError(f'truncated chunk at {pos}')
        cd = data[pos:pos + clen]
        zdict = bytes(out[-32768:]) if out else b''
        try:
            dec = zlib.decompressobj(-15, zdict=zdict)
            r = dec.decompress(cd) + dec.flush()
            if len(r) not in (out_len, out_len - 1):
                raise ValueError('zlib size mismatch')
            # A few streams omit the final end-of-block marker (eof=False) even
            # though the output is complete; tolerate off-by-one sizes too.
        except (zlib.error, ValueError):
            r, _consumed, _blocks = xdeflate.inflate(cd, window=zdict)
            if len(r) not in (out_len, out_len - 1):
                raise ValueError(f'chunk inflate mismatch: got {len(r)} want {out_len}')
        out += r
        pos += clen
        last_chunk = len(out) + 16 >= total or pos + 6 > n
    if len(out) + 16 not in (total, total - 1):
        raise ValueError(f'total mismatch: inflated {len(out)} declared {total - 16}')
    return bytes(out)


def unpack(data: bytes) -> bytes:
    """Backward-compatible alias for unpack_bzip."""
    return unpack_bzip(data)


def unpack_any(blob: bytes):
    """Decode either .X variant.  Returns (kind, raw_bytes)."""
    if blob[:16] == MAGIC:
        return 'bzip-binary', unpack_bzip(blob)
    if blob[:2] == b'x\x9c':
        raw = zlib.decompress(blob)
        if raw[:16] == MAGIC:            # double container: zlib(bzip(binary .x))
            return 'zlib-bzip-binary', unpack_bzip(raw)
        return ('zlib-' + raw[:16].decode('latin1', 'replace').strip('\x00'), raw)
    # plain (unwrapped) DirectX .x text/binary: blob starts with b'xof 0303...'
    if blob[:4] == b'xof ':
        return 'plain', blob
    raise ValueError('unknown .X container: ' + repr(blob[:16]))


def pack_binary(raw: bytes, chunk_size: int = 32768) -> bytes:
    """Encode a binary DirectX token stream as variant A (no preset dict)."""
    out = bytearray(MAGIC)
    out += struct.pack('<I', len(raw) + 16)
    for i in range(0, len(raw), chunk_size):
        part = raw[i:i + chunk_size]
        comp = zlib.compress(part, 9)[2:-4]
        out += struct.pack('<HH', len(part), len(comp) + 2) + b'CK' + comp
    return bytes(out)


if __name__ == '__main__':
    d = open(sys.argv[1], 'rb').read()
    kind, raw = unpack_any(d)
    print(kind, len(raw), 'bytes')
    if len(sys.argv) > 2:
        open(sys.argv[2], 'wb').write(raw)
