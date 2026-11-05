// Painel de administração: página em /admin (arquivos de panel/) e API JSON em /api/admin/*.
//
// Segurança:
// - desligado se não houver senha (admin.password / ADMIN_PASSWORD);
// - login gera um token aleatório num cookie HttpOnly + SameSite=Strict (expira em 12 h);
// - toda requisição que muda algo precisa do cabeçalho "x-voxelion-admin: 1": outro site não
//   consegue mandá-lo sem um preflight de CORS, que este servidor nunca libera;
// - tentativas de login limitadas por IP.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveSettings } from './config.js';
import { runCommand } from './commands.js';
import { exportConfig, importConfig } from './config_export.js';
import { HUD_DEFAULTS, cleanHud } from './hud.js';
import { MINIGAMES, catalog, gameLabel, gameOptions, hiddenConfig } from './minigames/index.js';
import { presetList } from './presets.js';
import { PLAYER_NAME_RE } from './constants.js';
import { WORLD_ID_RE } from './worlds.js';

// Versão da API do painel: sobe junto com o panel/app.js. Se o processo do servidor for mais antigo
// que os arquivos do painel (não reiniciou depois de atualizar), o painel avisa.
export const PANEL_API = 7;

const PANEL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'panel');
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX = 8;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `Arquivo grande demais (limite ${Math.round(limit / 1024 / 1024)} MB).`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

const cookieOf = (req, name) =>
  (req.headers.cookie ?? '')
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === name)?.[1] ?? null;

export class AdminPanel {
  constructor(server) {
    this.server = server;
    this.sessions = new Map(); // token -> expira (ms)
    this.attempts = new Map(); // ip -> [instantes]
    this.streams = new Set();
  }

  get enabled() {
    return !!this.server.cfg.admin?.password;
  }

  close() {
    for (const res of this.streams) res.end();
    this.streams.clear();
  }

  _checkPassword(given) {
    const a = crypto.createHash('sha256').update(String(given ?? '')).digest();
    const b = crypto.createHash('sha256').update(String(this.server.cfg.admin.password)).digest();
    return crypto.timingSafeEqual(a, b);
  }

  _authed(req) {
    const t = cookieOf(req, 'vxadmin');
    const exp = t && this.sessions.get(t);
    if (!exp) return false;
    if (exp < Date.now()) {
      this.sessions.delete(t);
      return false;
    }
    return true;
  }

  _rateLimited(ip) {
    const now = Date.now();
    const list = (this.attempts.get(ip) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS);
    list.push(now);
    this.attempts.set(ip, list);
    return list.length > LOGIN_MAX;
  }

  async handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith('/api/')) return this._static(res, p);
    try {
      await this._api(req, res, url);
    } catch (err) {
      if (err instanceof HttpError) return json(res, err.status, { error: err.message });
      // erros de regra (mundo não existe, id inválido...) chegam como Error comum
      if (err instanceof Error && !(err instanceof TypeError) && !(err instanceof ReferenceError)) {
        return json(res, 400, { error: err.message });
      }
      throw err;
    }
  }

  async _static(res, p) {
    const rel = p === '/admin' || p === '/admin/' ? 'index.html' : p.slice('/admin/'.length);
    if (!/^[a-z0-9_-]+\.(html|js|css|svg|png)$/.test(rel)) return res.writeHead(404).end();
    const file = path.join(PANEL_DIR, rel);
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, {
      'content-type': MIME[path.extname(rel)],
      'cache-control': 'no-cache',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
    });
    res.end(await fsp.readFile(file));
  }

  async _api(req, res, url) {
    const { server } = this;
    const route = url.pathname.slice('/api/admin'.length) || '/';
    const m = req.method;

    if (route === '/info' && m === 'GET') return json(res, 200, { enabled: this.enabled, authed: this.enabled && this._authed(req), name: server.cfg.serverName, api: PANEL_API });
    if (!this.enabled) throw new HttpError(503, 'Painel desligado: defina a senha em ADMIN_PASSWORD (ou admin.password no config.json) e reinicie.');
    if (m !== 'GET' && req.headers['x-voxelion-admin'] !== '1') throw new HttpError(403, 'Cabeçalho do painel ausente.');

    if (route === '/login' && m === 'POST') {
      const ip = server.ipOf(req);
      if (this._rateLimited(ip)) throw new HttpError(429, 'Muitas tentativas. Espere um minuto.');
      const { password } = await readJson(req);
      if (!this._checkPassword(password)) {
        server.log.warn(`Painel: senha errada de ${ip}`);
        throw new HttpError(401, 'Senha incorreta.');
      }
      const token = crypto.randomBytes(32).toString('base64url');
      this.sessions.set(token, Date.now() + SESSION_MS);
      const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
      server.log.info(`Painel: login de ${ip}`);
      return json(res, 200, { ok: true }, { 'set-cookie': `vxadmin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}` });
    }
    if (!this._authed(req)) throw new HttpError(401, 'Faça login.');
    if (route === '/logout' && m === 'POST') {
      this.sessions.delete(cookieOf(req, 'vxadmin'));
      return json(res, 200, { ok: true }, { 'set-cookie': 'vxadmin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }

    // ---------------------------------------------------------------- visão geral
    if (route === '/overview' && m === 'GET') return json(res, 200, this.overview());
    if (route === '/logs' && m === 'GET') return this._logStream(req, res);
    if (route === '/command' && m === 'POST') {
      const { line } = await readJson(req);
      if (typeof line !== 'string' || !line.trim()) throw new HttpError(400, 'Comando vazio.');
      const out = [];
      server.log.info(`Painel executou: ${line}`);
      await runCommand(server, null, line.trim().replace(/^\//, ''), (msg) => out.push(String(msg)));
      return json(res, 200, { output: out });
    }

    // ---------------------------------------------------------------- configurações
    if (route === '/settings' && m === 'GET') return json(res, 200, this._settings());
    if (route === '/settings' && m === 'PUT') {
      const b = await readJson(req);
      const cfg = server.cfg;
      if (b.serverName !== undefined) cfg.serverName = String(b.serverName).slice(0, 64);
      if (b.motd !== undefined) cfg.motd = String(b.motd).slice(0, 256);
      if (b.maxPlayers !== undefined) cfg.maxPlayers = Math.max(1, Math.min(500, Number(b.maxPlayers) | 0));
      if (b.password !== undefined) cfg.password = String(b.password);
      if (b.whitelist !== undefined) server.whitelistOn = cfg.whitelist = !!b.whitelist;
      if (b.defaultWorld !== undefined) {
        if (b.defaultWorld && !server.worlds.get(b.defaultWorld)) throw new HttpError(400, 'Mundo de entrada não existe.');
        cfg.defaultWorld = b.defaultWorld;
      }
      if (b.minecraft !== undefined) {
        const mc = b.minecraft;
        const port = mc.port !== undefined ? Number(mc.port) : cfg.minecraft.port;
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Porta do Minecraft inválida.');
        cfg.minecraft = { ...cfg.minecraft, enabled: !!mc.enabled, port };
      }
      if (b.hud !== undefined) cfg.hud = cleanHud(b.hud ?? {}, cfg.hud);
      saveSettings(cfg);
      server.hudManager.refreshAll();
      await server.onSettingsChanged?.();
      server.log.info('Painel: configurações alteradas');
      return json(res, 200, this._settings());
    }

    // ---------------------------------------------------------------- jogadores
    if (route === '/players' && m === 'GET') return json(res, 200, { online: this._online(), known: await server.players.all() });
    let mm = route.match(/^\/players\/([A-Za-z0-9_]{3,16})\/(kick|ban|op|deop|send|message|tp|coins)$/);
    if (mm && m === 'POST') return json(res, 200, await this._playerAction(mm[1], mm[2], await readJson(req)));

    // ---------------------------------------------------------------- listas
    if (route === '/lists' && m === 'GET') {
      const L = server.lists;
      const dump = (l) => [...l.items.values()];
      return json(res, 200, { ops: dump(L.ops), bans: dump(L.bans), ipBans: dump(L.ipBans), whitelist: dump(L.whitelist), whitelistOn: server.whitelistOn });
    }
    mm = route.match(/^\/lists\/(ops|bans|ipBans|whitelist)$/);
    if (mm && m === 'POST') {
      const { action, key, reason } = await readJson(req);
      const list = server.lists[mm[1]];
      const k = String(key ?? '').trim();
      if (!k) throw new HttpError(400, 'Informe o nome (ou IP).');
      if (mm[1] !== 'ipBans' && !PLAYER_NAME_RE.test(k)) throw new HttpError(400, 'Nome inválido.');
      if (action === 'add') {
        await list.add(k, { name: k, reason: reason ? String(reason).slice(0, 200) : undefined, by: 'painel' });
        if (mm[1] === 'bans') server.find(k)?.kick(`Você foi banido${reason ? `: ${reason}` : '.'}`);
        if (mm[1] === 'ipBans') for (const s of [...server.sessions]) if (s.ip === k) s.kick('Seu IP foi banido deste servidor.');
        if (mm[1] === 'ops') server.find(k)?.send({ t: 'op', v: true });
      } else if (action === 'remove') {
        await list.remove(k);
        if (mm[1] === 'ops') server.find(k)?.send({ t: 'op', v: false });
      } else {
        throw new HttpError(400, 'Ação inválida.');
      }
      server.log.info(`Painel: ${action} ${k} em ${mm[1]}`);
      return json(res, 200, { ok: true });
    }

    // ---------------------------------------------------------------- mundos
    if (route === '/presets' && m === 'GET') return json(res, 200, { presets: presetList(), minigames: Object.keys(MINIGAMES), catalog: catalog() });
    // ---------------------------------------------------------------- música
    if (route === '/music' && m === 'GET') return json(res, 200, this._music());
    if (route === '/music/settings' && m === 'PUT') {
      const b = await readJson(req);
      server.cfg.music = { ...server.cfg.music };
      if (b.enabled !== undefined) server.cfg.music.enabled = !!b.enabled;
      if (b.volume !== undefined) server.cfg.music.volume = Math.max(0, Math.min(1, Number(b.volume) || 0));
      saveSettings(server.cfg);
      server.music.broadcastAll();
      return json(res, 200, this._music());
    }
    if (route === '/music/upload' && m === 'POST') {
      const buf = await readBody(req, ((server.cfg.music?.maxUploadMB ?? 25) + 1) * 1024 * 1024);
      try {
        const t = await server.music.upload(url.searchParams.get('title') ?? '', buf);
        return json(res, 200, { id: t.id, ...this._music() });
      } catch (err) {
        throw new HttpError(400, err.message);
      }
    }
    mm = route.match(/^\/music\/world\/([a-z0-9_-]{1,32})$/);
    if (mm && m === 'PUT') {
      const w = server.worlds.get(mm[1]);
      if (!w) throw new HttpError(404, 'Mundo não existe.');
      server.music.setWorld(w, await readJson(req));
      await w.save();
      return json(res, 200, this._music());
    }
    mm = route.match(/^\/music\/track\/([a-z0-9_-]{1,40})$/);
    if (mm && m === 'DELETE') {
      try {
        await server.music.remove(mm[1]);
      } catch (err) {
        throw new HttpError(400, err.message);
      }
      return json(res, 200, this._music());
    }
    if (route === '/worlds' && m === 'GET') return json(res, 200, { worlds: await this._worlds(), default: server.worlds.default().id });
    if (route === '/worlds' && m === 'POST') {
      const b = await readJson(req);
      const w = await server.createWorld(String(b.id ?? ''), {
        preset: b.preset || 'normal',
        name: b.name ? String(b.name).slice(0, 64) : undefined,
        seed: b.seed !== undefined ? String(b.seed) : undefined,
        mode: b.mode !== undefined && b.mode !== '' ? Number(b.mode) : undefined,
      });
      return json(res, 200, { id: w.id });
    }
    // ---------------------------------------------------------------- exportar / restaurar configuração
    if (route === '/config/export' && m === 'GET') {
      const zip = await exportConfig(server, { worlds: url.searchParams.get('worlds') === '1', accounts: url.searchParams.get('accounts') === '1' });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      server.log.info('Painel: configuração exportada');
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="voxelion-config-${stamp}.zip"`, 'content-length': zip.length });
      return res.end(zip);
    }
    if (route === '/config/import' && m === 'POST') {
      const buf = await readBody(req, (server.cfg.admin.maxUploadMB ?? 200) * 1024 * 1024);
      try {
        return json(res, 200, await importConfig(server, buf));
      } catch (err) {
        throw new HttpError(400, err.message);
      }
    }
    if (route === '/worlds/import' && m === 'POST') {
      const id = url.searchParams.get('id') ?? '';
      if (!WORLD_ID_RE.test(id)) throw new HttpError(400, 'Id inválido: use letras minúsculas, números, _ ou -.');
      const buf = await readBody(req, (server.cfg.admin.maxUploadMB ?? 200) * 1024 * 1024);
      const w = await server.importWorld(id, buf, url.searchParams.get('replace') === '1');
      if (url.searchParams.get('lobby') === '1') {
        w.settings.protected = true;
        server.cfg.defaultWorld = w.id;
        saveSettings(server.cfg);
        await w.save();
      }
      return json(res, 200, { id: w.id });
    }
    // ---------------------------------------------------------------- backups
    if (route === '/backups' && m === 'GET') return json(res, 200, { list: await server.backups.list(), last: server.backups.last, storage: server.storage });
    if (route === '/backups' && m === 'POST') return json(res, 200, await server.backups.run('painel'));
    // ---------------------------------------------------------------- contas (banco SQLite)
    if (route === '/accounts' && m === 'GET') {
      const q = new URL(req.url, 'http://x').searchParams.get('q') ?? '';
      return json(res, 200, { status: server.accounts.status(), list: server.accounts.list({ search: q, limit: 200 }) });
    }
    mm = route.match(/^\/accounts\/([A-Za-z0-9_]{3,16})\/reset$/);
    if (mm && m === 'POST') {
      const ok = server.accounts.setPassword(mm[1], null);
      await server.players.resetAuth(mm[1]);
      server.log.info(`Painel: conta de ${mm[1]} sem senha e sem token`);
      return json(res, 200, { ok });
    }
    mm = route.match(/^\/backups\/([a-z0-9_-]{1,32}-[\dT-]+\.(?:zip|db))$/);
    if (mm && m === 'GET') {
      const file = path.join(server.backups.dir, mm[1]);
      const buf = await fsp.readFile(file).catch(() => null);
      if (!buf) throw new HttpError(404, 'Backup não existe.');
      res.writeHead(200, { 'content-type': mm[1].endsWith('.db') ? 'application/octet-stream' : 'application/zip', 'content-disposition': `attachment; filename="${mm[1]}"`, 'content-length': buf.length });
      return res.end(buf);
    }

    mm = route.match(/^\/worlds\/([a-z0-9_-]{1,32})(\/download|\/game)?$/);
    if (mm) {
      const w = server.worlds.get(mm[1]);
      if (!w) throw new HttpError(404, 'Mundo não existe.');
      if (mm[2] === '/download' && m === 'GET') {
        const zip = await server.worlds.exportZip(w.id);
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${w.id}.zip"`, 'content-length': zip.length });
        return res.end(zip);
      }
      if (mm[2] === '/game' && m === 'POST') return json(res, 200, await this._gameAction(w, await readJson(req)));
      if (!mm[2] && m === 'PATCH') return json(res, 200, await this._patchWorld(w, await readJson(req)));
      if (!mm[2] && m === 'DELETE') {
        await server.deleteWorld(w.id);
        return json(res, 200, { ok: true });
      }
    }
    throw new HttpError(404, 'Rota não encontrada. O servidor pode estar rodando uma versão antiga: reinicie-o (ou faça o deploy de novo) depois de atualizar.');
  }

  // -------------------------------------------------------------------------

  overview() {
    const { server } = this;
    const mem = process.memoryUsage();
    return {
      name: server.cfg.serverName,
      version: server.cfg.gameVersion,
      uptime: Math.round((Date.now() - server.startedAt) / 1000),
      memoryMB: Math.round(mem.rss / 1024 / 1024),
      players: { online: server.byName.size, max: server.cfg.maxPlayers },
      worlds: server.worlds.list().length,
      defaultWorld: server.worlds.default().id,
      minecraft: {
        implemented: !!server.mc, // a ponte com o Minecraft ainda não existe: o painel avisa
        enabled: !!server.cfg.minecraft.enabled,
        running: !!server.mc?.running,
        port: server.cfg.minecraft.port,
        error: server.mc ? (server.mc.error ?? null) : 'ainda não implementado',
      },
      online: this._online(),
      storage: { ...server.storage, backupsDir: server.backups?.dir, lastBackup: server.backups?.last ?? null },
    };
  }

  _settings() {
    const c = this.server.cfg;
    return {
      serverName: c.serverName,
      motd: c.motd,
      maxPlayers: c.maxPlayers,
      password: c.password,
      whitelist: !!this.server.whitelistOn,
      defaultWorld: c.defaultWorld,
      minecraft: { enabled: !!c.minecraft.enabled, port: c.minecraft.port },
      hud: { ...HUD_DEFAULTS, ...c.hud },
      worlds: this.server.worlds.list().map((w) => w.id),
    };
  }

  _online() {
    return [...this.server.byName.values()].map((s) => ({
      id: s.id,
      name: s.name,
      world: s.world?.id,
      pos: s.pos?.map((v) => Math.round(v * 10) / 10) ?? null,
      ip: s.ip,
      op: s.isOp,
      kind: s.kind,
      coins: this.server.economy.coins(s),
      rank: this.server.economy.rank(s.record)?.name ?? null,
    }));
  }

  _music() {
    const { server } = this;
    const mu = server.music;
    return {
      enabled: mu.enabled,
      volume: server.cfg.music?.volume ?? 0.6,
      maxUploadMB: server.cfg.music?.maxUploadMB ?? 25,
      tracks: mu.list().map(({ id, title, url, loop, builtin, bytes }) => ({ id, title, url, loop, builtin, bytes })),
      worlds: server.worlds.list().map((w) => ({ id: w.id, name: w.meta.name, music: mu.worldMusic(w), players: server.playersIn(w).length })),
    };
  }

  async _worlds() {
    const { server } = this;
    const out = [];
    for (const w of server.worlds.list()) {
      const game = server.games.get(w.id);
      out.push({
        id: w.id,
        name: w.meta.name,
        seed: w.meta.seed,
        mode: w.meta.mode,
        type: w.meta.type,
        terrain: w.meta.terrain_enabled !== false,
        imported: !!w.meta.imported,
        protected: !!w.settings.protected,
        alwaysDay: !!w.settings.alwaysDay,
        voidY: w.settings.voidY ?? null,
        spawn: w.spawnPoint(),
        portals: w.settings.portals ?? [],
        minigame: w.settings.minigame?.type ?? null,
        gameLabel: gameLabel(w.settings.minigame?.type),
        gameOptions: w.settings.minigame ? gameOptions(w.settings.minigame.type) : null,
        game: game ? game.status() : null,
        gameConfig: w.settings.minigame ? this._gameConfig(w.settings.minigame) : null,
        players: server.playersIn(w).map((s) => s.name),
        disk: await w.diskUsage(),
      });
    }
    return out;
  }

  /** Opções editáveis do minigame (sem o estado interno: lotes, ilhas). */
  _gameConfig(mg) {
    const hidden = hiddenConfig(mg.type);
    return Object.fromEntries(Object.entries(mg).filter(([k]) => !hidden.has(k)));
  }

  async _patchWorld(w, b) {
    const { server } = this;
    if (b.name !== undefined) w.meta.name = String(b.name).slice(0, 64) || w.id;
    if (b.mode !== undefined) {
      w.meta.mode = Number(b.mode) === 1 ? 1 : 0;
    }
    if (b.protected !== undefined) w.settings.protected = !!b.protected;
    if (b.alwaysDay !== undefined) {
      w.settings.alwaysDay = !!b.alwaysDay;
      w.tick(0, server.cfg.dayMinutes);
      server.broadcastWorld(w, { t: 'time', v: w.time, lock: w.alwaysDay });
    }
    if (b.voidY !== undefined) {
      if (b.voidY === null || b.voidY === '') delete w.settings.voidY;
      else w.settings.voidY = Number(b.voidY);
    }
    if (b.spawn !== undefined) {
      if (!Array.isArray(b.spawn) || b.spawn.length !== 3 || !b.spawn.every((v) => Number.isFinite(Number(v)))) throw new HttpError(400, 'Spawn: informe x, y e z.');
      w.setSpawn(b.spawn.map(Number));
      server.broadcastWorld(w, { t: 'spawn', p: w.spawnPoint() });
    }
    if (b.portals !== undefined) {
      if (!Array.isArray(b.portals)) throw new HttpError(400, 'Portais: lista inválida.');
      w.settings.portals = b.portals.map((pt) => {
        const box = (v) => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(Number(n))) ? v.map(Number) : null);
        const min = box(pt.min);
        const max = box(pt.max);
        if (!min || !max) throw new HttpError(400, 'Portal: min e max precisam de x, y e z.');
        const axis = pt.axis === 'x' || pt.axis === 'z' ? pt.axis : undefined;
        return { label: String(pt.label ?? '').slice(0, 40), target: String(pt.target ?? ''), min: min.map((v, i) => Math.min(v, max[i])), max: max.map((v, i) => Math.max(v, min[i])), axis };
      });
      server.sendPortals(w);
    }
    let restart = false;
    if (b.minigame !== undefined) {
      if (b.minigame === null || b.minigame === '') {
        delete w.settings.minigame;
      } else {
        if (!MINIGAMES[b.minigame]) throw new HttpError(400, 'Minigame desconhecido.');
        if (w.settings.minigame?.type !== b.minigame) w.settings.minigame = { type: b.minigame };
      }
      restart = true;
    }
    if (b.gameConfig && w.settings.minigame) {
      for (const [k, v] of Object.entries(b.gameConfig)) {
        if (hiddenConfig(w.settings.minigame.type).has(k)) continue;
        const cur = w.settings.minigame[k];
        if (typeof cur === 'number') w.settings.minigame[k] = Number(v);
        else if (Array.isArray(cur)) w.settings.minigame[k] = Array.isArray(v) ? v.map(String).filter(Boolean) : String(v).split('\n').map((x) => x.trim()).filter(Boolean);
        else w.settings.minigame[k] = typeof cur === 'boolean' ? v === true || v === 'true' : String(v);
      }
      restart = true;
    }
    await w.save();
    if (restart) server.restartGame(w);
    if (b.mode !== undefined || b.name !== undefined) {
      // o modo de jogo vale ao entrar: quem está lá recarrega o mundo
      for (const s of server.playersIn(w)) await server.sendToWorld(s, w, s.pos);
    }
    server.log.info(`Painel: mundo "${w.id}" alterado`);
    return { ok: true };
  }

  async _gameAction(w, { action }) {
    const game = this.server.games.get(w.id);
    if (!game) throw new HttpError(400, 'Este mundo não tem minigame.');
    if (action === 'start' && game.forceStart) game.forceStart();
    else if (action === 'restart') this.server.restartGame(w);
    else throw new HttpError(400, 'Ação inválida.');
    return { ok: true, status: this.server.games.get(w.id)?.status() };
  }

  async _playerAction(name, action, b) {
    const { server } = this;
    const s = server.find(name);
    const need = () => {
      if (!s) throw new HttpError(404, `${name} não está online.`);
      return s;
    };
    switch (action) {
      case 'coins': {
        const n = Math.trunc(Number(b.amount));
        if (!Number.isFinite(n) || n === 0 || Math.abs(n) > 1e9) throw new HttpError(400, 'Quantidade inválida.');
        if (s) server.economy.add(s, n, n > 0 ? 'presente da administração' : '');
        else {
          const rec = await server.players.load(name);
          if (!rec) throw new HttpError(404, `${name} nunca entrou aqui.`);
          server.economy.addOffline(rec, n);
          await server.players.save(rec);
        }
        server.log.info(`Painel: ${n > 0 ? '+' : ''}${n} moedas para ${name}`);
        break;
      }
      case 'kick':
        need().kick(b.reason ? String(b.reason).slice(0, 200) : 'Expulso por um administrador.');
        break;
      case 'ban':
        await server.lists.bans.add(name, { name, reason: b.reason ? String(b.reason).slice(0, 200) : undefined, by: 'painel' });
        s?.kick(`Você foi banido${b.reason ? `: ${b.reason}` : '.'}`);
        break;
      case 'op':
        await server.lists.ops.add(name, { name });
        s?.send({ t: 'op', v: true });
        s?.system('Agora você é administrador.');
        break;
      case 'deop':
        await server.lists.ops.remove(name);
        s?.send({ t: 'op', v: false });
        break;
      case 'send':
        await server.sendToWorld(need(), String(b.world ?? ''));
        break;
      case 'tp': {
        const p = Array.isArray(b.pos) ? b.pos.map(Number) : null;
        if (!p || p.length !== 3 || !p.every(Number.isFinite)) throw new HttpError(400, 'Informe x, y e z.');
        need().teleport(p);
        break;
      }
      case 'message':
        need().send({ t: 'chat', from: 'Painel', m: String(b.text ?? '').slice(0, 256), private: true });
        break;
    }
    server.log.info(`Painel: ${action} em ${name}`);
    return { ok: true };
  }

  _logStream(req, res) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    const send = (line) => res.write(`data: ${JSON.stringify(line)}\n\n`);
    for (const line of this.server.log.backlog()) send(line);
    const off = this.server.log.subscribe(send);
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    this.streams.add(res);
    req.on('close', () => {
      off();
      clearInterval(ping);
      this.streams.delete(res);
    });
  }
}
