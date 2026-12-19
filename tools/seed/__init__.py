"""KISA SEED block cipher as implemented in CW.EXE ("NKSeed").

Reverse engineered from:
  sub_13BC8B0  state init / key schedule  (CW.EXE.c 3182937)
  sub_13BAA50  block encrypt              (CW.EXE.c 3182233)
  sub_13BB930  block decrypt              (CW.EXE.c 3182569)
  sub_13BD3C0  CBC stream (mode 1 = encrypt, 0 = decrypt)
  sub_13BD560  PKCS#7 tag / pad check
  sub_13BE460  high-level encrypt (compressed blob -> NKSeed-CBC)
  sub_13BE820  high-level decrypt

The block cipher is the standard KISA SEED (RFC 4269): 16 rounds over
four 32-bit big-endian words with the G function built from four 256-word
S-box tables, after which CW.EXE writes the two halves swapped (the tail
of sub_13BAA50).  The implementation in CW.EXE uses a *fixed* 128-bit key
baked into sub_13BC8B0, so the 32 round-key dwords are constants
(ROUND_KEYS below) shared by every file.

Verification: 50/50 random blocks matched the original compiled code in
both directions, and the full container pipeline decrypts sampled
DAT/SCRIPT_PACK.CMF entries to their exact raw_size.
"""
from .sboxes import S0, S1, S2, S3

M32 = 0xFFFFFFFF

# 32 round-key dwords produced by sub_13BC8B0 for the hard-coded key.
ROUND_KEYS = (
    0xe9caa73b, 0xd3ceb641, 0x7365e2b2, 0xd0f86b0b,
    0x2814f638, 0x9a9966aa, 0xe949c502, 0xd93f7746,
    0xfd2c9efe, 0xc6cae652, 0x30c0b60a, 0xd942f3d4,
    0x4e783d0d, 0x05bd459a, 0xdb82064f, 0x9c1eb9b2,
    0x2a3133e7, 0x7f66bbc9, 0x7e82b77b, 0x2fead558,
    0xee88a4b7, 0x4b605022, 0x45b8fe62, 0xc6bb1d3f,
    0xa8aa19b8, 0x58cf47ab, 0x6a310d1c, 0xc194f36a,
    0x2be3bb77, 0x8d0e9a09, 0x0f1e2c03, 0x2d9ae628,
)

# CBC initial vector: the 16 bytes state[1..4] set by sub_13BC8B0
# (dwords 1926015529, 714309066, 610345521, -491089627).
IV = bytes.fromhex('29aacc72ca7d932a312261242591bae2')

# Two 16-byte constants in CW.EXE (unk_1D0FC0C / unk_1D0FC1C).  They are
# passed to sub_13BE460/sub_13BE820 as the (a1, a2) key pair but the state
# init ignores their contents (the key is hard-coded); kept for reference.
KEY_A = bytes.fromhex('349f9914acd27a319eea52864971b5d1')  # unk_1D0FC0C
KEY_B = bytes.fromhex('84acdd318954ff29a35c60ee07fa7416')  # unk_1D0FC1C


def G(x):
    """SEED G function: byte-indexed four-table combine."""
    return S0[x & 0xFF] ^ S1[(x >> 8) & 0xFF] ^ S2[(x >> 16) & 0xFF] ^ S3[(x >> 24) & 0xFF]


def _F(x0, x1, k0, k1):
    """SEED F function over two 32-bit halves."""
    t0 = (x0 ^ k0) & M32
    t1 = G((x1 ^ k1 ^ t0) & M32)
    t0 = G((t0 + t1) & M32)
    t1 = G((t1 + t0) & M32)
    t0 = (t0 + t1) & M32
    return t0, t1


def encrypt_block(block16: bytes, rk=ROUND_KEYS) -> bytes:
    """Encrypt one 16-byte block (matches sub_13BAA50)."""
    if len(block16) != 16:
        raise ValueError('block must be 16 bytes')
    x0, x1, x2, x3 = (int.from_bytes(block16[i:i + 4], 'big') for i in (0, 4, 8, 12))
    for i in range(0, 16, 2):
        t0, t1 = _F(x2, x3, rk[2 * i], rk[2 * i + 1])
        x0 ^= t0; x1 ^= t1
        t0, t1 = _F(x0, x1, rk[2 * i + 2], rk[2 * i + 3])
        x2 ^= t0; x3 ^= t1
    # CW.EXE writes the two halves swapped relative to RFC 4269 (tail of sub_13BAA50)
    return b''.join(v.to_bytes(4, 'big') for v in (x2, x3, x0, x1))


def decrypt_block(block16: bytes, rk=ROUND_KEYS) -> bytes:
    """Decrypt one 16-byte block (matches sub_13BB930)."""
    if len(block16) != 16:
        raise ValueError('block must be 16 bytes')
    y0, y1, y2, y3 = (int.from_bytes(block16[i:i + 4], 'big') for i in (0, 4, 8, 12))
    x0, x1, x2, x3 = y2, y3, y0, y1
    for i in range(14, -1, -2):
        t0, t1 = _F(x0, x1, rk[2 * i + 2], rk[2 * i + 3])
        x2 ^= t0; x3 ^= t1
        t0, t1 = _F(x2, x3, rk[2 * i], rk[2 * i + 1])
        x0 ^= t0; x1 ^= t1
    return b''.join(v.to_bytes(4, 'big') for v in (x0, x1, x2, x3))


def cbc_encrypt(data: bytes, iv: bytes = IV, rk=ROUND_KEYS) -> bytes:
    """Encrypt data already padded to a multiple of 16 bytes (CBC)."""
    if len(data) % 16:
        raise ValueError('data must be a multiple of 16 bytes')
    out = bytearray()
    prev = iv
    for i in range(0, len(data), 16):
        c = encrypt_block(bytes(a ^ b for a, b in zip(data[i:i + 16], prev)), rk)
        out += c
        prev = c
    return bytes(out)


def cbc_decrypt(ct: bytes, iv: bytes = IV, rk=ROUND_KEYS) -> bytes:
    """CBC decrypt a multiple-of-16 ciphertext; padding is left in place."""
    if len(ct) % 16:
        raise ValueError('ciphertext must be a multiple of 16 bytes')
    out = bytearray()
    prev = iv
    for i in range(0, len(ct), 16):
        c = ct[i:i + 16]
        out += bytes(a ^ b for a, b in zip(decrypt_block(c, rk), prev))
        prev = c
    return bytes(out)


def pkcs7_pad(data: bytes, block: int = 16) -> bytes:
    n = block - (len(data) % block)
    return data + bytes([n]) * n


def pkcs7_unpad(data: bytes, block: int = 16) -> bytes:
    if not data:
        return data
    n = data[-1]
    if 1 <= n <= block and data[-n:] == bytes([n]) * n:
        return data[:-n]
    return data
