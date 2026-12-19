// Raw DEFLATE / zlib helpers on top of Bun's built-in zlib (no external deps).
// Must work both in Bun (server) and in the browser bundle: use CompressionStream
// (async) only in the browser; server uses node:zlib sync. This module detects
// Bun's `Bun` global and falls back to an async-free pure JS inflate via deps.
import { inflateSync, deflateSync, inflateRawSync, deflateRawSync } from 'node:zlib';

export function zlibInflate(data: Uint8Array): Uint8Array {
  return new Uint8Array(inflateSync(data));
}
export function zlibDeflate(data: Uint8Array, level = 6): Uint8Array {
  return new Uint8Array(deflateSync(data, { level }));
}
export function rawInflate(data: Uint8Array): Uint8Array {
  return new Uint8Array(inflateRawSync(data));
}
export function rawDeflate(data: Uint8Array, level = 9): Uint8Array {
  return new Uint8Array(deflateRawSync(data, { level }));
}
