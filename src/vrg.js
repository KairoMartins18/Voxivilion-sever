// Codec dos arquivos de região .vrg do Voxelion (ver Game.load_region_file / save_region_file).
//
// Arquivo: "VRGZ" + tamanho bruto (u32) + zstd(bruto)
// Bruto:   "VRG1" + versão (u16) + nº de nomes (u16) + nomes (u16 tamanho + utf8)
//          + nº de chunks (u16) + chunks [cx, cz (s32), n (u32), n x (lx, lz u8, y u16, índice u16)]
//          + nº de chunks pintados (u16) + [cx, cz, n, n x (lx, lz u8, y u16, máscara u8, RGBA8 por face marcada)]
// Tudo little-endian. O jogo também aceita o bruto sem a camada "VRGZ".
//
// Representação em memória (por região):
//   mods:   Map<chunkKey, Map<cellKey, nomeDoBloco>>
//   paints: Map<chunkKey, Map<cellKey, Array(6) de [r,g,b,a] | null>>
// chunkKey = "cx,cz" (coordenadas absolutas de chunk); cellKey = packCell(lx, y, lz).

import zlib from 'node:zlib';
import { FACE_COUNT, REGION_ALIASES } from './constants.js';

export const chunkKey = (cx, cz) => `${cx},${cz}`;
export const parseChunkKey = (k) => k.split(',').map(Number);

export const packCell = (lx, y, lz) => (y << 8) | (lz << 4) | lx;
export const unpackCell = (k) => [k & 15, k >>> 8, (k >>> 4) & 15]; // [lx, y, lz]

export function emptyRegion() {
  return { mods: new Map(), paints: new Map() };
}

export function decodeRegion(buf) {
  const region = emptyRegion();
  if (!buf || buf.length < 8) return region;
  let raw = buf;
  if (buf.toString('ascii', 0, 4) === 'VRGZ') {
    raw = zlib.zstdDecompressSync(buf.subarray(8));
  }
  if (raw.length < 8 || raw.toString('ascii', 0, 4) !== 'VRG1') {
    throw new Error('região inválida (assinatura VRG1 ausente)');
  }
  let o = 4;
  o += 2; // versão
  const palN = raw.readUInt16LE(o);
  o += 2;
  const palette = [];
  for (let i = 0; i < palN; i++) {
    const len = raw.readUInt16LE(o);
    let name = raw.toString('utf8', o + 2, o + 2 + len);
    o += 2 + len;
    palette.push(REGION_ALIASES[name] ?? name);
  }
  const chunkCount = raw.readUInt16LE(o);
  o += 2;
  for (let c = 0; c < chunkCount; c++) {
    const cx = raw.readInt32LE(o);
    const cz = raw.readInt32LE(o + 4);
    const n = raw.readUInt32LE(o + 8);
    o += 12;
    const cells = new Map();
    for (let k = 0; k < n; k++) {
      const lx = raw[o];
      const lz = raw[o + 1];
      const y = raw.readUInt16LE(o + 2);
      const pi = raw.readUInt16LE(o + 4);
      o += 6;
      // índice fora da paleta: o jogo troca por terra
      cells.set(packCell(lx & 15, y, lz & 15), palette[pi] ?? 'dirt');
    }
    if (cells.size) region.mods.set(chunkKey(cx, cz), cells);
  }
  if (o + 2 <= raw.length) {
    const paintCount = raw.readUInt16LE(o);
    o += 2;
    for (let c = 0; c < paintCount; c++) {
      const cx = raw.readInt32LE(o);
      const cz = raw.readInt32LE(o + 4);
      const n = raw.readUInt32LE(o + 8);
      o += 12;
      const cells = new Map();
      for (let k = 0; k < n; k++) {
        const lx = raw[o];
        const lz = raw[o + 1];
        const y = raw.readUInt16LE(o + 2);
        const mask = raw[o + 4];
        o += 5;
        const faces = new Array(FACE_COUNT).fill(null);
        for (let f = 0; f < FACE_COUNT; f++) {
          if (mask & (1 << f)) {
            faces[f] = [raw[o], raw[o + 1], raw[o + 2], raw[o + 3]];
            o += 4;
          }
        }
        cells.set(packCell(lx & 15, y, lz & 15), faces);
      }
      if (cells.size) region.paints.set(chunkKey(cx, cz), cells);
    }
  }
  return region;
}

class Writer {
  constructor() {
    this.parts = [];
  }
  u8(v) {
    this.parts.push(Buffer.from([v & 0xff]));
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v);
    this.parts.push(b);
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0);
    this.parts.push(b);
  }
  s32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v);
    this.parts.push(b);
  }
  bytes(b) {
    this.parts.push(b);
  }
  done() {
    return Buffer.concat(this.parts);
  }
}

/** Devolve o arquivo .vrg (com camada VRGZ/zstd) ou null se a região estiver vazia. */
export function encodeRegion(region) {
  const chunks = [...region.mods].filter(([, cells]) => cells.size > 0);
  const pchunks = [...region.paints].filter(([, cells]) => cells.size > 0);
  if (!chunks.length && !pchunks.length) return null;
  if (chunks.length > 0xffff || pchunks.length > 0xffff) throw new Error('região com chunks demais');

  const palIndex = new Map();
  const body = new Writer();
  body.u16(chunks.length);
  for (const [ck, cells] of chunks) {
    const [cx, cz] = parseChunkKey(ck);
    body.s32(cx);
    body.s32(cz);
    body.u32(cells.size);
    const rec = Buffer.allocUnsafe(cells.size * 6);
    let o = 0;
    for (const [cell, name] of cells) {
      let pi = palIndex.get(name);
      if (pi === undefined) {
        pi = palIndex.size;
        if (pi > 0xffff) throw new Error('paleta da região cheia');
        palIndex.set(name, pi);
      }
      const [lx, y, lz] = unpackCell(cell);
      rec[o] = lx;
      rec[o + 1] = lz;
      rec.writeUInt16LE(y, o + 2);
      rec.writeUInt16LE(pi, o + 4);
      o += 6;
    }
    body.bytes(rec);
  }
  body.u16(pchunks.length);
  for (const [ck, cells] of pchunks) {
    const [cx, cz] = parseChunkKey(ck);
    body.s32(cx);
    body.s32(cz);
    body.u32(cells.size);
    for (const [cell, faces] of cells) {
      const [lx, y, lz] = unpackCell(cell);
      let mask = 0;
      for (let f = 0; f < FACE_COUNT; f++) if (faces[f]) mask |= 1 << f;
      const rec = Buffer.allocUnsafe(5);
      rec[0] = lx;
      rec[1] = lz;
      rec.writeUInt16LE(y, 2);
      rec[4] = mask;
      body.bytes(rec);
      for (let f = 0; f < FACE_COUNT; f++) if (faces[f]) body.bytes(Buffer.from(faces[f]));
    }
  }

  const head = new Writer();
  head.bytes(Buffer.from('VRG1', 'ascii'));
  head.u16(1);
  head.u16(palIndex.size);
  for (const name of palIndex.keys()) {
    const nb = Buffer.from(name, 'utf8');
    head.u16(nb.length);
    head.bytes(nb);
  }
  const raw = Buffer.concat([head.done(), body.done()]);
  const out = new Writer();
  out.bytes(Buffer.from('VRGZ', 'ascii'));
  out.u32(raw.length);
  out.bytes(zlib.zstdCompressSync(raw));
  return out.done();
}
