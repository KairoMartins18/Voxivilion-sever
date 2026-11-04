// Mundo do servidor: mesma pasta que o jogo usa (meta.json + regions/r.X.Z.vrg).
// O terreno é gerado por cada cliente a partir da seed; o servidor guarda e distribui só as alterações.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { GEN_VERSION, WORLD_HEIGHT, chunkOf, regionOf } from './constants.js';
import { chunkKey, decodeRegion, emptyRegion, encodeRegion, packCell, unpackCell } from './vrg.js';

const REGION_IDLE_MS = 5 * 60 * 1000;

/** Mesmo cálculo de Game.seed_from_text: inteiro literal ou String.hash() (djb2 em uint32) % 1e8. */
export function seedFromText(text) {
  const t = String(text ?? '').trim();
  if (t === '') return Math.floor(Math.random() * 100000000);
  if (/^[+-]?\d+$/.test(t)) return Number.parseInt(t, 10);
  let h = 5381;
  for (const ch of t) h = (Math.imul(h, 33) + ch.codePointAt(0)) >>> 0;
  return h % 100000000;
}

async function writeAtomic(file, data) {
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

export class World {
  constructor(dir, meta, log) {
    this.dir = dir;
    this.meta = meta;
    this.log = log;
    this.regions = new Map(); // "rx,rz" -> { data, dirty, lastUsed }
    this.loading = new Map(); // "rx,rz" -> Promise
    this.time = typeof meta.server_time === 'number' ? meta.server_time : Number(meta.start_time ?? 0.1);
  }

  static async open(dir, opts, log) {
    const metaFile = path.join(dir, 'meta.json');
    let meta;
    if (fs.existsSync(metaFile)) {
      meta = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
      log.info(`Mundo "${meta.name}" carregado de ${dir} (seed ${meta.seed})`);
    } else {
      const now = Math.floor(Date.now() / 1000);
      meta = {
        format: 'voxilion-world',
        version: 3,
        is_folder: true,
        imported: false,
        terrain_enabled: true,
        name: opts.name,
        seed: seedFromText(opts.seed),
        mode: opts.mode,
        type: opts.type,
        last_played: now,
        created: now,
        game_version: opts.gameVersion,
        gen_version: GEN_VERSION,
      };
      await fsp.mkdir(path.join(dir, 'regions'), { recursive: true });
      await writeAtomic(metaFile, JSON.stringify(meta, null, '\t'));
      log.info(`Mundo novo "${meta.name}" criado em ${dir} (seed ${meta.seed})`);
    }
    await fsp.mkdir(path.join(dir, 'regions'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'players'), { recursive: true });
    const world = new World(dir, meta, log);
    world._warnAboutBaseRegions();
    return world;
  }

  _warnAboutBaseRegions() {
    const files = fs.readdirSync(path.join(this.dir, 'regions'));
    if (files.some((f) => f.endsWith('.bin'))) {
      this.log.warn(
        'Este mundo tem regiões base .bin (mundo importado). O servidor sincroniza só as alterações (.vrg); ' +
          'cada jogador precisa ter os mesmos arquivos .bin do mundo.',
      );
    }
  }

  /** Dados que o cliente precisa para gerar o mesmo terreno. */
  publicMeta() {
    const m = this.meta;
    const out = {
      name: m.name,
      seed: m.seed,
      mode: m.mode ?? 1,
      type: m.type ?? 0,
      terrain_enabled: m.terrain_enabled ?? true,
      imported: !!m.imported,
      gen_version: m.gen_version ?? 1,
      game_version: m.game_version ?? '',
    };
    for (const k of ['tutorial', 'tutorial_map', 'start_flying', 'rain_cycle', 'snow_cycle']) {
      if (k in m) out[k] = m[k];
    }
    return out;
  }

  spawnPoint() {
    const s = this.meta.server_spawn ?? this.meta.spawn;
    if (Array.isArray(s) && s.length >= 3) return s.map(Number);
    return null; // o cliente acha o chão sozinho, como num mundo novo
  }

  setSpawn(p) {
    this.meta.server_spawn = p;
    this.metaDirty = true;
  }

  // ---------------------------------------------------------------------------
  // Regiões
  // ---------------------------------------------------------------------------

  _regionFile(rx, rz) {
    return path.join(this.dir, 'regions', `r.${rx}.${rz}.vrg`);
  }

  async region(rx, rz) {
    const key = `${rx},${rz}`;
    const hit = this.regions.get(key);
    if (hit) {
      hit.lastUsed = Date.now();
      return hit.data;
    }
    let p = this.loading.get(key);
    if (!p) {
      p = this._loadRegion(rx, rz).finally(() => this.loading.delete(key));
      this.loading.set(key, p);
    }
    return p;
  }

  async _loadRegion(rx, rz) {
    const key = `${rx},${rz}`;
    let data;
    try {
      data = decodeRegion(await fsp.readFile(this._regionFile(rx, rz)));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        this.log.error(`Falha ao ler a região ${key}: ${err.message}. Começando vazia (o arquivo não é sobrescrito até haver edição).`);
      }
      data = emptyRegion();
    }
    // outra chamada pode ter terminado antes (não deve, por causa de this.loading, mas sem custo checar)
    const existing = this.regions.get(key);
    if (existing) return existing.data;
    this.regions.set(key, { data, dirty: false, lastUsed: Date.now() });
    return data;
  }

  _markDirty(rx, rz) {
    const r = this.regions.get(`${rx},${rz}`);
    if (r) {
      r.dirty = true;
      r.lastUsed = Date.now();
    }
  }

  // ---------------------------------------------------------------------------
  // Blocos
  // ---------------------------------------------------------------------------

  /** Nome do bloco alterado na posição, ou null se ali vale o terreno gerado. */
  async getMod(x, y, z) {
    const cx = chunkOf(x);
    const cz = chunkOf(z);
    const reg = await this.region(regionOf(cx), regionOf(cz));
    return reg.mods.get(chunkKey(cx, cz))?.get(packCell(x & 15, y, z & 15)) ?? null;
  }

  async setBlock(x, y, z, name) {
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    const cx = chunkOf(x);
    const cz = chunkOf(z);
    const rx = regionOf(cx);
    const rz = regionOf(cz);
    const reg = await this.region(rx, rz);
    const ck = chunkKey(cx, cz);
    const cell = packCell(x & 15, y, z & 15);
    let cells = reg.mods.get(ck);
    if (!cells) reg.mods.set(ck, (cells = new Map()));
    cells.set(cell, name);
    // como World.set_block: trocar o bloco apaga a pintura dele
    reg.paints.get(ck)?.delete(cell);
    this._markDirty(rx, rz);
    return true;
  }

  /** face 0..5 (ordem de ChunkMesher.NORMALS); color [r,g,b,a] ou null para limpar. */
  async paint(x, y, z, face, color) {
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    const cx = chunkOf(x);
    const cz = chunkOf(z);
    const rx = regionOf(cx);
    const rz = regionOf(cz);
    const reg = await this.region(rx, rz);
    const ck = chunkKey(cx, cz);
    const cell = packCell(x & 15, y, z & 15);
    let cells = reg.paints.get(ck);
    if (!cells) reg.paints.set(ck, (cells = new Map()));
    const faces = cells.get(cell) ?? new Array(6).fill(null);
    faces[face] = color;
    if (faces.every((f) => f === null)) cells.delete(cell);
    else cells.set(cell, faces);
    this._markDirty(rx, rz);
    return true;
  }

  /**
   * Alterações de um chunk em formato compacto para a rede:
   * { pal: [nomes], b: [lx, lz, y, índice, ...], p: [lx, lz, y, face, r, g, b, a, ...] }
   */
  async chunkPayload(cx, cz) {
    const reg = await this.region(regionOf(cx), regionOf(cz));
    const ck = chunkKey(cx, cz);
    const pal = [];
    const palIndex = new Map();
    const b = [];
    for (const [cell, name] of reg.mods.get(ck) ?? []) {
      let i = palIndex.get(name);
      if (i === undefined) {
        i = pal.length;
        pal.push(name);
        palIndex.set(name, i);
      }
      const [lx, y, lz] = unpackCell(cell);
      b.push(lx, lz, y, i);
    }
    const p = [];
    for (const [cell, faces] of reg.paints.get(ck) ?? []) {
      const [lx, y, lz] = unpackCell(cell);
      faces.forEach((c, f) => c && p.push(lx, lz, y, f, ...c));
    }
    return { pal, b, p };
  }

  // ---------------------------------------------------------------------------
  // Tempo e salvamento
  // ---------------------------------------------------------------------------

  tick(dt, dayMinutes) {
    this.time = (this.time + dt / (dayMinutes * 60)) % 1;
  }

  async save() {
    let n = 0;
    for (const [key, r] of this.regions) {
      if (!r.dirty) continue;
      const [rx, rz] = key.split(',').map(Number);
      r.dirty = false; // antes do await: edições durante a gravação marcam de novo
      const file = this._regionFile(rx, rz);
      try {
        const buf = encodeRegion(r.data);
        if (buf) await writeAtomic(file, buf);
        else await fsp.rm(file, { force: true });
        n++;
      } catch (err) {
        r.dirty = true;
        this.log.error(`Falha ao salvar a região ${key}: ${err.message}`);
      }
    }
    this.meta.last_played = Math.floor(Date.now() / 1000);
    this.meta.server_time = this.time;
    await writeAtomic(path.join(this.dir, 'meta.json'), JSON.stringify(this.meta, null, '\t'));
    this.metaDirty = false;
    return n;
  }

  /** Tira da memória regiões salvas que ninguém usa há um tempo. */
  unloadIdle(isNeeded) {
    const now = Date.now();
    for (const [key, r] of this.regions) {
      if (r.dirty || now - r.lastUsed < REGION_IDLE_MS) continue;
      const [rx, rz] = key.split(',').map(Number);
      if (!isNeeded(rx, rz)) this.regions.delete(key);
    }
  }
}
