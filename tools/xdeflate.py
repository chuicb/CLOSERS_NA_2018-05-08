#!/usr/bin/env python3
"""Diagnostic pure-Python raw-DEFLATE inflater (bit-level block tracing).

Used to find out why a small fraction of .X chunks fail zlib's raw inflate
with "invalid stored block lengths".
"""
import sys

LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258]
LEXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0]
DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577]
DEXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13]
CLORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]


class BitReader:
    def __init__(self, data, pos=0):
        self.d = data
        self.bit = pos * 8

    def bits(self, n):
        v = 0
        for i in range(n):
            byte = self.bit >> 3
            if byte >= len(self.d):
                raise EOFError('out of input at bit %d' % self.bit)
            v |= ((self.d[byte] >> (self.bit & 7)) & 1) << i
            self.bit += 1
        return v

    def align(self):
        self.bit = (self.bit + 7) & ~7

    def bytes(self, n):
        b = self.bit >> 3
        if b + n > len(self.d):
            raise EOFError('out of input for stored block')
        self.bit += n * 8
        return self.d[b:b + n]


def build_huff(lengths):
    """Canonical Huffman: returns dict {(code,len): sym}."""
    maxlen = max(lengths) if lengths else 0
    bl_count = [0] * (maxlen + 1)
    for l in lengths:
        if l:
            bl_count[l] += 1
    code = 0
    next_code = [0] * (maxlen + 2)
    for b in range(1, maxlen + 1):
        code = (code + bl_count[b - 1]) << 1
        next_code[b] = code
    table = {}
    for sym, l in enumerate(lengths):
        if l:
            table[(next_code[l], l)] = sym
            next_code[l] += 1
    return table, maxlen


def decode(br, table, maxlen):
    code = 0
    for l in range(1, maxlen + 1):
        code = (code << 1) | br.bits(1)
        t = table.get((code, l))
        if t is not None:
            return t
    raise ValueError('bad huffman code')


def inflate(data, trace=None, max_out=10_000_000, window=b''):
    """Return (output, consumed_bytes, blocks). Raises on framing error.

    `window` is an optional preset dictionary (bytes already emitted by a
    preceding chunk); it is prepended to the output window but excluded
    from the returned output.
    """
    br = BitReader(data)
    wlen = len(window)
    out = bytearray(window)
    blocks = []
    while True:
        start_bit = br.bit
        final = br.bits(1)
        btype = br.bits(2)
        if btype == 0:
            br.align()
            hdr = br.bytes(4)
            ln = hdr[0] | (hdr[1] << 8)
            nln = hdr[2] | (hdr[3] << 8)
            if (ln ^ 0xFFFF) != nln:
                # This container's encoder writes a non-standard stored block:
                # LEN only (2 bytes, no NLEN), data immediately after.
                br.bit -= 32
                hdr2 = br.bytes(2)
                ln = hdr2[0] | (hdr2[1] << 8)
                stored = br.bytes(ln)
                out += stored
                blocks.append((start_bit, final, btype, 'stored-noNLEN %d' % ln))
                if final:
                    break
                continue
            stored = br.bytes(ln)
            out += stored
            blocks.append((start_bit, final, btype, 'stored %d' % ln))
        else:
            if btype == 1:
                lit_len = [8] * 144 + [9] * 112 + [7] * 24 + [8] * 8
                dist_len = [5] * 30
            elif btype == 2:
                hlit = br.bits(5) + 257
                hdist = br.bits(5) + 1
                hclen = br.bits(4) + 4
                cl = [0] * 19
                for i in range(hclen):
                    cl[CLORDER[i]] = br.bits(3)
                cltab, clmax = build_huff(cl)
                lens = []
                while len(lens) < hlit + hdist:
                    s = decode(br, cltab, clmax)
                    if s < 16:
                        lens.append(s)
                    elif s == 16:
                        lens += [lens[-1]] * (3 + br.bits(2))
                    elif s == 17:
                        lens += [0] * (3 + br.bits(3))
                    else:
                        lens += [0] * (11 + br.bits(7))
                lit_len = lens[:hlit]
                dist_len = lens[hlit:hlit + hdist]
            else:
                blocks.append((start_bit, final, btype, 'BAD BTYPE'))
                raise ValueError('invalid block type 3 at bit %d' % start_bit)
            ltab, lmax = build_huff(lit_len)
            dtab, dmax = build_huff(dist_len + [0] * (32 - len(dist_len)))
            while True:
                s = decode(br, ltab, lmax)
                if s < 256:
                    out.append(s)
                elif s == 256:
                    break
                else:
                    s -= 257
                    length = LBASE[s] + br.bits(LEXT[s])
                    ds = decode(br, dtab, dmax)
                    dist = DBASE[ds] + br.bits(DEXT[ds])
                    if dist > len(out):
                        raise ValueError('distance too far: %d > out %d at bit %d' % (dist, len(out), br.bit))
                    for _ in range(length):
                        out.append(out[-dist])
                if len(out) > max_out:
                    raise ValueError('max_out')
            blocks.append((start_bit, final, btype, 'huff -> %d' % len(out)))
        if final:
            break
    return bytes(out[wlen:]), (br.bit + 7) // 8, blocks


if __name__ == '__main__':
    d = open(sys.argv[1], 'rb').read()
    try:
        out, consumed, blocks = inflate(d)
        print('ok out=%d consumed=%d blocks=%d' % (len(out), consumed, len(blocks)))
        for b in blocks:
            print('  bit=%d final=%d type=%d %s' % b)
    except Exception as ex:
        print('FAIL:', ex)
