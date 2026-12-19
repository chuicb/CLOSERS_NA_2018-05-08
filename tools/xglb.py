#!/usr/bin/env python3
"""Export a CLOSERS .X scene (with optional .XMD animation) to a binary glTF (.glb).

Reads assets straight from the DAT/CMF archives by name (see cmf.py), so it can
be used on any machine that has the `DAT/` dumps next to the repo root.

Usage:
    python3 tools/xglb.py OUT.glb <PART.X> [MOTION.XMD [SET]] [--skeleton MOTION.X]
    python3 tools/xglb.py --list-motions <PART.X>

Notes on the coordinate/matrix conventions (see docs/05-animation.md):
  * D3DX matrices are row-vector: v' = v * M, translation in m[12..14]. glTF
    uses column-vector matrices, so every D3DX matrix is transposed on export.
  * XMD key records are ordered by lexicographic skeleton frame name; the stored
    quaternion (x,y,z,w) yields the column-vector rotation matrix R, and the
    D3DX row-vector local matrix is R^T.
  * Skinning: v_out = sum_i w_i * (v * matrixOffset_i * W_bone_i).
    Bone inverses for glTF are not needed per-bone; instead the mesh is exported
    in *bind-pose model space* (vertices pre-skinned at the bind pose) and the
    inverse bind matrix of each joint is the inverse of the joint's bind world
    matrix. For animated parts this keeps the mesh static in the file and only
    the joint matrices change with the animation.
  * .X uses left-handed +Y up with -Z forward like DirectX; glTF expects +Y up,
    right-handed. We flip the Z axis (scale z by -1) on positions/normals and
    mirror the joint rotations accordingly, and reverse triangle winding so the
    faces stay front-facing. (The 2018-05-08 Closers assets are the standard
    D3D left-handed models; flipping Z makes them look correct in glTF viewers.)

Only binary .glb output is produced (JSON chunk + BIN chunk).
"""
from __future__ import annotations

import base64
import json
import math
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from cmf import parse_dat  # noqa: E402
import xmesh  # noqa: E402
import xparse  # noqa: E402
import xmd as xmdmod  # noqa: E402
import lua51  # noqa: E402
import lua_data  # noqa: E402

# --------------------------------------------------------------------------
# archive lookup
# --------------------------------------------------------------------------

class Archive:
    """Lazy name -> (dat, entry) lookup across DAT/*.CMF and SCRIPT_PACK."""

    def __init__(self, root=ROOT):
        self.root = root
        self._unc = None
        self._dat = {}
        self._sp = None
        self._loc = None

    def unc(self):
        if self._unc is None:
            meta = os.path.join(self.root, 'docs', 'index', 'unc_header.json')
            with open(meta, 'r', encoding='utf-8') as fh:
                self._unc = json.load(fh)
        return self._unc

    def loc(self):
        if self._loc is None:
            m = {}
            for rec in self.unc():
                for i, e in enumerate(rec['entries']):
                    key = e[0].upper()
                    if key not in m:
                        m[key] = (rec['dat'], i, e[0])
            self._loc = m
        return self._loc

    def dat(self, n):
        d = self._dat.get(n)
        if d is None:
            path = os.path.join(self.root, 'DAT', 'DAT%d' % (n // 500), 'DAT%d.CMF' % n)
            d = parse_dat(path)
            if len(self._dat) > 16:
                self._dat.pop(next(iter(self._dat)))
            self._dat[n] = d
        return d

    def script_pack(self):
        if self._sp is None:
            self._sp = parse_dat(os.path.join(self.root, 'DAT', 'SCRIPT_PACK.CMF'))
        return self._sp

    def read(self, name):
        hit = self.loc().get(name.upper())
        if hit:
            d = self.dat(hit[0])
            for e in d.entries:
                if e.name == hit[2]:
                    return d.read(e)
        sp = self.script_pack()
        for e in sp.entries:
            if e.name.upper() == name.upper():
                return sp.read(e)
        raise KeyError('asset not found: %s' % name)

    def has(self, name):
        if name.upper() in self.loc():
            return True
        for e in self.script_pack().entries:
            if e.name.upper() == name.upper():
                return True
        return False


# --------------------------------------------------------------------------
# 4x4 row-vector matrix helpers (numpy-free, 16-float lists)
# --------------------------------------------------------------------------

IDENT_COL = [1.0, 0.0, 0.0, 0.0,
             0.0, 1.0, 0.0, 0.0,
             0.0, 0.0, 1.0, 0.0,
             0.0, 0.0, 0.0, 1.0]

IDENT = [1.0, 0.0, 0.0, 0.0,
         0.0, 1.0, 0.0, 0.0,
         0.0, 0.0, 1.0, 0.0,
         0.0, 0.0, 0.0, 1.0]


def mat_mul(a, b):
    r = [0.0] * 16
    for i in range(4):
        for j in range(4):
            s = 0.0
            for k in range(4):
                s += a[i * 4 + k] * b[k * 4 + j]
            r[i * 4 + j] = s
    return r


def mat_inv(m):
    """Inverse of an affine row-vector matrix (translation in row 3)."""
    a00, a01, a02 = m[0], m[1], m[2]
    a10, a11, a12 = m[4], m[5], m[6]
    a20, a21, a22 = m[8], m[9], m[10]
    det = (a00 * (a11 * a22 - a12 * a21)
           - a01 * (a10 * a22 - a12 * a20)
           + a02 * (a10 * a21 - a11 * a20))
    if abs(det) < 1e-20:
        det = 1.0
    id_ = 1.0 / det
    r = [0.0] * 16
    r[0] = (a11 * a22 - a12 * a21) * id_
    r[1] = (a02 * a21 - a01 * a22) * id_
    r[2] = (a01 * a12 - a02 * a11) * id_
    r[4] = (a12 * a20 - a10 * a22) * id_
    r[5] = (a00 * a22 - a02 * a20) * id_
    r[6] = (a02 * a10 - a00 * a12) * id_
    r[8] = (a10 * a21 - a11 * a20) * id_
    r[9] = (a01 * a20 - a00 * a21) * id_
    r[10] = (a00 * a11 - a01 * a10) * id_
    tx, ty, tz = m[12], m[13], m[14]
    r[12] = -(tx * r[0] + ty * r[4] + tz * r[8])
    r[13] = -(tx * r[1] + ty * r[5] + tz * r[9])
    r[14] = -(tx * r[2] + ty * r[6] + tz * r[10])
    r[15] = 1.0
    return r


def mat_apply(m, v):
    return [v[0] * m[0] + v[1] * m[4] + v[2] * m[8] + m[12],
            v[0] * m[1] + v[1] * m[5] + v[2] * m[9] + m[13],
            v[0] * m[2] + v[1] * m[6] + v[2] * m[10] + m[14]]


def mat_from_quat_pos(q, t):
    x, y, z, w = q[0], q[1], q[2], q[3]
    r = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
         2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
         2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]
    return [r[0], r[3], r[6], 0.0,
            r[1], r[4], r[7], 0.0,
            r[2], r[5], r[8], 0.0,
            t[0], t[1], t[2], 1.0]


def row_to_col(m):
    """D3DX row-vector matrix -> glTF column-major matrix.

    A D3DX row-vector matrix stored row-major has the same memory layout as the
    transposed (column-vector) matrix stored column-major: v_row * M ==
    M^T * v_col, and M^T stored row-major == M stored column-major. So the
    array needs no rearrangement.
    """
    return list(m)


def flip_z_matrix(m):
    """S * M * S with S = diag(1,1,-1); `m` is column-major (glTF layout)."""
    m2 = list(m)
    for r in range(4):
        for c in range(4):
            if (r == 2) ^ (c == 2):
                m2[c * 4 + r] = -m2[c * 4 + r]
    return m2


def mat_to_trs(m):
    """Column-major (glTF layout) 4x4 -> (translation, rotation quat xyzw, scale)."""
    tx, ty, tz = m[12], m[13], m[14]
    # columns are at 0..2, 4..6, 8..10 in column-major layout
    sx = math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]) or 1.0
    sy = math.sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]) or 1.0
    sz = math.sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]) or 1.0
    # R[row][col] = m[col*4+row]
    r00, r10, r20 = m[0] / sx, m[1] / sx, m[2] / sx
    r01, r11, r21 = m[4] / sy, m[5] / sy, m[6] / sy
    r02, r12, r22 = m[8] / sz, m[9] / sz, m[10] / sz
    tr = r00 + r11 + r22
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2.0
        qw = s / 4.0
        qx = (r21 - r12) / s
        qy = (r02 - r20) / s
        qz = (r10 - r01) / s
    elif r00 > r11 and r00 > r22:
        s = math.sqrt(1.0 + r00 - r11 - r22) * 2.0
        qw = (r21 - r12) / s
        qx = s / 4.0
        qy = (r01 + r10) / s
        qz = (r02 + r20) / s
    elif r11 > r22:
        s = math.sqrt(1.0 + r11 - r00 - r22) * 2.0
        qw = (r02 - r20) / s
        qx = (r01 + r10) / s
        qy = s / 4.0
        qz = (r12 + r21) / s
    else:
        s = math.sqrt(1.0 + r22 - r00 - r11) * 2.0
        qw = (r10 - r01) / s
        qx = (r02 + r20) / s
        qy = (r12 + r21) / s
        qz = s / 4.0
    n = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) or 1.0
    return [tx, ty, tz], [qx / n, qy / n, qz / n, qw / n], [sx, sy, sz]


# --------------------------------------------------------------------------
# .X scene extraction
# --------------------------------------------------------------------------

def load_x(arch, name):
    raw = arch.read(name)
    kind, body = xmesh.unpack_any(raw)
    sc = xparse.parse_x(body)
    return kind, sc


def frames_of(sc):
    names, parent, local = [], {}, {}

    def walk(o, p):
        if o['type'] == 'Frame':
            m = IDENT
            for c in o['children']:
                if c['type'] == 'FrameTransformMatrix':
                    m = list(c['data']['matrix'])
            names.append(o['name'])
            parent[o['name']] = p
            local[o['name']] = m
            p = o['name']
        for c in o['children']:
            walk(c, p)

    for r in sc['root']:
        walk(r, None)
    return names, parent, local


def worlds_of(names, parent, local):
    w = {}

    def calc(n):
        if n in w:
            return w[n]
        p = parent.get(n)
        m = mat_mul(local.get(n, IDENT), calc(p) if p else IDENT)
        w[n] = m
        return m

    for n in names:
        calc(n)
    return w


def extract_meshes(sc):
    """Returns list of dicts: name, frame, vertices, normals, uvs, faces, matIndex,
    textures[{filename, faceIndexes}], skin[{node, indices, weights, offset}]."""
    out = []

    def walk(o, frame):
        if o['type'] == 'Frame':
            for c in o['children']:
                walk(c, o['name'])
            return
        if o['type'] == 'Mesh':
            d = o['data']
            m = {
                'name': o['name'] or 'Mesh',
                'frame': frame,
                'vertices': [list(v) for v in d['vertices']],
                'faces': [list(f) for f in d['faces']],
                'normals': None,
                'uvs': None,
                'matIndex': None,
                'materials': [],
                'textures': [],
                'skin': [],
            }
            for c in o['children']:
                t = c['type']
                if t == 'MeshNormals':
                    m['normals'] = [list(n) for n in c['data']['normals']]
                    m['faceNormals'] = c['data'].get('faceNormals')
                elif t == 'MeshTextureCoords':
                    m['uvs'] = [list(uv) for uv in c['data']['textureCoords']]
                elif t == 'MeshMaterialList':
                    ml = c['data']
                    m['matIndex'] = ml.get('faceIndexes')
                    mats = []
                    for mc in c['children']:
                        if mc['type'] == 'Material':
                            md = mc['data']
                            tex = None
                            for tc in mc['children']:
                                if tc['type'] == 'TextureFilename':
                                    tex = tc['data'].get('filename')
                            mats.append({'color': md.get('faceColor', [1, 1, 1, 1]), 'power': md.get('power'),
                                         'texture': tex})
                        elif mc['type'] == 'TextureFilename':
                            mats.append({'color': [1, 1, 1, 1], 'power': None,
                                         'texture': mc['data'].get('filename')})
                    m['materials'] = mats
                elif t == 'SkinWeights':
                    sd = c['data']
                    m['skin'].append({
                        'node': sd.get('transformNodeName'),
                        'indices': sd.get('vertexIndices', []),
                        'weights': sd.get('weights', []),
                        'offset': sd.get('matrixOffset'),
                    })
            out.append(m)
        for c in o['children']:
            walk(c, frame)

    for r in sc['root']:
        walk(r, '')
    return out


# --------------------------------------------------------------------------
# XMD clips
# --------------------------------------------------------------------------

def xmd_sets(arch, name):
    raw = arch.read(name)
    sc = xmdmod.parse_xmd(raw) if hasattr(xmdmod, 'parse_xmd') else xmdmod.parse(raw)
    return sc


def motion_table(arch):
    sp = arch.script_pack()
    for e in sp.entries:
        if e.name.upper() == 'XMD_TABLE.LUA':
            data = lua_data.chunk_to_data(sp.read(e))
            rows = data.get('m_mapXMDTable') or []
            byfile = data.get('m_mapXMDTableByMotionFileName') or []
            return rows, byfile
    return [], []


def motions_for(arch, xname):
    rows, byfile = motion_table(arch)
    up = xname.upper()
    _, _, setkey = (None, None, None)
    import re
    m = re.match(r'^(\d+)(?:_\d+)?_(.+?)\.X$', up)
    unit = None
    if m:
        rest = m.group(2)
        units = set(str(r[0]).upper() for r in rows)
        for u in units:
            if rest.startswith(u) and (unit is None or len(u) > len(unit)):
                unit = u
    out = []
    seen = set()
    if unit:
        for r in rows:
            if str(r[0]).upper() == unit:
                for x in r[2]:
                    k = (str(r[1]), str(x))
                    if k not in seen:
                        seen.add(k)
                        out.append((str(x), str(r[1])))
    for r in byfile:
        if str(r[0]).upper() == up:
            for x in r[2]:
                k = (str(r[1]), str(x))
                if k not in seen:
                    seen.add(k)
                    out.append((str(x), str(r[1])))
    return unit, out


def skeleton_for_xmd(arch, xmdname):
    rows, byfile = motion_table(arch)
    ux = xmdname.upper()
    for r in byfile:
        if any(str(x).upper() == ux for x in r[2]):
            return str(r[0])
    guess = xmdname[:-4] + '.X' if xmdname.upper().endswith('.XMD') else None
    if guess and arch.has(guess):
        return guess
    return None


def set_records(s):
    """Returns (times, records, stride) where records[k] is the list of per-bone
    float tuples for key k (stride 7 or 10)."""
    times = []
    recs = []
    stride = 0
    for k in s['vec20']:
        times.append(k['time'])
        if k['v28']:
            r = [x['floats'] for x in k['v28']]
            stride = 7
        else:
            r = [x['floats'] for x in k['v40']]
            stride = 10
        recs.append(r)
    return times, recs, stride


def sample(times, recs, key_i, bone_i, t):
    """Linear/slerp sample at time t for bone bone_i. returns (quat xyzw, pos xyz)."""
    n = len(times)
    k0 = 0
    while k0 + 1 < n and times[k0 + 1] <= t:
        k0 += 1
    k1 = min(n - 1, k0 + 1)
    a = 0.0
    if n > 1 and times[k1] > times[k0]:
        a = min(1.0, max(0.0, (t - times[k0]) / (times[k1] - times[k0])))
    r0 = recs[k0][bone_i]
    r1 = recs[k1][bone_i]
    q0 = list(r0[0:4])
    q1 = list(r1[0:4])
    dot = q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3]
    if dot < 0:
        q1 = [-x for x in q1]
    q = [q0[i] + (q1[i] - q0[i]) * a for i in range(4)]
    nq = math.sqrt(sum(x * x for x in q)) or 1.0
    q = [x / nq for x in q]
    if len(r0) >= 10:
        p0 = r0[7:10]
        p1 = r1[7:10]
    else:
        p0 = r0[4:7]
        p1 = r1[4:7]
    p = [p0[i] + (p1[i] - p0[i]) * a for i in range(3)]
    return q, p


# --------------------------------------------------------------------------
# GLB builder
# --------------------------------------------------------------------------

class Glb:
    def __init__(self):
        self.bin = bytearray()
        self.buffer_views = []
        self.accessors = []
        self.meshes = []
        self.nodes = []
        self.materials = []
        self.images = []
        self.textures = []
        self.samplers = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]
        self.animations = []
        self.skins = []
        self.material_by_tex = {}

    # ---- binary helpers
    def add_view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        off = len(self.bin)
        self.bin.extend(data)
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target is not None:
            v['target'] = target
        self.buffer_views.append(v)
        return len(self.buffer_views) - 1

    TYPE_N = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
    COMP_FMT = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}

    def add_accessor(self, data, comp, typ, count, target=None, minmax=False, normalized=False):
        view = self.add_view(data, target)
        acc = {'bufferView': view, 'componentType': comp, 'count': count, 'type': typ}
        if normalized:
            acc['normalized'] = True
        if minmax:
            n = Glb.TYPE_N[typ]
            fmt = Glb.COMP_FMT[comp]
            size = struct.calcsize(fmt)
            stride = size * n
            vals = []
            for i in range(count):
                vals.append(struct.unpack_from('<' + fmt * n, data, i * stride))
            acc['min'] = [min(v[j] for v in vals) for j in range(n)]
            acc['max'] = [max(v[j] for v in vals) for j in range(n)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def f32_accessor(self, flat, typ, target=None, minmax=False):
        n = Glb.TYPE_N[typ]
        cnt = len(flat) // n
        data = struct.pack('<%df' % len(flat), *flat)
        return self.add_accessor(data, 5126, typ, cnt, target=target, minmax=minmax)

    def u32_accessor(self, ints, typ='SCALAR'):
        data = struct.pack('<%dI' % len(ints), *ints)
        return self.add_accessor(data, 5125, typ, len(ints))

    def u16_accessor(self, ints, typ='SCALAR'):
        data = struct.pack('<%dH' % len(ints), *ints)
        return self.add_accessor(data, 5123, typ, len(ints))

    def u8v4_accessor(self, flat):
        data = bytes(flat)
        return self.add_accessor(data, 5121, 'VEC4', len(flat) // 4, normalized=True)

    def f32v4_accessor(self, flat):
        data = struct.pack('<%df' % len(flat), *flat)
        return self.add_accessor(data, 5126, 'VEC4', len(flat) // 4)

    # ---- images/materials
    def material_for_texture(self, arch, texname, color=(1, 1, 1, 1)):
        key = (texname or '').upper()
        if key in self.material_by_tex:
            return self.material_by_tex[key]
        mat = {
            'name': texname or 'material',
            'pbrMetallicRoughness': {
                'baseColorFactor': [color[0], color[1], color[2], 1.0],
                'metallicFactor': 0.05,
                'roughnessFactor': 0.8,
            },
            'doubleSided': True,
        }
        if texname and arch.has(texname):
            try:
                blob = arch.read(texname)
                low = texname.lower()
                if low.endswith('.png'):
                    mime = 'image/png'
                elif low.endswith('.dds'):
                    # glTF does not support DDS (DXT); transcode the first mip to PNG
                    blob = dds_first_mip_to_png(blob)
                    mime = 'image/png' if blob is not None else None
                else:
                    mime = None
                if blob is not None:
                    view = self.add_view(blob)
                    self.images.append({'bufferView': view, 'mimeType': mime, 'name': texname})
                    self.textures.append({'source': len(self.images) - 1, 'sampler': 0})
                    mat['pbrMetallicRoughness']['baseColorTexture'] = {'index': len(self.textures) - 1}
                    mat['pbrMetallicRoughness']['baseColorFactor'] = [1.0, 1.0, 1.0, 1.0]
            except Exception as exc:  # texture is optional
                print('warning: texture %s: %s' % (texname, exc), file=sys.stderr)
        self.materials.append(mat)
        self.material_by_tex[key] = len(self.materials) - 1
        return self.material_by_tex[key]


# --------------------------------------------------------------------------
# DDS -> PNG (first mip, DXT1/3/5 + raw BGRA/RGBA)
# --------------------------------------------------------------------------

def _rgb565(c):
    r = (c >> 11) & 0x1F
    g = (c >> 5) & 0x3F
    b = c & 0x1F
    return ((r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2))


def dds_first_mip_rgba(blob):
    if len(blob) < 128 or blob[:4] != b'DDS ':
        return None
    height, width = struct.unpack_from('<II', blob, 12)
    fourcc = blob[84:88].decode('latin1')
    data = bytearray(width * height * 4)
    if fourcc == 'DXT1':
        stride = width * 4
        sp = 128
        for by in range((height + 3) // 4):
            for bx in range((width + 3) // 4):
                c0, c1, bits = struct.unpack_from('<HHI', blob, sp)
                sp += 8
                p0 = _rgb565(c0)
                p1 = _rgb565(c1)
                if c0 > c1:
                    pal = [p0, p1,
                           tuple((2 * p0[i] + p1[i]) // 3 for i in range(3)),
                           tuple((p0[i] + 2 * p1[i]) // 3 for i in range(3))]
                    pal_a = [255, 255, 255, 255]
                else:
                    pal = [p0, p1, tuple((p0[i] + p1[i]) // 2 for i in range(3)), (0, 0, 0)]
                    pal_a = [255, 255, 255, 0]
                for y in range(4):
                    py = by * 4 + y
                    if py >= height:
                        continue
                    for x in range(4):
                        px = bx * 4 + x
                        if px >= width:
                            continue
                        idx = (bits >> (2 * (y * 4 + x))) & 3
                        o = py * stride + px * 4
                        r, g, b = pal[idx]
                        data[o:o + 4] = bytes((r, g, b, pal_a[idx]))
    elif fourcc in ('DXT3', 'DXT5'):
        stride = width * 4
        sp = 128
        for by in range((height + 3) // 4):
            for bx in range((width + 3) // 4):
                blk = blob[sp:sp + 16]
                sp += 16
                if fourcc == 'DXT5':
                    a0, a1 = blk[0], blk[1]
                    abits = int.from_bytes(blk[2:8], 'little')
                    alpha = [0] * 8
                    alpha[0], alpha[1] = a0, a1
                    if a0 > a1:
                        for k in range(1, 7):
                            alpha[1 + k] = ((7 - k) * a0 + k * a1) // 7
                    else:
                        for k in range(1, 5):
                            alpha[1 + k] = ((5 - k) * a0 + k * a1) // 5
                        alpha[6], alpha[7] = 0, 255
                    color_off = 8
                else:
                    abits = int.from_bytes(blk[0:8], 'little')
                    color_off = 8
                c0, c1, bits = struct.unpack_from('<HHI', blk, color_off)
                p0 = _rgb565(c0)
                p1 = _rgb565(c1)
                pal = [p0, p1,
                       tuple((2 * p0[i] + p1[i]) // 3 for i in range(3)),
                       tuple((p0[i] + 2 * p1[i]) // 3 for i in range(3))]
                for y in range(4):
                    py = by * 4 + y
                    if py >= height:
                        continue
                    for x in range(4):
                        px = bx * 4 + x
                        if px >= width:
                            continue
                        pi = y * 4 + x
                        idx = (bits >> (2 * pi)) & 3
                        if fourcc == 'DXT5':
                            a = alpha[(abits >> (3 * pi)) & 7]
                        else:
                            a = ((abits >> (4 * pi)) & 0xF) * 17
                        o = py * stride + px * 4
                        r, g, b = pal[idx]
                        data[o:o + 4] = bytes((r, g, b, a))
    else:
        return None
    return width, height, bytes(data)


def dds_first_mip_to_png(blob):
    """Decode DXT1/3/5 first mip and encode a minimal PNG (zlib via stdlib)."""
    res = dds_first_mip_rgba(blob)
    if res is None:
        return None
    width, height, rgba = res
    import zlib

    def chunk(tag, payload):
        return struct.pack('>I', len(payload)) + tag + payload + struct.pack('>I', zlib.crc32(tag + payload) & 0xFFFFFFFF)

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(rgba[y * stride:(y + 1) * stride])
    ihdr = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    out = b'\x89PNG\r\n\x1a\n'
    out += chunk(b'IHDR', ihdr)
    out += chunk(b'IDAT', zlib.compress(bytes(raw), 6))
    out += chunk(b'IEND', b'')
    return out


# --------------------------------------------------------------------------
# Scene -> glTF
# --------------------------------------------------------------------------

def flip_z(v):
    return [v[0], v[1], -v[2]]


def build_gltf(arch, part_names, xmd_name=None, set_name=None, skeleton_name=None, flip=True):
    """Build a GLB bytes object for one or more .X parts (+ optional .XMD clip).

    `part_names` may be a single name or a list; sibling parts of one character
    set share the skeleton frames and are merged into one scene with one joint
    hierarchy and one skin per skinned mesh.
    """
    if isinstance(part_names, str):
        part_names = [part_names]
    part_names = list(part_names)
    if not part_names:
        raise ValueError('no part names')

    # Load all parts; union their frame hierarchies with the skeleton's.
    part_scenes = []
    for pn in part_names:
        kind, sc = load_x(arch, pn)
        names, parent, local = frames_of(sc)
        part_scenes.append({'name': pn, 'scene': sc, 'names': names, 'parent': parent, 'local': local,
                            'bind_world': worlds_of(names, parent, local)})

    # Skeleton: with an XMD use the companion MOTION_*.X (all bones present);
    # otherwise build a union of the parts' own frames.
    skel_scene = None
    skel_source = part_names[0]
    if xmd_name:
        cand = skeleton_name or skeleton_for_xmd(arch, xmd_name)
        if cand and arch.has(cand):
            skel_source = cand
            skel_scene = part_scenes[0]['scene'] if cand.upper() == part_names[0].upper() else load_x(arch, cand)[1]
    if skeleton_name and arch.has(skeleton_name) and (skel_scene is None):
        skel_source = skeleton_name
        skel_scene = load_x(arch, skeleton_name)[1]

    union_names = []
    union_parent = {}
    union_local = {}
    if skel_scene is not None:
        s_names, s_parent, s_local = frames_of(skel_scene)
        for n in s_names:
            if n not in union_parent:
                union_names.append(n)
                union_parent[n] = s_parent.get(n)
                union_local[n] = s_local.get(n, IDENT)
    for ps in part_scenes:
        for n in ps['names']:
            if n not in union_parent:
                union_names.append(n)
                union_parent[n] = ps['parent'].get(n)
                union_local[n] = ps['local'].get(n, IDENT)
    # A part frame's parent may itself only exist in that part; union_parent holds
    # the name so worlds_of resolves through the union.
    union_world = worlds_of(union_names, union_parent, union_local)

    def bind_world_of(n):
        for ps in part_scenes:
            if n in ps['bind_world']:
                return ps['bind_world'][n]
        return union_world.get(n, IDENT)

    total_meshes = 0
    part_meshes = []
    for ps in part_scenes:
        ms = extract_meshes(ps['scene'])
        part_meshes.append(ms)
        total_meshes += len(ms)

    glb = Glb()
    nodes = []
    scene_roots = []

    # Joints: when an animation/skeleton .X is present use exactly its frames
    # (that is the bone list the XMD key records are ordered by); otherwise the
    # union of all part frames.
    if skel_scene is not None:
        joint_order = [n for n in union_names if n in set(s_names)]
    else:
        joint_order = list(union_names)
    joint_index = {n: i for i, n in enumerate(joint_order)}
    joint_base = total_meshes
    # Names the XMD records are ordered by (lexicographic sort of the skeleton).
    anim_bones = sorted(s_names) if skel_scene is not None else sorted(joint_order)

    def joint_node_of(jn):
        return joint_base + joint_index[jn]

    # Joint nodes: parent-local TRS derived from the flipped local matrix.
    joint_nodes = []
    for n in joint_order:
        loc_row = union_local.get(n, IDENT)
        loc_col = row_to_col(loc_row)
        if flip:
            loc_col = flip_z_matrix(loc_col)
        t, q, sc_ = mat_to_trs(loc_col)
        node = {'name': n}
        if any(abs(x) > 1e-7 for x in t):
            node['translation'] = t
        if abs(q[3] - 1.0) > 1e-7 or any(abs(q[i]) > 1e-7 for i in range(3)):
            node['rotation'] = q
        if any(abs(x - 1.0) > 1e-6 for x in sc_):
            node['scale'] = sc_
        joint_nodes.append(node)

    total_prims = 0
    mesh_meta = []  # (node_index, mesh_dict, part_scene)
    for pi, ps in enumerate(part_scenes):
        meshes_out = part_meshes[pi]
        bw = ps['bind_world']
        for mi, m in enumerate(meshes_out):
            V = m['vertices']
            skinned = bool(m['skin'])
            if skinned:
                # Vertices stay in mesh-local space; the glTF skin does the work:
                #   glTF: p = W_bone_anim * IBM * v_local
                #   D3DX: p = v_local * matrixOffset * W_bone_anim  (row-vector)
                out_v = [list(v) for v in V]
            else:
                fw = bw.get(m['frame'], union_world.get(m['frame'], IDENT))
                out_v = [mat_apply(fw, v) for v in V]
            if flip:
                pos_flat = []
                for v in out_v:
                    pos_flat.extend((v[0], v[1], -v[2]))
            else:
                pos_flat = [c for v in out_v for c in v]

            faces = m['faces']
            mat_idx = m['matIndex']
            materials = m['materials'] or [{'color': [1, 1, 1, 1], 'power': None, 'texture': None}]

            def tri_mat(fi):
                if mat_idx and fi < len(mat_idx):
                    return mat_idx[fi]
                return 0

            joints_flat = None
            weights_flat = None
            if skinned:
                nverts = len(V)
                per_v = [[] for _ in range(nverts)]
                for sw in m['skin']:
                    jn = sw['node']
                    if jn not in joint_index:
                        continue
                    gnode = joint_index[jn]
                    for i, vi in enumerate(sw['indices']):
                        if 0 <= vi < nverts:
                            per_v[vi].append((gnode, sw['weights'][i]))
                joints_flat = [0] * (nverts * 4)
                weights_flat = [0.0] * (nverts * 4)
                for vi, lst in enumerate(per_v):
                    lst.sort(key=lambda x: -x[1])
                    lst = lst[:4]
                    tot = sum(w for _, w in lst) or 1.0
                    for k, (gn, w) in enumerate(lst):
                        joints_flat[vi * 4 + k] = gn
                        weights_flat[vi * 4 + k] = w / tot

            buckets = {}
            for fi, f in enumerate(faces):
                mi_ = tri_mat(fi)
                if mi_ >= len(materials):
                    mi_ = 0
                b = buckets.setdefault(mi_, [])
                for k in range(1, len(f) - 1):
                    tri = [f[0], f[k], f[k + 1]]
                    if flip:
                        tri = [tri[0], tri[2], tri[1]]
                    b.append(tri)

            prims = []
            for mi_, tris in buckets.items():
                if not tris:
                    continue
                if skinned:
                    used = list(range(len(V)))
                else:
                    used = sorted(set(i for t in tris for i in t))
                remap = {old: new for new, old in enumerate(used)}
                p_flat = []
                for old in used:
                    p_flat.extend(pos_flat[old * 3:old * 3 + 3])
                nrm_acc = None
                normals = m.get('normals')
                if normals and len(normals) == len(V):
                    if skinned:
                        n_flat = []
                        for old in used:
                            n = normals[old]
                            if flip:
                                n_flat.extend((n[0], n[1], -n[2]))
                            else:
                                n_flat.extend((n[0], n[1], n[2]))
                        nrm_acc = glb.f32_accessor(n_flat, 'VEC3')
                    else:
                        fw = bw.get(m['frame'], IDENT)
                        n_flat = []
                        for old in used:
                            n = normals[old]
                            nx = n[0] * fw[0] + n[1] * fw[4] + n[2] * fw[8]
                            ny = n[0] * fw[1] + n[1] * fw[5] + n[2] * fw[9]
                            nz = n[0] * fw[2] + n[1] * fw[6] + n[2] * fw[10]
                            ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                            nx, ny, nz = nx / ln, ny / ln, nz / ln
                            if flip:
                                nz = -nz
                            n_flat.extend((nx, ny, nz))
                        nrm_acc = glb.f32_accessor(n_flat, 'VEC3')
                uv_acc = None
                if m['uvs'] and len(m['uvs']) == len(V):
                    uv_flat = []
                    for old in used:
                        uv = m['uvs'][old]
                        uv_flat.extend((uv[0], 1.0 - uv[1]))
                    uv_acc = glb.f32_accessor(uv_flat, 'VEC2')
                idx_flat = []
                for t in tris:
                    idx_flat.extend((remap[t[0]], remap[t[1]], remap[t[2]]))
                if len(used) > 65535:
                    idx_acc = glb.u32_accessor(idx_flat)
                else:
                    idx_acc = glb.u16_accessor(idx_flat)
                pos_acc = glb.f32_accessor(p_flat, 'VEC3', target=34962, minmax=True)
                attrs = {'POSITION': pos_acc}
                if nrm_acc is not None:
                    attrs['NORMAL'] = nrm_acc
                if uv_acc is not None:
                    attrs['TEXCOORD_0'] = uv_acc
                if skinned and joints_flat is not None and len(used) == len(V):
                    attrs['JOINTS_0'] = glb.u8v4_accessor(joints_flat)
                    attrs['WEIGHTS_0'] = glb.f32v4_accessor(weights_flat)
                matdef = materials[mi_] if mi_ < len(materials) else materials[0]
                gmat = glb.material_for_texture(arch, matdef.get('texture'), matdef.get('color', [1, 1, 1, 1]))
                prims.append({'attributes': attrs, 'indices': idx_acc, 'material': gmat, 'mode': 4})

            if not prims:
                continue
            glb.meshes.append({'name': m['name'], 'primitives': prims})
            mesh_node = {'name': (ps['name'] if len(part_scenes) > 1 else '') + ('/' if len(part_scenes) > 1 else '') + m['name'], 'mesh': len(glb.meshes) - 1}
            nodes.append(mesh_node)
            scene_roots.append(len(nodes) - 1)
            mesh_meta.append({'node': len(nodes) - 1, 'mesh': m, 'part': ps})
            total_prims += len(prims)

    # Pad nodes so index math matches (in case some mesh emitted no primitives).
    gltf_nodes_prefix = len(nodes)
    # joint_base was computed from total_meshes; if fewer nodes were emitted the
    # difference is normal (unused meshes are dropped). Joints are appended here.
    joint_base = len(nodes)

    for jn in joint_nodes:
        nodes.append(jn)
    for idx, n in enumerate(joint_order):
        p = union_parent.get(n)
        if p is not None and p in joint_index:
            pi = joint_base + joint_index[p]
            nodes[pi].setdefault('children', []).append(joint_base + idx)
        else:
            scene_roots.append(joint_base + idx)

    gltf = {
        'asset': {'version': '2.0', 'generator': 'closers-xglb'},
        'scene': 0,
        'scenes': [{'nodes': scene_roots, 'name': '+'.join(part_names)}],
        'nodes': nodes,
        'meshes': glb.meshes,
        'materials': glb.materials,
        'accessors': glb.accessors,
        'bufferViews': glb.buffer_views,
        'buffers': [{'byteLength': 0}],
    }
    if glb.textures:
        gltf['textures'] = glb.textures
        gltf['images'] = glb.images
        gltf['samplers'] = glb.samplers
    if not glb.materials:
        gltf['materials'] = [{'name': 'default', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1]}}]

    # ---- skins: one per skinned mesh (inverse bind = that mesh's matrixOffset)
    if joint_order:
        gltf['skins'] = []
        for meta in mesh_meta:
            m = meta['mesh']
            if not m['skin']:
                continue
            offset_by_node = {}
            for sw in m['skin']:
                if sw['node'] and sw['node'] not in offset_by_node:
                    offset_by_node[sw['node']] = sw['offset'] or IDENT
            ibm = []
            for n in joint_order:
                off = offset_by_node.get(n)
                if off is not None:
                    col = row_to_col(list(off))
                else:
                    col = IDENT_COL
                if flip:
                    col = flip_z_matrix(col)
                ibm.extend(col)
            ibm_view = glb.add_view(struct.pack('<%df' % len(ibm), *ibm))
            glb.accessors.append({'bufferView': ibm_view, 'componentType': 5126,
                                  'count': len(joint_order), 'type': 'MAT4'})
            ibm_idx = len(glb.accessors) - 1
            skin = {'joints': [joint_base + i for i in range(len(joint_order))],
                    'inverseBindMatrices': ibm_idx,
                    'skeleton': joint_base + joint_index[joint_order[0]]}
            gltf['skins'].append(skin)
            nodes[meta['node']]['skin'] = len(gltf['skins']) - 1

    # ---- animation
    if xmd_name:
        scx = xmd_sets(arch, xmd_name)
        sets = scx.get('sets') or []
        if not sets:
            raise SystemExit('no animation sets in %s' % xmd_name)
        s = None
        if set_name:
            for cand in sets:
                if cand['name_a'] == set_name or cand['name_b'] == set_name:
                    s = cand
                    break
            if s is None:
                raise SystemExit('set %r not found in %s' % (set_name, xmd_name))
        else:
            for cand in sets:
                if cand['name_a'] == '_DEFAULT':
                    continue
                s = cand
                break
            s = s or sets[0]
        times, recs, stride = set_records(s)
        nb = len(recs[0]) if recs else 0
        sorted_bones = anim_bones
        channels = []
        samplers = []
        driven = []
        for i, bn in enumerate(sorted_bones[:nb]):
            if bn in joint_index:
                driven.append((i, joint_index[bn]))
        t_acc = glb.f32_accessor(times, 'SCALAR', minmax=True)
        for rec_i, ji in driven:
            t_list = []
            r_list = []
            for k in range(len(times)):
                r = recs[k][rec_i]
                q = r[0:4]
                p = r[7:10] if len(r) >= 10 else r[4:7]
                col_local = mat_from_quat_pos(q, p)
                col = row_to_col(col_local)
                if flip:
                    col = flip_z_matrix(col)
                t, qq, sc_ = mat_to_trs(col)
                t_list.append(t)
                r_list.append(qq)
            t_flat = [c for v in t_list for c in v]
            r_flat = [c for v in r_list for c in v]
            t_accessor = glb.f32_accessor(t_flat, 'VEC3')
            r_accessor = glb.f32_accessor(r_flat, 'VEC4')
            samplers.append({'input': t_acc, 'output': t_accessor, 'interpolation': 'LINEAR'})
            channels.append({'sampler': len(samplers) - 1, 'target': {'node': joint_base + ji, 'path': 'translation'}})
            samplers.append({'input': t_acc, 'output': r_accessor, 'interpolation': 'LINEAR'})
            channels.append({'sampler': len(samplers) - 1, 'target': {'node': joint_base + ji, 'path': 'rotation'}})
        glb.animations.append({'name': s['name_a'], 'channels': channels, 'samplers': samplers})
        gltf['animations'] = glb.animations

    # finalize buffers and accessors
    while len(glb.bin) % 4:
        glb.bin.append(0)
    gltf['buffers'][0]['byteLength'] = len(glb.bin)
    gltf['accessors'] = glb.accessors
    gltf['bufferViews'] = glb.buffer_views

    json_bytes = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    while len(json_bytes) % 4:
        json_bytes += b' '
    bin_bytes = bytes(glb.bin)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    out = bytearray()
    out += struct.pack('<III', 0x46546C67, 2, total)
    out += struct.pack('<II', len(json_bytes), 0x4E4F534A)
    out += json_bytes
    out += struct.pack('<II', len(bin_bytes), 0x004E4942)
    out += bin_bytes
    return bytes(out)


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    arch = Archive()
    if argv[1] == '--list-motions':
        if len(argv) < 3:
            print('usage: xglb.py --list-motions <PART.X>')
            return 2
        unit, motions = motions_for(arch, argv[2])
        print('unit:', unit)
        for xmd, state in motions:
            print('  %-12s %s' % (state, xmd))
        return 0
    if len(argv) < 3:
        print('usage: xglb.py OUT.glb <PART.X> [MOTION.XMD [SET]] [--skeleton MOTION.X] [--merge PART2.X[,PART3.X...]]')
        return 2
    out_path = argv[1]
    part = argv[2]
    rest = argv[3:]
    xmd = None
    setn = None
    skel = None
    parts = [part]
    i = 0
    while i < len(rest):
        if rest[i] == '--skeleton' and i + 1 < len(rest):
            skel = rest[i + 1]
            i += 2
            continue
        if rest[i] == '--merge' and i + 1 < len(rest):
            for extra in rest[i + 1].split(','):
                extra = extra.strip()
                if extra and extra not in parts:
                    parts.append(extra)
            i += 2
            continue
        if xmd is None:
            xmd = rest[i]
        elif setn is None:
            setn = rest[i]
        i += 1
    data = build_gltf(arch, parts, xmd, setn, skel)
    with open(out_path, 'wb') as fh:
        fh.write(data)
    print('wrote %s (%d bytes, %d parts)' % (out_path, len(data), len(parts)))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
