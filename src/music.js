// Música do servidor.
//
// - As trilhas ficam em data/music (no volume persistente). Na primeira vez o servidor compõe as
//   que vêm com ele (src/music_gen.js); o painel envia outras (.ogg, .mp3 ou .wav).
// - Os arquivos são servidos em GET /music/<arquivo> (e a lista em GET /music/), e o jogo recebe a
//   mensagem "music" com a playlist do mundo em que o jogador está (veja PROTOCOL.md).
// - Cada mundo tem a sua playlist (meta.json -> server.music); sem escolha, vale a do tipo do mundo:
//   lobby = praça, partidas = arena, construção = construção, o resto = aventura.
// - /musica desliga ou liga para o próprio jogador (fica salvo no perfil).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN, renderBuiltin } from './music_gen.js';
import { MINIGAMES, isArena } from './minigames/index.js';

const BUILTIN_VERSION = 1;
const FILE_RE = /^[a-z0-9_-]{1,40}\.(wav|ogg|mp3)$/;
const TYPES = { wav: 'audio/wav', ogg: 'audio/ogg', mp3: 'audio/mpeg' };

/** Confere pelos primeiros bytes que é mesmo áudio (não confia na extensão). */
export function audioKind(buf) {
  if (buf.length < 12) return null;
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  if (buf.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (buf.toString('latin1', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

export class Music {
  constructor(server) {
    this.server = server;
    this.dir = path.join(server.cfg.dataDir, 'music');
    this.tracks = new Map(); // id -> { id, title, file, builtin, loop, bytes }
    this.paused = new Set(); // mundos com a música pausada (ex.: dança das cadeiras)
  }

  get cfg() {
    return this.server.cfg.music ?? { enabled: true, volume: 0.6 };
  }

  get enabled() {
    return this.cfg.enabled !== false;
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    const indexFile = path.join(this.dir, 'music.json');
    let index = { builtinVersion: 0, custom: [] };
    try {
      index = { ...index, ...JSON.parse(await fsp.readFile(indexFile, 'utf8')) };
    } catch {
      // primeira vez
    }
    for (const [id, b] of Object.entries(BUILTIN)) {
      const file = `${id}.wav`;
      const full = path.join(this.dir, file);
      if (index.builtinVersion !== BUILTIN_VERSION || !fs.existsSync(full)) await fsp.writeFile(full, renderBuiltin(id));
      this.tracks.set(id, { id, title: b.title, file, builtin: true, loop: !b.jingle, bytes: fs.statSync(full).size });
    }
    for (const t of index.custom ?? []) {
      if (!FILE_RE.test(t.file) || !fs.existsSync(path.join(this.dir, t.file))) continue;
      this.tracks.set(t.id, { ...t, builtin: false, loop: t.loop !== false, bytes: fs.statSync(path.join(this.dir, t.file)).size });
    }
    if (index.builtinVersion !== BUILTIN_VERSION) await this._saveIndex();
    this.server.log.info(`Música: ${this.tracks.size} trilha(s) em ${this.dir}${this.enabled ? '' : ' (desligada)'}`);
  }

  async _saveIndex() {
    const custom = [...this.tracks.values()].filter((t) => !t.builtin).map(({ id, title, file, loop }) => ({ id, title, file, loop }));
    const file = path.join(this.dir, 'music.json');
    await fsp.writeFile(`${file}.tmp`, JSON.stringify({ builtinVersion: BUILTIN_VERSION, custom }, null, 2));
    await fsp.rename(`${file}.tmp`, file);
  }

  list() {
    return [...this.tracks.values()].map((t) => ({ ...t, url: this.url(t) }));
  }

  url(t) {
    return `/music/${encodeURIComponent(t.file)}`;
  }

  /** Playlist padrão pelo tipo do mundo. */
  defaultPlaylist(w) {
    const type = w.settings.minigame?.type;
    if (type === 'lobby') return ['praca'];
    if (type === 'build_battle' || type === 'speed_build' || type === 'bridge_race') return ['construcao'];
    if (type && isArena(MINIGAMES[type])) return ['arena'];
    if (w === this.server.worlds.default()) return ['praca'];
    return ['aventura', 'noite'];
  }

  /** O que toca no mundo: { off } ou { playlist, volume, shuffle, custom }. */
  worldMusic(w) {
    const m = w.settings.music;
    if (m?.off) return { off: true, custom: true };
    const chosen = Array.isArray(m?.playlist) ? m.playlist.filter((id) => this.tracks.has(id)) : [];
    return {
      playlist: chosen.length ? chosen : this.defaultPlaylist(w),
      volume: Number.isFinite(m?.volume) ? m.volume : this.cfg.volume ?? 0.6,
      shuffle: !!m?.shuffle,
      custom: !!chosen.length,
    };
  }

  setWorld(w, { playlist, volume, shuffle, off } = {}) {
    if (off) w.settings.music = { off: true };
    else if (playlist === null) delete w.settings.music;
    else {
      w.settings.music = {
        playlist: (Array.isArray(playlist) ? playlist : []).map(String).filter((id) => this.tracks.has(id)),
        volume: Math.max(0, Math.min(1, Number(volume ?? this.cfg.volume ?? 0.6))),
        shuffle: !!shuffle,
      };
    }
    w.metaDirty = true;
    this.broadcast(w);
  }

  /** Mensagem "music" para um jogador (no mundo em que ele está). */
  payload(s) {
    if (!this.enabled || s.record?.musicOff || !s.world) return { t: 'music', stop: true };
    const m = this.worldMusic(s.world);
    if (m.off) return { t: 'music', stop: true };
    const tracks = m.playlist.map((id) => this.tracks.get(id)).filter(Boolean).map((t) => ({ id: t.id, title: t.title, url: this.url(t), loop: t.loop }));
    if (!tracks.length) return { t: 'music', stop: true };
    return { t: 'music', tracks, volume: m.volume, shuffle: m.shuffle, paused: this.paused.has(s.world.id) || undefined };
  }

  sendTo(s) {
    s.send(this.payload(s));
  }

  broadcast(w) {
    for (const s of this.server.playersIn(w)) this.sendTo(s);
  }

  broadcastAll() {
    for (const w of this.server.worlds.list()) this.broadcast(w);
  }

  pause(w) {
    this.paused.add(w.id);
    for (const s of this.server.playersIn(w)) if (this.enabled && !s.record?.musicOff) s.send({ t: 'music', pause: true });
  }

  resume(w) {
    if (!this.paused.delete(w.id)) return;
    for (const s of this.server.playersIn(w)) if (this.enabled && !s.record?.musicOff) s.send({ t: 'music', resume: true });
  }

  /** Vinheta curta por cima da música (vitória, fim de partida). */
  jingle(w, id) {
    const t = this.tracks.get(id);
    if (!t || !this.enabled) return;
    for (const s of this.server.playersIn(w)) if (!s.record?.musicOff) s.send({ t: 'jingle', id, url: this.url(t), volume: this.worldMusic(w).volume ?? 0.6 });
  }

  /** /musica on|off do jogador. */
  toggle(s, on) {
    s.record.musicOff = !on;
    this.sendTo(s);
  }

  async upload(title, buf) {
    const kind = audioKind(buf);
    if (!kind) throw new Error('Arquivo de áudio não reconhecido: envie .ogg, .mp3 ou .wav.');
    const max = (this.cfg.maxUploadMB ?? 25) * 1024 * 1024;
    if (buf.length > max) throw new Error(`Arquivo grande demais (máximo ${this.cfg.maxUploadMB ?? 25} MB). Prefira .ogg.`);
    const base = String(title || 'musica').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'musica';
    let id = base;
    for (let i = 2; this.tracks.has(id); i++) id = `${base}_${i}`;
    const file = `${id}.${kind}`;
    await fsp.writeFile(path.join(this.dir, file), buf);
    this.tracks.set(id, { id, title: String(title || id).slice(0, 60), file, builtin: false, loop: true, bytes: buf.length });
    await this._saveIndex();
    this.server.log.info(`Música: "${id}" enviada (${(buf.length / 1e6).toFixed(1)} MB)`);
    return this.tracks.get(id);
  }

  async remove(id) {
    const t = this.tracks.get(id);
    if (!t) throw new Error('Música não existe.');
    if (t.builtin) throw new Error('As músicas que vêm com o servidor não podem ser apagadas (tire-as da playlist).');
    this.tracks.delete(id);
    await fsp.rm(path.join(this.dir, t.file), { force: true });
    await this._saveIndex();
    for (const w of this.server.worlds.list()) {
      const pl = w.settings.music?.playlist;
      if (Array.isArray(pl) && pl.includes(id)) {
        w.settings.music.playlist = pl.filter((x) => x !== id);
        w.metaDirty = true;
        this.broadcast(w);
      }
    }
  }

  /** GET /music/ (lista) e /music/<arquivo>. Públicos: o jogo baixa daqui. */
  async serve(req, res, pathname) {
    const head = { 'access-control-allow-origin': '*' };
    if (pathname === '/music' || pathname === '/music/') {
      res.writeHead(200, { ...head, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
      return res.end(JSON.stringify({ enabled: this.enabled, tracks: this.list().map(({ id, title, url, loop, bytes }) => ({ id, title, url, loop, bytes })) }));
    }
    const file = decodeURIComponent(pathname.slice('/music/'.length));
    if (!FILE_RE.test(file) || ![...this.tracks.values()].some((t) => t.file === file)) {
      res.writeHead(404, { ...head, 'content-type': 'text/plain' });
      return res.end('Música não encontrada.');
    }
    const full = path.join(this.dir, file);
    const st = await fsp.stat(full);
    res.writeHead(200, { ...head, 'content-type': TYPES[file.split('.').pop()], 'content-length': st.size, 'cache-control': 'public, max-age=3600' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
  }
}
