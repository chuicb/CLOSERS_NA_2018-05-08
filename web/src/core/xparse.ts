// DirectX .x token stream parser (binary + text) — port of tools/xparse.py.
// Produces a scene tree of DataObjects: { type, name, data, children }.

export type TokKind =
  | 'NAME' | 'STRING' | 'INTEGER' | 'GUID' | 'INTEGER_LIST' | 'FLOAT_LIST'
  | 'OBRACE' | 'CBRACE' | 'OPAREN' | 'CPAREN' | 'OBRACKET' | 'CBRACKET'
  | 'OANGLE' | 'CANGLE' | 'DOT' | 'COMMA' | 'SEMICOLON' | 'TEMPLATE'
  | 'WORD' | 'DWORD' | 'FLOAT' | 'DOUBLE' | 'CHAR' | 'UCHAR' | 'SHORT'
  | 'USHORT' | 'VOID' | 'LONG' | 'ULONG' | 'UNICODE' | 'ARRAY' | 'BRACKET' | 'UUID';

export type Tok = [TokKind, unknown];

const TOK: Record<number, TokKind> = {
  1: 'NAME', 2: 'STRING', 3: 'INTEGER', 5: 'GUID', 6: 'INTEGER_LIST',
  7: 'FLOAT_LIST', 10: 'OBRACE', 11: 'CBRACE', 12: 'OPAREN',
  13: 'CPAREN', 14: 'OBRACKET', 15: 'CBRACKET', 16: 'OANGLE', 17: 'CANGLE',
  18: 'DOT', 19: 'COMMA', 20: 'SEMICOLON', 31: 'TEMPLATE',
  40: 'WORD', 41: 'DWORD', 42: 'FLOAT', 43: 'DOUBLE', 44: 'CHAR',
  45: 'UCHAR', 46: 'SHORT', 47: 'USHORT', 48: 'VOID', 49: 'LONG',
  50: 'ULONG', 51: 'UNICODE', 52: 'ARRAY',
};

export class XParseError extends Error {}

const dv = new DataView(new ArrayBuffer(8));

function readU32(raw: Uint8Array, pos: number): number {
  return (raw[pos] | (raw[pos + 1] << 8) | (raw[pos + 2] << 16) | (raw[pos + 3] << 24)) >>> 0;
}
function readI32(raw: Uint8Array, pos: number): number {
  return raw[pos] | (raw[pos + 1] << 8) | (raw[pos + 2] << 16) | (raw[pos + 3] << 24);
}
function readF32(raw: Uint8Array, pos: number): number {
  dv.setUint8(0, raw[pos]); dv.setUint8(1, raw[pos + 1]); dv.setUint8(2, raw[pos + 2]); dv.setUint8(3, raw[pos + 3]);
  return dv.getFloat32(0, true);
}

const latin1 = new TextDecoder('latin1');

export function tokenizeBin(raw: Uint8Array): Tok[] {
  let pos = 0;
  const n = raw.length;
  const toks: Tok[] = [];
  while (pos + 2 <= n) {
    const t = raw[pos] | (raw[pos + 1] << 8);
    pos += 2;
    const k = TOK[t];
    if (k === undefined) throw new XParseError('unknown token ' + t + ' at ' + (pos - 2));
    if (k === 'NAME' || k === 'STRING') {
      const ln = readU32(raw, pos);
      pos += 4;
      if (pos + ln > n) throw new XParseError('truncated string at ' + pos);
      toks.push([k, latin1.decode(raw.subarray(pos, pos + ln))]);
      pos += ln;
    } else if (k === 'INTEGER') {
      toks.push([k, readI32(raw, pos)]);
      pos += 4;
    } else if (k === 'GUID') {
      let h = '';
      for (let i = 0; i < 16; i++) h += raw[pos + i].toString(16).padStart(2, '0');
      toks.push([k, h]);
      pos += 16;
    } else if (k === 'INTEGER_LIST') {
      const cnt = readU32(raw, pos);
      pos += 4;
      if (pos + 4 * cnt > n) throw new XParseError('truncated int list at ' + pos);
      const arr = new Array<number>(cnt);
      for (let i = 0; i < cnt; i++) arr[i] = readI32(raw, pos + 4 * i);
      toks.push([k, arr]);
      pos += 4 * cnt;
    } else if (k === 'FLOAT_LIST') {
      const cnt = readU32(raw, pos);
      pos += 4;
      if (pos + 4 * cnt > n) throw new XParseError('truncated float list at ' + pos);
      const arr = new Array<number>(cnt);
      for (let i = 0; i < cnt; i++) arr[i] = readF32(raw, pos + 4 * i);
      toks.push([k, arr]);
      pos += 4 * cnt;
    } else {
      toks.push([k, null]);
    }
  }
  return toks;
}

const TOKRE = /\s*(?:(\/\/[^\n]*\n)|(0x[0-9a-fA-F]+)|(-?\d+\.?\d*(?:[eE][+-]?\d+)?)|(<[^>]*>)|("(?:[^"\\]|\\.)*")|([A-Za-z_]\w*)|(.))/g;

export function tokenizeText(s: string): Tok[] {
  const out: Tok[] = [];
  let m: RegExpExecArray | null;
  TOKRE.lastIndex = 0;
  const punct: Record<string, TokKind> = {
    '{': 'OBRACE', '}': 'CBRACE', '[': 'OBRACKET', ']': 'CBRACKET',
    '(': 'OPAREN', ')': 'CPAREN', ';': 'SEMICOLON',
    ',': 'COMMA', '.': 'DOT', '<': 'OANGLE', '>': 'CANGLE',
  };
  while ((m = TOKRE.exec(s)) !== null) {
    if (m[0].length === 0) { TOKRE.lastIndex++; continue; }
    if (m[1]) continue;
    if (m[2]) out.push(['INTEGER', parseInt(m[2], 16)]);
    else if (m[3]) {
      const t = m[3];
      out.push(/[.eE]/.test(t) ? ['FLOAT', parseFloat(t)] : ['INTEGER', parseInt(t, 10)]);
    } else if (m[4]) out.push(['GUID', m[4].slice(1, -1).replace(/-/g, '')]);
    else if (m[5]) out.push(['STRING', m[5].slice(1, -1)]);
    else if (m[6]) out.push(['NAME', m[6]]);
    else if (m[7]) {
      const c = m[7];
      if (punct[c]) out.push([punct[c], null]);
    }
  }
  return out;
}

export interface DataObject {
  type: string;
  name: string | null;
  data: unknown;
  children: DataObject[];
}

export interface ParsedX {
  format: 'bin' | 'txt';
  templates: string[];
  root: DataObject[];
}

function facesFrom(dwords: number[], start = 0, count: number | null = null): number[][] {
  const faces: number[][] = [];
  let k = start;
  while (k < dwords.length && (count === null || faces.length < count)) {
    const cnt = dwords[k];
    if (cnt <= 0 || cnt > 64) break;
    faces.push(dwords.slice(k + 1, k + 1 + cnt));
    k += 1 + cnt;
  }
  return faces;
}

export function decodeBody(typeName: string, values: Tok[]): unknown {
  const dw: number[] = [];
  const fl: number[] = [];
  const strs: string[] = [];
  for (const [k, v] of values) {
    if (k === 'INTEGER_LIST') for (const x of v as number[]) dw.push(x);
    else if (k === 'INTEGER') dw.push(v as number);
    else if (k === 'FLOAT_LIST') for (const x of v as number[]) fl.push(x);
    else if (k === 'FLOAT') fl.push(v as number);
  }
  for (const [k, v] of values) if (k === 'STRING') strs.push(v as string);

  if (typeName === 'Mesh') {
    if (dw.length >= 2) {
      const nV = dw[0], nF = dw[1];
      const vertices: number[][] = [];
      for (let k = 0; k < Math.min(fl.length, nV * 3); k += 3) vertices.push(fl.slice(k, k + 3));
      return { nVertices: nV, vertices, nFaces: nF, faces: facesFrom(dw, 2, nF) };
    }
  }
  if (typeName === 'MeshNormals') {
    if (dw.length >= 2) {
      const nN = dw[0], nFN = dw[1];
      const normals: number[][] = [];
      for (let k = 0; k < Math.min(fl.length, nN * 3); k += 3) normals.push(fl.slice(k, k + 3));
      return { nNormals: nN, normals, nFaceNormals: nFN, faceNormals: facesFrom(dw, 2, nFN) };
    }
  }
  if (typeName === 'MeshTextureCoords') {
    if (dw.length) {
      const cnt = dw[0];
      const textureCoords: number[][] = [];
      for (let k = 0; k < Math.min(fl.length, cnt * 2); k += 2) textureCoords.push(fl.slice(k, k + 2));
      return { nTextureCoords: cnt, textureCoords };
    }
  }
  if (typeName === 'MeshMaterialList') {
    if (dw.length >= 2) {
      return { nMaterials: dw[0], nFaceIndexes: dw[1], faceIndexes: dw.slice(2, 2 + dw[1]) };
    }
  }
  if (typeName === 'Material') {
    if (fl.length) {
      return {
        faceColor: fl.slice(0, 4),
        power: fl.length > 4 ? fl[4] : null,
        specularColor: fl.slice(5, 8),
        emissiveColor: fl.slice(8, 11),
      };
    }
  }
  if (typeName === 'FrameTransformMatrix' || typeName === 'Matrix4x4' || typeName === 'Matrix44') {
    if (fl.length) return { matrix: fl.slice(0, 16) };
  }
  if (typeName === 'TextureFilename') {
    if (strs.length) return { filename: strs[0] };
  }
  if (typeName === 'XSkinMeshHeader') {
    if (dw.length) return { values: dw.slice(0, 3) };
  }
  if (typeName === 'SkinWeights') {
    // The binary template stores the trailing `Matrix4x4 matrixOffset` as 16
    // floats appended to the weights float list (nWeights + 16 entries).
    const d: Record<string, unknown> = {};
    if (strs.length) d.transformNodeName = strs[0];
    if (dw.length) {
      const n = dw[0];
      d.nWeights = n;
      d.vertexIndices = dw.slice(1, 1 + n);
      d.weights = fl.slice(0, n);
      if (fl.length >= n + 16) d.matrixOffset = fl.slice(n, n + 16);
      else if (fl.length > n) d.matrixOffset = fl.slice(n);
    }
    return d;
  }
  if (typeName === 'AnimationKey') {
    return { keyType: dw.length ? dw[0] : null, nKeys: dw.length > 1 ? dw[1] : null, rawInts: dw, rawFloats: fl };
  }
  if (typeName === 'AnimationSet' || typeName === 'Animation') {
    return { strings: strs, ints: dw, floats: fl };
  }
  if (typeName === 'Header') {
    return { ints: dw, floats: fl };
  }
  return { ints: dw, floats: fl, strings: strs };
}

export function parseTokens(toks: Tok[]): [string[], DataObject[]] {
  let i = 0;
  const n = toks.length;
  const templates: string[] = [];
  const roots: DataObject[] = [];

  function skipBraced(): void {
    let depth = 1;
    while (i < n && depth) {
      const k = toks[i][0];
      if (k === 'OBRACE') depth++;
      else if (k === 'CBRACE') depth--;
      i++;
    }
  }

  function parseBody(): [Tok[], DataObject[]] {
    const values: Tok[] = [];
    const children: DataObject[] = [];
    while (i < n) {
      const [k, v] = toks[i];
      if (k === 'CBRACE') {
        i++;
        return [values, children];
      }
      if (k === 'NAME') {
        const typeName = v as string;
        i++;
        let oname: string | null = null;
        if (i < n && toks[i][0] === 'NAME' && i + 1 < n && (toks[i + 1][0] === 'OBRACE' || toks[i + 1][0] === 'NAME')) {
          oname = toks[i][1] as string;
          i++;
        }
        if (i < n && toks[i][0] === 'OBRACE') {
          i++;
          const [bv, bc] = parseBody();
          children.push({ type: typeName, name: oname, data: decodeBody(typeName, bv), children: bc });
        } else {
          values.push([k, v]);
        }
      } else if (k === 'OBRACKET' || k === 'OPAREN' || k === 'OANGLE') {
        const close: TokKind = k === 'OBRACKET' ? 'CBRACKET' : k === 'OPAREN' ? 'CPAREN' : 'CANGLE';
        let depth = 1;
        i++;
        const inner: Tok[] = [];
        while (i < n && depth) {
          const kk = toks[i][0];
          if (kk === k) depth++;
          else if (kk === close) {
            depth--;
            if (depth === 0) { i++; break; }
          } else {
            inner.push(toks[i]);
          }
          i++;
        }
        values.push(['BRACKET', inner]);
      } else if (k === 'SEMICOLON' || k === 'COMMA' || k === 'DOT') {
        i++;
      } else if (k === 'FLOAT_LIST' || k === 'INTEGER_LIST' || k === 'STRING' || k === 'INTEGER' || k === 'FLOAT' || k === 'WORD' || k === 'DWORD') {
        values.push([k, v]);
        i++;
      } else {
        i++;
      }
    }
    return [values, children];
  }

  while (i < n) {
    const [k, v] = toks[i];
    if (k === 'TEMPLATE') {
      i++;
      const name = i < n && toks[i][0] === 'NAME' ? (toks[i][1] as string) : '?';
      i++;
      if (i < n && toks[i][0] === 'OBRACE') {
        i++;
        skipBraced();
      }
      templates.push(name);
    } else if (k === 'NAME') {
      const typeName = v as string;
      i++;
      let oname: string | null = null;
      if (i < n && toks[i][0] === 'NAME') {
        oname = toks[i][1] as string;
        i++;
      }
      if (i < n && toks[i][0] === 'OBRACE') {
        i++;
        const [vals, ch] = parseBody();
        roots.push({ type: typeName, name: oname, data: decodeBody(typeName, vals), children: ch });
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  return [templates, roots];
}

export function parseX(raw: Uint8Array): ParsedX {
  let fmt: 'bin' | 'txt';
  let toks: Tok[];
  if (raw.length >= 4 && raw[0] === 0x78 && raw[1] === 0x6f && raw[2] === 0x66 && raw[3] === 0x20) {
    const banner = latin1.decode(raw.subarray(0, 16));
    if (banner.includes('txt')) {
      toks = tokenizeText(latin1.decode(raw.subarray(16)));
      fmt = 'txt';
    } else {
      toks = tokenizeBin(raw.subarray(16));
      fmt = 'bin';
    }
  } else if (raw[0] === 0x1f && raw[1] === 0x00) {
    toks = tokenizeBin(raw);
    fmt = 'bin';
  } else {
    throw new XParseError('unknown .x header');
  }
  const [templates, root] = parseTokens(toks);
  return { format: fmt, templates, root };
}
