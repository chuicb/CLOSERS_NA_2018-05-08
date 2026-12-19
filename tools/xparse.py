#!/usr/bin/env python3
"""Parser for Closers binary DirectX .x token streams and text .x variants.

`parse_x(raw)` accepts a decoded .X payload and returns:

  {
    'format': 'bin'|'txt',
    'templates': [name, ...],
    'root': [DataObject, ...],
  }

A DataObject is {'type', 'name', 'data', 'children'}.
Known templates (Mesh, MeshNormals, MeshTextureCoords, MeshMaterialList,
Material, FrameTransformMatrix, Matrix4x4, TextureFilename, SkinWeights,
XSkinMeshHeader, AnimationKey, ...) are decoded into structured fields;
unknown templates fall back to raw 'ints'/'floats'/'strings'.
"""
import re
import struct
import sys

# ---- token ids (DirectX SDK dxfile.h) -------------------------------------
TOK = {
    1: 'NAME', 2: 'STRING', 3: 'INTEGER', 5: 'GUID', 6: 'INTEGER_LIST',
    7: 'FLOAT_LIST', 10: 'OBRACE', 11: 'CBRACE', 12: 'OPAREN',
    13: 'CPAREN', 14: 'OBRACKET', 15: 'CBRACKET', 16: 'OANGLE', 17: 'CANGLE',
    18: 'DOT', 19: 'COMMA', 20: 'SEMICOLON', 31: 'TEMPLATE',
    40: 'WORD', 41: 'DWORD', 42: 'FLOAT', 43: 'DOUBLE', 44: 'CHAR',
    45: 'UCHAR', 46: 'SHORT', 47: 'USHORT', 48: 'VOID', 49: 'LONG',
    50: 'ULONG', 51: 'UNICODE', 52: 'ARRAY',
}


class XParseError(Exception):
    pass


def tokenize_bin(raw):
    """Tokenize a binary .x stream (without the 16-byte banner) into pairs."""
    pos = 0
    n = len(raw)
    toks = []
    while pos + 2 <= n:
        t = struct.unpack_from('<H', raw, pos)[0]
        pos += 2
        k = TOK.get(t)
        if k is None:
            raise XParseError('unknown token %d at %d' % (t, pos - 2))
        if k == 'NAME':
            ln = struct.unpack_from('<I', raw, pos)[0]
            pos += 4
            toks.append((k, raw[pos:pos + ln].decode('latin1')))
            pos += ln
        elif k == 'STRING':
            ln = struct.unpack_from('<I', raw, pos)[0]
            pos += 4
            toks.append((k, raw[pos:pos + ln].decode('latin1')))
            pos += ln
        elif k == 'INTEGER':
            toks.append((k, struct.unpack_from('<i', raw, pos)[0]))
            pos += 4
        elif k == 'GUID':
            toks.append((k, raw[pos:pos + 16].hex()))
            pos += 16
        elif k == 'INTEGER_LIST':
            cnt = struct.unpack_from('<I', raw, pos)[0]
            pos += 4
            toks.append((k, list(struct.unpack_from('<%di' % cnt, raw, pos))))
            pos += 4 * cnt
        elif k == 'FLOAT_LIST':
            cnt = struct.unpack_from('<I', raw, pos)[0]
            pos += 4
            toks.append((k, list(struct.unpack_from('<%df' % cnt, raw, pos))))
            pos += 4 * cnt
        else:
            toks.append((k, None))
    return toks


# ---- text .x tokenizer ----------------------------------------------------
_TOKRE = re.compile(
    r'\s*(?:(//[^\n]*\n)|(0x[0-9a-fA-F]+)|(-?\d+\.?\d*(?:[eE][+-]?\d+)?)|'
    r'(<[^>]*>)|("(?:[^"\\]|\\.)*")|([A-Za-z_]\w*)|(.))')


def tokenize_text(s):
    out = []
    for m in _TOKRE.finditer(s):
        if m.group(1):
            continue
        if m.group(2):
            out.append(('INTEGER', int(m.group(2), 16)))
        elif m.group(3):
            t = m.group(3)
            out.append(('FLOAT', float(t)) if any(c in t for c in '.eE') else ('INTEGER', int(t)))
        elif m.group(4):
            out.append(('GUID', m.group(4)[1:-1].replace('-', '')))
        elif m.group(5):
            out.append(('STRING', m.group(5)[1:-1]))
        elif m.group(6):
            out.append(('NAME', m.group(6)))
        elif m.group(7):
            c = m.group(7)
            m2 = {'{': 'OBRACE', '}': 'CBRACE', '[': 'OBRACKET', ']': 'CBRACKET',
                  '(': 'OPAREN', ')': 'CPAREN', ';': 'SEMICOLON',
                  ',': 'COMMA', '.': 'DOT', '<': 'OANGLE', '>': 'CANGLE'}
            if c in m2:
                out.append((m2[c], None))
    return out


# ---- recursive descent over tokens ---------------------------------------
def _parse(toks):
    """Return (templates, root_nodes)."""
    i = 0
    n = len(toks)
    templates = []
    roots = []

    def skip_braced():
        nonlocal i
        # assumes current token is OBRACE already consumed
        depth = 1
        while i < n and depth:
            k = toks[i][0]
            if k == 'OBRACE':
                depth += 1
            elif k == 'CBRACE':
                depth -= 1
            i += 1

    def parse_body():
        """Parse tokens inside a data object's braces until CBRACE."""
        nonlocal i
        values = []
        children = []
        while i < n:
            k, v = toks[i]
            if k == 'CBRACE':
                i += 1
                return values, children
            if k == 'NAME':
                # data object start: NAME type [NAME name] OBRACE
                type_name = v
                i += 1
                oname = None
                if i < n and toks[i][0] == 'NAME' and i + 1 < n and toks[i + 1][0] in ('OBRACE', 'NAME'):
                    oname = toks[i][1]
                    i += 1
                if i < n and toks[i][0] == 'OBRACE':
                    i += 1
                    body_values, body_children = parse_body()
                    children.append({'type': type_name, 'name': oname,
                                     'data': decode_body(type_name, body_values),
                                     'children': body_children})
                else:
                    # trailing member name in text format
                    values.append((k, v))
            elif k in ('OBRACKET', 'OPAREN', 'OANGLE'):
                close = {'OBRACKET': 'CBRACKET', 'OPAREN': 'CPAREN', 'OANGLE': 'CANGLE'}[k]
                depth = 1
                i += 1
                inner = []
                while i < n and depth:
                    kk = toks[i][0]
                    if kk == k:
                        depth += 1
                    elif kk == close:
                        depth -= 1
                        if depth == 0:
                            i += 1
                            break
                    else:
                        inner.append(toks[i])
                    i += 1
                values.append(('BRACKET', inner))
            elif k in ('SEMICOLON', 'COMMA', 'DOT', 'CBRACE'):
                i += 1
            elif k in ('FLOAT_LIST', 'INTEGER_LIST', 'STRING', 'INTEGER',
                       'FLOAT', 'WORD', 'DWORD', 'UUID'):
                values.append((k, v))
                i += 1
            else:
                i += 1
        return values, children

    while i < n:
        k, v = toks[i]
        if k == 'TEMPLATE':
            i += 1
            name = toks[i][1] if i < n and toks[i][0] == 'NAME' else '?'
            i += 1
            if i < n and toks[i][0] == 'OBRACE':
                i += 1
                skip_braced()
            templates.append(name)
        elif k == 'NAME':
            type_name = v
            i += 1
            oname = None
            if i < n and toks[i][0] == 'NAME':
                oname = toks[i][1]
                i += 1
            if i < n and toks[i][0] == 'OBRACE':
                i += 1
                vals, ch = parse_body()
                roots.append({'type': type_name, 'name': oname,
                              'data': decode_body(type_name, vals),
                              'children': ch})
            else:
                i += 1
        else:
            i += 1
    return templates, roots


def _faces_from(dwords, start=0, count=None):
    """Split flat face stream: [cnt, i.., cnt, i..]."""
    faces = []
    k = start
    while k < len(dwords) and (count is None or len(faces) < count):
        cnt = dwords[k]
        if cnt <= 0 or cnt > 64:
            break
        faces.append(dwords[k + 1:k + 1 + cnt])
        k += 1 + cnt
    return faces


def decode_body(type_name, values):
    """Decode a data object's values.

    D3DX binary aggregates consecutive same-typed scalars into one
    INTEGER_LIST / FLOAT_LIST, so we flatten into per-type streams and decode
    positionally following the template member order.
    """
    dw = []
    for k, v in values:
        if k == 'INTEGER_LIST':
            dw.extend(v)
        elif k == 'INTEGER':
            dw.append(v)
    fl = []
    for k, v in values:
        if k == 'FLOAT_LIST':
            fl.extend(v)
        elif k == 'FLOAT':
            fl.append(v)
    strs = [v for k, v in values if k == 'STRING']

    if type_name == 'Mesh':
        if len(dw) >= 2:
            nV, nF = dw[0], dw[1]
            return {'nVertices': nV,
                    'vertices': [fl[k:k + 3] for k in range(0, min(len(fl), nV * 3), 3)],
                    'nFaces': nF,
                    'faces': _faces_from(dw, 2, nF)}
    if type_name == 'MeshNormals':
        if len(dw) >= 2:
            nN, nFN = dw[0], dw[1]
            return {'nNormals': nN,
                    'normals': [fl[k:k + 3] for k in range(0, min(len(fl), nN * 3), 3)],
                    'nFaceNormals': nFN,
                    'faceNormals': _faces_from(dw, 2, nFN)}
    if type_name == 'MeshTextureCoords':
        if dw:
            cnt = dw[0]
            return {'nTextureCoords': cnt,
                    'textureCoords': [fl[k:k + 2] for k in range(0, min(len(fl), cnt * 2), 2)]}
    if type_name == 'MeshMaterialList':
        if len(dw) >= 2:
            return {'nMaterials': dw[0], 'nFaceIndexes': dw[1],
                    'faceIndexes': dw[2:2 + dw[1]]}
    if type_name == 'Material':
        if fl:
            return {'faceColor': fl[0:4],
                    'power': fl[4] if len(fl) > 4 else None,
                    'specularColor': fl[5:8],
                    'emissiveColor': fl[8:11]}
    if type_name in ('FrameTransformMatrix', 'Matrix4x4', 'Matrix44'):
        if fl:
            return {'matrix': fl[:16]}
    if type_name == 'TextureFilename':
        if strs:
            return {'filename': strs[0]}
    if type_name == 'XSkinMeshHeader':
        if dw:
            return {'values': dw[:3]}
    if type_name == 'SkinWeights':
        # binary template appends the trailing Matrix4x4 matrixOffset as 16
        # floats after the weights (see docs/05-animation.md).
        d = {}
        if strs:
            d['transformNodeName'] = strs[0]
        if dw:
            n = dw[0]
            d['nWeights'] = n
            d['vertexIndices'] = dw[1:1 + n]
            d['weights'] = fl[:n]
            if len(fl) >= n + 16:
                d['matrixOffset'] = fl[n:n + 16]
            elif len(fl) > n:
                d['matrixOffset'] = fl[n:]
        return d
    if type_name == 'AnimationKey':
        d = {'keyType': dw[0] if dw else None, 'nKeys': dw[1] if len(dw) > 1 else None}
        if len(dw) >= 2:
            kt, nk = dw[0], dw[1]
            per = 1 + (4 if kt in (1, 3) else 4)  # time + (quat:4 / matrix:16)
            # keys are raw in dw/fl; expose raw for fidelity
        d['rawInts'] = dw
        d['rawFloats'] = fl
        return d
    if type_name in ('AnimationSet', 'Animation'):
        return {'strings': strs, 'ints': dw, 'floats': fl}
    if type_name == 'Header':
        return {'ints': dw, 'floats': fl}
    return {'ints': dw, 'floats': fl, 'strings': strs}


def parse_x(raw: bytes):
    """Parse decoded .X payload (binary token stream or text .x)."""
    if raw[:4] == b'xof ':
        banner = raw[:16]
        if b'txt' in banner:
            toks = tokenize_text(raw[16:].decode('latin1'))
            fmt = 'txt'
        else:
            toks = tokenize_bin(raw[16:])
            fmt = 'bin'
    elif raw[:2] == b'\x1f\x00':
        toks = tokenize_bin(raw)
        fmt = 'bin'
    else:
        raise XParseError('unknown .x header ' + repr(raw[:16]))
    templates, root = _parse(toks)
    return {'format': fmt, 'templates': templates, 'root': root}


if __name__ == '__main__':
    import json
    raw = open(sys.argv[1], 'rb').read()
    sc = parse_x(raw)
    print(json.dumps(sc, indent=1)[:6000])
