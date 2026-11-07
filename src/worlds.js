// Vários mundos: worlds/<id>/ (meta.json + regions/), cada um no formato do jogo.
// Criar a partir de presets, apagar (vai para worlds/.lixeira), importar/exportar .zip.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { PRESETS } from './presets.js';
import { World } from './world.js';

export const WORLD_ID_RE = /^[a-z0-9_-]{1,32}$/;
const ZIP_ENTRY_RE = /^(meta\.json|regions\/r\.-?\d+\.-?\d+\.(vrg|bin))$/;
const MAX_EXPORT_BYTES = 512 * 1024 * 1024;

export class WorldManager {
  constructor(cfg, log) {
    this.cfg = cfg;
    this.log = log;
    this.worlds = new Map(); // id -> World
  }

  async load() {
    const { cfg } = this;
    await fsp.mkdir(cfg.worldsDir, { recursive: true });
    for (const d of await fsp.readdir(cfg.worldsDir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.') || !WORLD_ID_RE.test(d.name)) continue;
      const dir = path.join(cfg.worldsDir, d.name);
      if (fs.existsSync(path.join(dir, 'meta.json'))) await this._open(d.name, dir);
    }
    // pasta única das versões anteriores (./world): continua valendo, com o nome da pasta como id
    const legacy = cfg.world.dir;
    const legacyId = path.basename(legacy).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 32) || 'world';
    if (fs.existsSync(path.join(legacy, 'meta.json'))) {
      if (!this.worlds.has(legacyId)) await this._open(legacyId, legacy);
      if (cfg._exactWorld) this.cfg.defaultWorld = legacyId;
    }
    if (this.worlds.size === 0) {
      await this.create('world', { preset: 'normal', name: cfg.world.name, seed: cfg.world.seed, mode: cfg.world.mode, type: cfg.world.type });
    }
  }

  async _open(id, dir, opts = {}) {
    const w = await World.open(dir, { ...opts, id, gameVersion: this.cfg.gameVersion }, this.log);
    this.worlds.set(id, w);
    return w;
  }

  get(id) {
    return this.worlds.get(String(id ?? '').toLowerCase()) ?? null;
  }

  list() {
    return [...this.worlds.values()];
  }

  /** Mundo de entrada: o escolhido no painel, senão "lobby", senão o primeiro. */
  default() {
    return this.get(this.cfg.defaultWorld) ?? this.get('lobby') ?? this.list()[0];
  }

  /** Cria um mundo novo a partir de um preset (veja presets.js). */
  async create(id, { preset = 'normal', name, seed, mode, type } = {}) {
    id = String(id).toLowerCase();
    if (!WORLD_ID_RE.test(id)) throw new Error('Id inválido: use de 1 a 32 letras minúsculas, números, _ ou -.');
    if (this.worlds.has(id)) throw new Error(`Já existe um mundo "${id}".`);
    const p = PRESETS[preset];
    if (!p) throw new Error(`Preset desconhecido: ${preset}`);
    const dir = path.join(this.cfg.worldsDir, id);
    if (fs.existsSync(dir)) throw new Error(`A pasta ${dir} já existe.`);
    const w = await this._open(id, dir, {
      name: name || p.label,
      seed: seed ?? '',
      mode: mode ?? p.mode ?? 0,
      type: type ?? p.type ?? 0,
      extraMeta: structuredClone(p.meta ?? {}),
    });
    if (p.build) await p.build(w, { worlds: this.list().filter((o) => o !== w).map((o) => o.id) });
    await w.save();
    this.log.info(`Mundo "${id}" criado (preset ${preset})`);
    return w;
  }

  /** Tira o mundo do servidor e guarda a pasta em worlds/.lixeira (quem chama tira os jogadores antes). */
  async remove(id) {
    const w = this.get(id);
    if (!w) throw new Error(`Mundo "${id}" não existe.`);
    if (this.worlds.size === 1) throw new Error('Não dá para apagar o único mundo do servidor.');
    this.worlds.delete(w.id);
    await this._trash(w.dir, w.id);
    this.log.info(`Mundo "${w.id}" removido (cópia em ${path.join(this.cfg.worldsDir, '.lixeira')})`);
  }

  async _trash(dir, id) {
    const trash = path.join(this.cfg.worldsDir, '.lixeira');
    await fsp.mkdir(trash, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fsp.rename(dir, path.join(trash, `${id}-${stamp}`));
  }

  /** .zip com meta.json e regions/ (as regiões já são comprimidas: guarda sem recomprimir). */
  async exportZip(id) {
    const w = this.get(id);
    if (!w) throw new Error(`Mundo "${id}" não existe.`);
    await w.save();
    const files = { [`${w.id}/meta.json`]: [new Uint8Array(await fsp.readFile(path.join(w.dir, 'meta.json'))), { level: 6 }] };
    let total = 0;
    for (const f of await fsp.readdir(path.join(w.dir, 'regions'))) {
      if (!ZIP_ENTRY_RE.test(`regions/${f}`)) continue;
      const data = await fsp.readFile(path.join(w.dir, 'regions', f));
      total += data.length;
      if (total > MAX_EXPORT_BYTES) throw new Error('Mundo grande demais para baixar pelo painel (mais de 512 MB). Copie a pasta direto do servidor.');
      files[`${w.id}/regions/${f}`] = [new Uint8Array(data), { level: 0 }];
    }
    return Buffer.from(zipSync(files));
  }

  /**
   * Importa um .zip de mundo (a pasta do jogo zipada, com ou sem a pasta por fora).
   * replace: substitui um mundo existente (o antigo vai para a lixeira). Quem chama tira os jogadores.
   */
  async importZip(id, buf, { replace = false } = {}) {
    id = String(id).toLowerCase();
    if (!WORLD_ID_RE.test(id)) throw new Error('Id inválido: use de 1 a 32 letras minúsculas, números, _ ou -.');
    const existing = this.get(id);
    if (existing && !replace) throw new Error(`Já existe um mundo "${id}" (marque substituir).`);

    const u8 = new Uint8Array(buf);
    // 1ª passada só lista os nomes: acha onde está o meta.json
    const names = [];
    try {
      unzipSync(u8, { filter: (f) => (names.push(f.name.replace(/\\/g, '/')), false) });
    } catch {
      throw new Error('Arquivo não é um .zip válido.');
    }
    const metaPath = names.filter((n) => n === 'meta.json' || n.endsWith('/meta.json')).sort((a, b) => a.length - b.length)[0];
    if (!metaPath) throw new Error('O .zip não tem meta.json (zipe a pasta do mundo do jogo).');
    const prefix = metaPath.slice(0, -'meta.json'.length);
    const files = unzipSync(u8, {
      filter: (f) => {
        const n = f.name.replace(/\\/g, '/');
        return n.startsWith(prefix) && ZIP_ENTRY_RE.test(n.slice(prefix.length));
      },
    });

    let meta;
    try {
      meta = JSON.parse(strFromU8(files[metaPath] ?? files[metaPath.replace(/\//g, '\\')]));
    } catch {
      throw new Error('meta.json inválido no .zip.');
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('meta.json inválido no .zip.');
    meta.name ||= id;

    const tmp = path.join(this.cfg.worldsDir, `.chegando-${id}-${crypto.randomBytes(4).toString('hex')}`);
    await fsp.mkdir(path.join(tmp, 'regions'), { recursive: true });
    let count = 0;
    try {
      for (const [name, data] of Object.entries(files)) {
        const rel = name.replace(/\\/g, '/').slice(prefix.length);
        if (rel === 'meta.json') continue;
        await fsp.writeFile(path.join(tmp, ...rel.split('/')), data); // rel já passou na lista fixa
        count++;
      }
      await fsp.writeFile(path.join(tmp, 'meta.json'), JSON.stringify(meta, null, '\t'));
    } catch (err) {
      await fsp.rm(tmp, { recursive: true, force: true });
      throw err;
    }

    let dir = path.join(this.cfg.worldsDir, id);
    if (existing) {
      this.worlds.delete(id);
      await this._trash(existing.dir, id);
      dir = existing.dir.startsWith(this.cfg.worldsDir) ? existing.dir : dir;
    }
    await fsp.rename(tmp, dir);
    const w = await this._open(id, dir);
    this.log.info(`Mundo "${id}" importado de .zip (${count} região(ões))${existing ? ', substituindo o anterior' : ''}`);
    return w;
  }

  async saveAll() {
    let n = 0;
    for (const w of this.worlds.values()) n += await w.save();
    return n;
  }
}
