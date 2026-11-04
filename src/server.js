// Servidor de jogo: HTTP (status) + WebSocket (protocolo JSON descrito em PROTOCOL.md).

import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { BLOCK_NAME_RE, PLAYER_NAME_RE, PROTOCOL_VERSION, WORLD_HEIGHT, chunkOf, regionOf } from './constants.js';
import { runCommand } from './commands.js';
import { loadLists } from './lists.js';
import { PlayerStore } from './players.js';
import { TokenBucket } from './ratelimit.js';
import { World } from './world.js';

const HELLO_TIMEOUT_MS = 10_000;
const MAX_DATA_BYTES = 64 * 1024;
const MAX_ERRORS = 20;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v) && Math.abs(v) <= 30_000_000;
const isVec = (a, n) => Array.isArray(a) && a.length === n && a.every(isNum);
const majorMinor = (v) => String(v).split('.').slice(0, 2).join('.');

class ClientError extends Error {}

class Session {
  constructor(server, ws, ip) {
    this.server = server;
    this.ws = ws;
    this.ip = ip;
    this.id = 0;
    this.name = null;
    this.record = null;
    this.playing = false;
    this.pos = null; // [x, y, z] dos pés; null até o primeiro "move" quando não há posição salva
    this.rot = [0, 0];
    this.flags = 0;
    this.lastMoveAt = 0;
    this.lastTeleportAt = 0;
    this.moved = false;
    this.data = {};
    this.errors = 0;
    this.queue = Promise.resolve();
    this.alive = true;
    const L = server.cfg.limits;
    this.blockBucket = new TokenBucket(L.blocksPerSecond, L.blockBurst);
    this.chatBucket = new TokenBucket(L.chatPerSecond, L.chatBurst);
    this.chunkBucket = new TokenBucket(L.chunkRequestsPerSecond, L.chunkRequestsPerSecond * 2);
  }

  get isOp() {
    return !!this.name && this.server.lists.ops.has(this.name);
  }

  send(msg) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg));
  }

  sendRaw(str) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(str);
  }

  system(m) {
    this.send({ t: 'chat', sys: true, m });
  }

  kick(reason) {
    this.send({ t: 'kick', reason });
    this.ws.close(4000, reason.slice(0, 120));
  }

  chunk() {
    return this.pos ? [chunkOf(Math.floor(this.pos[0])), chunkOf(Math.floor(this.pos[2]))] : null;
  }

  /** Distância em chunks (Chebyshev) até o chunk (cx, cz); Infinity sem posição. */
  chunkDist(cx, cz) {
    const c = this.chunk();
    return c ? Math.max(Math.abs(c[0] - cx), Math.abs(c[1] - cz)) : Infinity;
  }

  teleport(p, r) {
    this.pos = [...p];
    if (r) this.rot = [...r];
    this.lastTeleportAt = Date.now();
    this.lastMoveAt = Date.now();
    this.moved = true;
    this.send({ t: 'teleport', p: this.pos, r: r ?? undefined });
  }
}

export class GameServer {
  constructor(cfg, log) {
    this.cfg = cfg;
    this.log = log;
    this.sessions = new Set();
    this.byName = new Map(); // nome minúsculo -> sessão (só jogando)
    this.pendingNames = new Set();
    this.nextId = 1;
    this.whitelistOn = !!cfg.whitelist;
  }

  async start() {
    const { cfg } = this;
    this.lists = loadLists(cfg.dataDir);
    // OPS=nome1,nome2 (variável de ambiente): em hospedagens sem console é o jeito de ter o primeiro admin
    for (const name of cfg._ops ?? []) {
      if (PLAYER_NAME_RE.test(name) && !this.lists.ops.has(name)) await this.lists.ops.add(name, { name });
    }
    this.world = await World.open(
      cfg.world.dir,
      { name: cfg.world.name, seed: cfg.world.seed, mode: cfg.world.mode, type: cfg.world.type, gameVersion: cfg.gameVersion },
      this.log,
    );
    this.players = new PlayerStore(path.join(cfg.world.dir, 'players'));

    this.http = http.createServer((req, res) => this._http(req, res));
    this.wss = new WebSocketServer({
      server: this.http,
      maxPayload: cfg.limits.maxMessageBytes,
      perMessageDeflate: { threshold: 1024 },
    });
    this.wss.on('connection', (ws, req) => this._connection(ws, req));
    // o ws repete aqui os erros do servidor HTTP (ex.: porta em uso); sem ouvinte o processo cai
    // com stack trace em vez da mensagem do start()
    this.wss.on('error', () => {});

    await new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(cfg.port, cfg.host, () => {
        this.http.off('error', reject);
        resolve();
      });
    });
    this.port = this.http.address().port;
    this.log.info(`Servidor "${cfg.serverName}" ouvindo em ws://${cfg.host}:${this.port} (status em /status)`);

    let last = performance.now();
    this.tickTimer = setInterval(() => {
      const now = performance.now();
      this._tick((now - last) / 1000);
      last = now;
    }, 1000 / cfg.tickRate);
    this.timeTimer = setInterval(() => this.broadcast({ t: 'time', v: this.world.time }), 10_000);
    this.pingTimer = setInterval(() => this._heartbeat(), 15_000);
    this.saveTimer = setInterval(() => this.saveAll().catch((e) => this.log.error(`Autosave: ${e.message}`)), cfg.autosaveSeconds * 1000);
    return this;
  }

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------

  status() {
    const list = [...this.byName.values()].map((s) => s.name);
    return {
      name: this.cfg.serverName,
      motd: this.cfg.motd,
      protocol: PROTOCOL_VERSION,
      gameVersion: this.cfg.gameVersion,
      password: !!this.cfg.password,
      players: { online: list.length, max: this.cfg.maxPlayers, list },
      world: { name: this.world.meta.name, mode: this.world.meta.mode, type: this.world.meta.type },
    };
  }

  _http(req, res) {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/status') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(this.status()));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`${this.cfg.serverName} - servidor Voxelion. Conecte pelo jogo (WebSocket).\n`);
      return;
    }
    res.writeHead(404).end();
  }

  // ---------------------------------------------------------------------------
  // Conexões
  // ---------------------------------------------------------------------------

  _ip(req) {
    if (this.cfg.trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
    }
    return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  }

  _connection(ws, req) {
    const s = new Session(this, ws, this._ip(req));
    this.sessions.add(s);
    if (this.lists.ipBans.has(s.ip)) {
      s.kick('Seu IP está banido deste servidor.');
      return;
    }
    const helloTimer = setTimeout(() => !s.playing && s.kick('Tempo esgotado no login.'), HELLO_TIMEOUT_MS);
    ws.on('pong', () => (s.alive = true));
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return s.kick('Mensagens binárias não são aceitas.');
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return s.kick('JSON inválido.');
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return s.kick('Mensagem sem tipo.');
      // fila por sessão: mantém a ordem das edições mesmo com leitura de região assíncrona
      s.queue = s.queue.then(() => this._handle(s, msg)).catch((err) => this._onError(s, msg, err));
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      this.sessions.delete(s);
      // depois do que já estava na fila (ex.: o hello que ainda está autenticando)
      s.queue = s.queue.then(() => this._leave(s)).catch((err) => this.log.error(`Saída de ${s.name}: ${err.message}`));
    });
    ws.on('error', (err) => this.log.warn(`Conexão ${s.ip}: ${err.message}`));
  }

  _onError(s, msg, err) {
    if (err instanceof ClientError) {
      s.send({ t: 'error', m: err.message, ref: msg.t });
      if (++s.errors > MAX_ERRORS) s.kick('Erros demais.');
    } else {
      this.log.error(`Erro tratando "${msg.t}" de ${s.name ?? s.ip}: ${err.stack ?? err}`);
      s.send({ t: 'error', m: 'Erro interno do servidor.', ref: msg.t });
    }
  }

  async _handle(s, msg) {
    if (!s.playing) {
      if (msg.t !== 'hello') throw new ClientError('Envie "hello" primeiro.');
      return this._hello(s, msg);
    }
    switch (msg.t) {
      case 'move':
        return this._move(s, msg);
      case 'respawn':
        return this._respawn(s, msg);
      case 'want':
        return this._want(s, msg);
      case 'block':
        return this._block(s, msg);
      case 'blocks':
        return this._blocks(s, msg);
      case 'paint':
        return this._paint(s, msg);
      case 'chat':
        return this._chat(s, msg);
      case 'data':
        return this._data(s, msg);
      case 'ping':
        return s.send({ t: 'pong', n: msg.n });
      case 'hello':
        throw new ClientError('Já conectado.');
      default:
        throw new ClientError(`Tipo de mensagem desconhecido: ${String(msg.t).slice(0, 32)}`);
    }
  }

  async _hello(s, msg) {
    const { cfg } = this;
    if (msg.proto !== PROTOCOL_VERSION) {
      return s.kick(`Protocolo incompatível (servidor ${PROTOCOL_VERSION}, cliente ${msg.proto}).`);
    }
    if (cfg.strictVersion && majorMinor(msg.version) !== majorMinor(cfg.gameVersion)) {
      return s.kick(`Versão do jogo incompatível: o servidor usa ${cfg.gameVersion}, você está na ${msg.version}.`);
    }
    const name = String(msg.name ?? '');
    if (!PLAYER_NAME_RE.test(name)) return s.kick('Nome inválido (3 a 16 letras, números ou _).');
    const key = name.toLowerCase();
    if (cfg.password && msg.password !== cfg.password) return s.kick('Senha do servidor incorreta.');
    const ban = this.lists.bans.get(key);
    if (ban) return s.kick(`Você está banido${ban.reason ? `: ${ban.reason}` : '.'}`);
    if (this.whitelistOn && !this.lists.whitelist.has(key) && !this.lists.ops.has(key)) {
      return s.kick('Você não está na whitelist deste servidor.');
    }
    if (this.byName.has(key) || this.pendingNames.has(key)) return s.kick('Já existe alguém conectado com esse nome.');
    if (this.byName.size + this.pendingNames.size >= cfg.maxPlayers) return s.kick('Servidor cheio.');

    this.pendingNames.add(key);
    try {
      const auth = await this.players.authenticate(name, msg.token);
      if (!auth.ok) return s.kick(auth.reason);
      if (s.ws.readyState !== s.ws.OPEN) return; // desconectou enquanto autenticava
      const rec = auth.record;
      s.newToken = auth.newToken ?? null;
      rec.name = name;
      rec.lastJoin = new Date().toISOString();
      rec.lastIp = s.ip;
      await this.players.save(rec);

      s.id = this.nextId++;
      s.name = name;
      s.record = rec;
      s.pos = isVec(rec.pos, 3) ? rec.pos : this.world.spawnPoint();
      s.rot = isVec(rec.rot, 2) ? rec.rot : [0, 0];
      s.flags = rec.flags | 0;
      s.data = rec.data ?? {};
      s.lastMoveAt = Date.now();
      s.playing = true;
      this.byName.set(key, s);
    } finally {
      this.pendingNames.delete(key);
    }

    const others = [...this.byName.values()].filter((o) => o !== s);
    s.send({
      t: 'welcome',
      proto: PROTOCOL_VERSION,
      id: s.id,
      name: s.name,
      // só no primeiro login (ou depois de /resetauth): o cliente deve guardar por servidor
      token: s.newToken ?? undefined,
      server: { name: cfg.serverName, motd: cfg.motd },
      world: this.world.publicMeta(),
      time: this.world.time,
      dayMinutes: cfg.dayMinutes,
      viewDistance: cfg.viewDistance,
      op: s.isOp,
      you: { p: s.pos, r: s.rot, f: s.flags, data: s.data },
      players: others.map((o) => ({ id: o.id, name: o.name, p: o.pos, r: o.rot, f: o.flags })),
    });
    s.newToken = null;
    this.broadcast({ t: 'join', id: s.id, name: s.name, p: s.pos, r: s.rot, f: s.flags }, s);
    this.broadcast({ t: 'chat', sys: true, m: `${s.name} entrou no jogo.` }, s);
    this.log.info(`${s.name} entrou (${s.ip}), ${this.byName.size}/${cfg.maxPlayers} online`);
    if (cfg.motd) s.system(cfg.motd);
  }

  async _leave(s) {
    if (!s.playing) return;
    s.playing = false;
    this.byName.delete(s.name.toLowerCase());
    await this._savePlayer(s);
    this.broadcast({ t: 'leave', id: s.id });
    this.broadcast({ t: 'chat', sys: true, m: `${s.name} saiu do jogo.` });
    this.log.info(`${s.name} saiu, ${this.byName.size}/${this.cfg.maxPlayers} online`);
  }

  async _savePlayer(s) {
    if (!s.record) return;
    Object.assign(s.record, { pos: s.pos, rot: s.rot, flags: s.flags, data: s.data, lastSeen: new Date().toISOString() });
    await this.players.save(s.record);
  }

  // ---------------------------------------------------------------------------
  // Jogo
  // ---------------------------------------------------------------------------

  _move(s, msg) {
    if (!isVec(msg.p, 3) || msg.p[1] < -64 || msg.p[1] > WORLD_HEIGHT + 64) throw new ClientError('Posição inválida.');
    const now = Date.now();
    // logo depois de um teleporte do servidor o cliente ainda pode mandar a posição antiga
    if (now - s.lastTeleportAt < 1000 && s.pos && Math.hypot(msg.p[0] - s.pos[0], msg.p[1] - s.pos[1], msg.p[2] - s.pos[2]) > 4) return;
    if (!s.pos) s.firstPos = msg.p; // jogador novo: o cliente achou o chão sozinho; vale como spawn
    if (s.pos) {
      const dt = Math.max(0.05, (now - s.lastMoveAt) / 1000);
      const d = Math.hypot(msg.p[0] - s.pos[0], msg.p[1] - s.pos[1], msg.p[2] - s.pos[2]);
      if (d > this.cfg.maxSpeed * dt + 8) {
        this.log.warn(`${s.name} andou rápido demais (${d.toFixed(1)} blocos em ${dt.toFixed(2)} s), corrigido`);
        s.teleport(s.pos);
        return;
      }
    }
    s.pos = msg.p;
    if (isVec(msg.r, 2)) s.rot = msg.r;
    if (Number.isInteger(msg.f)) s.flags = msg.f & 0xffff;
    s.lastMoveAt = now;
    s.moved = true;
  }

  /**
   * Renascer depois de morrer: o salto até o spawn não passaria na checagem de velocidade.
   * Só vale para perto de um ponto conhecido: o spawn que o cliente salvou em "data", o spawn do
   * servidor, a primeira posição do jogador ou onde ele já está.
   */
  _respawn(s, msg) {
    if (!isVec(msg.p, 3)) throw new ClientError('Posição inválida.');
    const spots = [s.data?.spawn, this.world.spawnPoint(), s.firstPos, s.pos].filter((v) => isVec(v, 3));
    const near = spots.some((v) => Math.hypot(msg.p[0] - v[0], msg.p[2] - v[2]) <= 8 && Math.abs(msg.p[1] - v[1]) <= 64);
    if (!near) {
      this.log.warn(`${s.name} tentou renascer longe de qualquer spawn conhecido`);
      if (s.pos) s.teleport(s.pos);
      return;
    }
    s.pos = msg.p;
    s.lastMoveAt = Date.now();
    s.lastTeleportAt = Date.now(); // ignora posições antigas que ainda estejam a caminho
    s.moved = true;
  }

  async _want(s, msg) {
    if (!Array.isArray(msg.c) || msg.c.length > 256) throw new ClientError('"want" precisa de até 256 chunks.');
    const max = this.cfg.viewDistance + 2;
    for (const c of msg.c) {
      if (!Array.isArray(c) || !isInt(c[0]) || !isInt(c[1])) continue;
      if (!s.chunkBucket.take()) throw new ClientError('Pedidos de chunk rápidos demais.');
      const [cx, cz] = c;
      // sem posição conhecida ainda, só deixa pedir em volta do spawn/0,0
      const dist = s.pos ? s.chunkDist(cx, cz) : Math.max(Math.abs(cx), Math.abs(cz));
      if (dist > max) continue;
      s.send({ t: 'chunk', cx, cz, ...(await this.world.chunkPayload(cx, cz)) });
    }
  }

  _checkEdit(s, x, y, z) {
    if (!isInt(x) || !isInt(y) || !isInt(z) || y < 0 || y >= WORLD_HEIGHT) return 'Posição fora do mundo.';
    if (s.isOp) return null;
    if (!s.pos) return 'Posição do jogador desconhecida.';
    const eye = [s.pos[0], s.pos[1] + 1.6, s.pos[2]];
    const d = Math.hypot(x + 0.5 - eye[0], y + 0.5 - eye[1], z + 0.5 - eye[2]);
    if (d > this.cfg.reach + 1.5) return 'Longe demais.';
    return null;
  }

  async _block(s, msg) {
    const { x, y, z, b } = msg;
    if (typeof b !== 'string' || !BLOCK_NAME_RE.test(b)) throw new ClientError('Nome de bloco inválido.');
    const why = this._checkEdit(s, x, y, z) ?? (s.blockBucket.take() ? null : 'Rápido demais.');
    if (why) return s.send({ t: 'block_reject', x, y, z, why });
    await this.world.setBlock(x, y, z, b);
    this._broadcastNear(chunkOf(x), chunkOf(z), { t: 'block', x, y, z, b, by: s.id }, s);
  }

  /** Edição em massa (ferramentas do editor): só ops ou mundo criativo. */
  async _blocks(s, msg) {
    if (!s.isOp && this.world.meta.mode !== 1) throw new ClientError('Edição em massa só no criativo ou para ops.');
    const l = msg.l;
    if (!Array.isArray(l) || l.length === 0 || l.length > this.cfg.limits.maxBatchBlocks) {
      throw new ClientError(`"blocks" precisa de 1 a ${this.cfg.limits.maxBatchBlocks} itens.`);
    }
    if (!s.isOp && !s.blockBucket.take(Math.min(l.length / 20, this.cfg.limits.blockBurst))) {
      return s.send({ t: 'error', m: 'Rápido demais.', ref: 'blocks' });
    }
    const applied = [];
    const rejected = [];
    for (const it of l) {
      if (!Array.isArray(it) || it.length !== 4) continue;
      const [x, y, z, b] = it;
      const bad = typeof b !== 'string' || !BLOCK_NAME_RE.test(b) || this._checkEdit(s, x, y, z) === 'Posição fora do mundo.';
      if (bad) {
        rejected.push(x, y, z);
        continue;
      }
      await this.world.setBlock(x, y, z, b);
      applied.push(it);
    }
    if (rejected.length) s.send({ t: 'blocks_reject', l: rejected });
    if (applied.length) {
      // manda para quem está perto de qualquer um dos blocos alterados
      const out = JSON.stringify({ t: 'blocks', l: applied, by: s.id });
      const range = this.cfg.viewDistance + 3; // o cliente mantém chunks até 2 além da visão
      for (const o of this.byName.values()) {
        if (o === s) continue;
        if (applied.some(([x, , z]) => o.chunkDist(chunkOf(x), chunkOf(z)) <= range)) o.sendRaw(out);
      }
    }
  }

  async _paint(s, msg) {
    const { x, y, z, f, c } = msg;
    if (!Number.isInteger(f) || f < 0 || f > 5) throw new ClientError('Face inválida.');
    const color = c === null ? null : c;
    if (color !== null && !(Array.isArray(color) && color.length === 4 && color.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))) {
      throw new ClientError('Cor inválida (esperado [r, g, b, a] de 0 a 255).');
    }
    const why = this._checkEdit(s, x, y, z) ?? (s.blockBucket.take() ? null : 'Rápido demais.');
    if (why) return s.send({ t: 'paint_reject', x, y, z, f, why });
    await this.world.paint(x, y, z, f, color);
    this._broadcastNear(chunkOf(x), chunkOf(z), { t: 'paint', x, y, z, f, c: color, by: s.id }, s);
  }

  async _chat(s, msg) {
    const m = String(msg.m ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 256);
    if (!m) return;
    if (!s.chatBucket.take()) return s.system('Calma! Você está mandando mensagens rápido demais.');
    if (m.startsWith('/')) {
      this.log.info(`${s.name} usou: ${m}`);
      return runCommand(this, s, m.slice(1));
    }
    this.log.chat(`<${s.name}> ${m}`);
    this.broadcast({ t: 'chat', from: s.name, id: s.id, m });
  }

  /** Estado do jogador que só o cliente entende (inventário, vida, fome...), salvo pelo servidor. */
  _data(s, msg) {
    if (!msg.d || typeof msg.d !== 'object' || Array.isArray(msg.d)) throw new ClientError('"data" precisa de um objeto.');
    if (JSON.stringify(msg.d).length > MAX_DATA_BYTES) throw new ClientError('Dados do jogador grandes demais.');
    s.data = msg.d;
  }

  // ---------------------------------------------------------------------------
  // Envio
  // ---------------------------------------------------------------------------

  broadcast(msg, except = null) {
    const out = JSON.stringify(msg);
    for (const o of this.byName.values()) if (o !== except) o.sendRaw(out);
  }

  _broadcastNear(cx, cz, msg, except = null) {
    const out = JSON.stringify(msg);
    const range = this.cfg.viewDistance + 3; // o cliente mantém chunks até 2 além da visão
    for (const o of this.byName.values()) {
      if (o !== except && o.chunkDist(cx, cz) <= range) o.sendRaw(out);
    }
  }

  _tick(dt) {
    this.world.tick(dt, this.cfg.dayMinutes);
    const moved = [...this.byName.values()].filter((s) => s.moved && s.pos);
    if (!moved.length) return;
    for (const s of moved) s.moved = false;
    const range = this.cfg.entityDistance;
    for (const o of this.byName.values()) {
      const l = [];
      for (const s of moved) {
        if (s === o) continue;
        const c = s.chunk();
        if (o.chunkDist(c[0], c[1]) > range) continue;
        l.push(s.id, +s.pos[0].toFixed(3), +s.pos[1].toFixed(3), +s.pos[2].toFixed(3), +s.rot[0].toFixed(3), +s.rot[1].toFixed(3), s.flags);
      }
      if (l.length) o.send({ t: 'moves', l });
    }
  }

  _heartbeat() {
    for (const s of this.sessions) {
      if (!s.alive) {
        s.ws.terminate();
        continue;
      }
      s.alive = false;
      s.ws.ping();
    }
  }

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  find(name) {
    return this.byName.get(String(name).toLowerCase()) ?? null;
  }

  async saveAll() {
    for (const s of this.byName.values()) await this._savePlayer(s);
    const n = await this.world.save();
    const needed = (rx, rz) =>
      [...this.byName.values()].some((s) => {
        const c = s.chunk();
        return c && Math.abs(regionOf(c[0]) - rx) <= 1 && Math.abs(regionOf(c[1]) - rz) <= 1;
      });
    this.world.unloadIdle(needed);
    return n;
  }

  async stop(reason = 'Servidor desligando.') {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      this.log.info('Desligando...');
      clearInterval(this.tickTimer);
      clearInterval(this.timeTimer);
      clearInterval(this.pingTimer);
      clearInterval(this.saveTimer);
      const all = [...this.sessions];
      for (const s of all) s.kick(reason);
      await new Promise((r) => setTimeout(r, all.length ? 300 : 0)); // deixa a mensagem de kick sair
      for (const s of all) s.ws.terminate();
      // espera as filas pendentes e as saídas (que salvam o jogador)
      await Promise.all(all.map((s) => s.queue));
      for (const s of [...this.byName.values()]) await this._leave(s);
      await this.world.save();
      await new Promise((r) => this.wss.close(() => r()));
      const closed = new Promise((r) => this.http.close(() => r()));
      this.http.closeAllConnections();
      await closed;
      this.log.info('Mundo salvo. Até mais!');
    })();
    return this.stopping;
  }
}
