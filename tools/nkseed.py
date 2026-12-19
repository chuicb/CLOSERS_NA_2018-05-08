#!/usr/bin/env python3
"""NKSeed payload codec for Closers CMF archives.

Recovered pipeline (CNKBLCombineFileManager::SaveCombineFile / LoadCombineFile,
CW.EXE.c sub_1249430 .. sub_1252320, and CNKBLCombineFileManager::
LuaFileEncryption / LuaFileDecryption at ~3122800 / ~3119900):

  plain file  --zlib-->  compressed  --NKSeed-CBC(PKCS#7)-->  stored blob
  stored blob --SEED-CBC decrypt--> strip PKCS#7 --XOR K_TABLE--> zlib stream

Every entry in DAT/SCRIPT_PACK.CMF and in DAT/SCRIPT/*.XET is wrapped this
way; entries in the inline DAT<n>.CMF shards are plain zlib instead.

The XOR step uses the CMF table key dword_1D2E048 (K_TABLE in cmf.py) and
the byte-reordering variant of sub_501B10 with a4=1 (reorder 0,1,2,3 ->
3,1,2,0 per 32-bit word, then XOR).  Trailing bytes (<4) are XORed in place.

Verified: all sampled SCRIPT_PACK.CMF entries (LUA + XET) decrypt to exact
raw_size, including the 7.8 MB AVATAR_UPGRADE_TEMPLET.LUA.
"""
import struct
import sys
import zlib

from seed import (ROUND_KEYS, IV, cbc_decrypt, cbc_encrypt, pkcs7_pad, pkcs7_unpad)

# CMF table key (dword_1D2E048) - same as cmf.K_TABLE
K_TABLE = struct.unpack('<3I', struct.pack('<3i', -2106799432, 1185073138, -1864615171))


def xor_crypt(data: bytes, key=K_TABLE) -> bytes:
    """sub_501B10(data, len, key, a4=1, 0): byte-reorder + XOR, self-inverse."""
    out = bytearray(len(data))
    n = len(data)
    for off in range(0, n, 4):
        rem = n - off
        if rem >= 4:
            w = ((data[off] << 24) | (data[off + 2] << 16) | (data[off + 1] << 8) | data[off + 3])
            w ^= key[(off >> 2) % 3]
            out[off:off + 4] = w.to_bytes(4, 'little')
        else:
            k = key[(off >> 2) % 3]
            for j in range(rem):
                out[off + j] = data[off + j] ^ ((k >> (8 * j)) & 0xFF)
    return bytes(out)


def decode_payload(blob: bytes) -> bytes:
    """Decode one NKSeed-wrapped CMF payload (SEED-CBC -> unpad -> XOR -> zlib)."""
    if len(blob) % 16:
        raise ValueError('NKSeed blob length is not a multiple of 16')
    plain = pkcs7_unpad(cbc_decrypt(blob, IV, ROUND_KEYS))
    return zlib.decompress(xor_crypt(plain))


def xor_encrypt(data: bytes, key=K_TABLE) -> bytes:
    """Inverse of xor_crypt: E(p)_j = p_{sigma(j)} ^ k_{sigma(j)}, sigma=(0 3)."""
    out = bytearray(len(data))
    n = len(data)
    for off in range(0, n, 4):
        rem = n - off
        if rem >= 4:
            k = key[(off >> 2) % 3]
            out[off] = data[off + 3] ^ ((k >> 24) & 0xFF)
            out[off + 1] = data[off + 1] ^ ((k >> 8) & 0xFF)
            out[off + 2] = data[off + 2] ^ ((k >> 16) & 0xFF)
            out[off + 3] = data[off] ^ (k & 0xFF)
        else:
            k = key[(off >> 2) % 3]
            for j in range(rem):
                out[off + j] = data[off + j] ^ ((k >> (8 * j)) & 0xFF)
    return bytes(out)


def encode_payload(raw: bytes) -> bytes:
    """Inverse of decode_payload: zlib -> xor_encrypt -> PKCS#7 -> SEED-CBC."""
    comp = zlib.compress(raw, 9)
    padded = pkcs7_pad(xor_encrypt(comp))
    return cbc_encrypt(padded, IV, ROUND_KEYS)


def is_nkseed(blob: bytes) -> bool:
    """Heuristic: NKSeed blobs are 16-byte aligned and do not start with a zlib header."""
    if len(blob) < 16 or len(blob) % 16:
        return False
    if blob[0] in (0x78, 0x68, 0x48, 0x38, 0x58, 0x28, 0x18, 0x08):
        return False
    try:
        decode_payload(blob)
        return True
    except Exception:
        return False


def _main():
    if len(sys.argv) < 3:
        print('usage: nkseed.py d|e <in> <out>')
        print('  d: decode NKSeed-wrapped payload -> raw (decompressed)')
        print('  e: encode raw -> NKSeed-wrapped payload')
        return 1
    mode, src, dst = sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None
    data = open(src, 'rb').read()
    out = decode_payload(data) if mode == 'd' else encode_payload(data)
    if dst:
        open(dst, 'wb').write(out)
    print(f'{mode}: {len(data)} -> {len(out)} bytes')
    return 0


if __name__ == '__main__':
    sys.exit(_main())
