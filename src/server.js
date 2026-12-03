// Servidor de jogo: HTTP (status + painel) + WebSocket (protocolo JSON descrito em PROTOCOL.md).
// Vários mundos: cada sessão está em um (s.world); posições, blocos e entradas/saídas só vão para
// quem está no mesmo mundo. O chat é do servidor todo.

import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { AdminPanel } from './admin.js';
import { applySettings, loadSettings } from './config.js';
import { BLOCK_NAME_RE, PLAYER_NAME_RE, PROTOCOL_VERSION, WORLD_HEIGHT, chunkOf, regionOf } from './constants.js';
import { runCommand } from './commands.js';
import { loadLists } from './lists.js';
import { Accounts } from './accounts.js';
import { GameAccounts, TokenError } from './game_accounts.js';
import { Economy } from './economy.js';
import { HudManager } from './hud.js';
import { createMinigame } from './minigames/index.js';
import { Backups, checkVolume } from './persistence.js';
import { PlayerStore } from './players.js';
import { TokenBucket } from './ratelimit.js';
import { WorldManager } from './worlds.js';

const HELLO_TIMEOUT_MS = 10_000;
const MAX_DATA_BYTES = 64 * 1024;
const MAX_ERRORS = 20;
const PORTAL_COOLDOWN_MS = 3000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v) && Math.abs(v) <= 30_000_000;
export const isVec = (a, n) => Array.isArray(a) && a.length === n && a.every(isNum);
const majorMinor = (v) => String(v).split('.').slice(0, 2).join('.');
const inBox = (p, b) => p[0] >= b.min[0] && p[0] <= b.max[0] + 1 && p[1] >= b.min[1] && p[1] <= b.max[1] + 1 && p[2] >= b.min[2] && p[2] <= b.max[2] + 1;

export class ClientError extends Error {}

class Session {
  constructor(server, ws, ip) {
    this.server = server;
    this.ws = ws;
    this.ip = ip;
    this.id = 0;
    this.name = null;
    this.record = null;
    this.playing = false;
    this.world = null;
    this.epoch = 0; // muda a cada troca de mundo
    this.awaitingReady = false; // trocou de mundo e o cliente ainda não confirmou
    this.pos = null; // [x, y, z] dos pés; null até o primeiro "move" quando não há posição salva
    this.rot = [0, 0];
    this.flags = 0;
    this.lastMoveAt = 0;
    this.lastTeleportAt = 0;
    this.lastPortalAt = 0;
    this.moved = false;
    this.data = {};
    this.errors = 0;
    this.queue = Promise.resolve();
    this.alive = true;
    this.ping = 0;
    this.latency = 0;
    this.pingStart = 0;
    this.lastPingAt = 0;
    this.kind = 'voxelion';
    this.gameHud = null;
    this.hudSent = null;
    const L = server.cfg.limits;
    this.blockBucket = new TokenBucket(L.blocksPerSecond, L.blockBurst);
    this.chatBucket = new TokenBucket(L.chatPerSecond, L.chatBurst);
    this.chunkBucket = new TokenBucket(L.chunkRequestsPerSecond * 2, L.chunkRequestsPerSecond * 4);
    this.menuBucket = new TokenBucket(6, 12);
    this.menuOpen = null;
  }

  get isOp() {
    return !!this.name && this.server.lists.ops.has(this.name);
  }

  get open() {
    return this.ws.readyState === this.ws.OPEN;
  }

  send(msg) {
    if (this.open) this.ws.send(JSON.stringify(msg));
  }

  sendRaw(str) {
    if (this.open) this.ws.send(str);
  }

  system(m) {
    this.send({ t: 'chat', sys: true, m });
  }

  kick(reason) {
    this.send({ t: 'kick', reason });
    this.ws.close(4000, reason.slice(0, 120));
  }

  terminate() {
    this.ws.terminate();
  }

  chunk() {
    return this.pos ? [chunkOf(Math.floor(this.pos[0])), chunkOf(Math.floor(this.pos[2]))] : null;
  }

  /** Distância em chunks (Chebyshev) até o chunk (cx, cz); Infinity sem posição. */
  chunkDist(cx, cz) {
    const c = this.chunk();
    return c ? Math.max(Math.abs(c[0] - cx), Math.abs(c[1] - cz)) : Infinity;
  }

  /**
   * Move o jogador. ground: o servidor não conhece o terreno gerado; o cliente põe o jogador no
   * chão da coluna x, z e a primeira posição perto dela vale, seja qual for a altura.
   */
  teleport(p, r, { ground = false } = {}) {
    this.pos = [...p];
    if (r) this.rot = [...r];
    this.lastTeleportAt = Date.now();
    this.lastMoveAt = Date.now();
    this.moved = true;
    this.groundAt = ground ? { x: p[0], z: p[2], until: Date.now() + 15_000 } : null;
    this.send({ t: 'teleport', p: this.pos, r: r ?? undefined, ground: ground || undefined });
  }

  /**
   * Placar do minigame na lateral (null tira e volta o placar geral). O servidor junta logo e
   * rodapé e só envia quando muda (src/hud.js).
   */
  hud(title, lines) {
    this.gameHud = title === null || title === undefined ? null : { title: String(title), lines: (lines ?? []).map(String) };
    this.server.hudManager.refresh(this);
  }

  /** Título grande no meio da tela. */
  title(text, sub = '', seconds = 3) {
    this.send({ t: 'title', text, sub, time: seconds });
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
    this.games = new Map(); // id do mundo -> minigame rodando
    this.hudManager = new HudManager(this);
    this.economy = new Economy(this);
    this.startedAt = Date.now();
  }

  async start() {
    const { cfg } = this;
    applySettings(cfg, loadSettings(cfg)); // o que foi mudado pelo painel vale sobre o config
    this.whitelistOn = !!cfg.whitelist;
    this.lists = loadLists(cfg.dataDir);
    // OPS=nome1,nome2 (variável de ambiente): em hospedagens sem console é o jeito de ter o primeiro admin
    for (const name of cfg._ops ?? []) {
      if (PLAYER_NAME_RE.test(name) && !this.lists.ops.has(name)) await this.lists.ops.add(name, { name });
    }
    // na nuvem: sem volume persistente os mundos somem no próximo deploy (REQUIRE_VOLUME=true barra)
    this.storage = checkVolume(cfg, this.log);
    if (!cfg.backups.dir) cfg.backups.dir = path.join(path.dirname(cfg.worldsDir), 'backups');
    this.worlds = new WorldManager(cfg, this.log);
    await this.worlds.load();
    // contas e perfis no banco SQLite (data/voxelion.db); aberto antes do backup de início
    this.accounts = new Accounts(this, path.join(cfg.dataDir, 'voxelion.db')).open();
    this.gameAccounts = new GameAccounts({ projectId: cfg.gameAccounts?.projectId });
    this.backups = new Backups(this);
    // backup antes de os minigames (código novo do deploy) mexerem nos mundos
    if (cfg.backups.enabled && cfg.backups.onStart) await this.backups.run('ao iniciar');
    this.backups.start();
    for (const w of this.worlds.list()) this._attachGame(w);
    this.players = new PlayerStore(path.join(cfg.dataDir, 'players'), path.join(cfg.world.dir, 'players'));
    // contas e perfis no banco SQLite (data/voxelion.db): o perfil do banco vale sobre o arquivo
    this.players.onLoad = (rec) => {
      const row = this.accounts.get(rec.name);
      if (row?.profile) rec.profile = row.profile;
    };
    this.players.onSave = (rec) => {
      try {
        this.accounts.saveProfile(rec);
      } catch (err) {
        this.log.error(`Banco de dados: perfil de ${rec.name} não foi gravado: ${err.message}`);
      }
    };
    this.admin = new AdminPanel(this);

    this.http = http.createServer((req, res) => this._http(req, res));
    const deflateConfig = cfg.noDeflate ? false : {
      threshold: 2048,
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      zlibDeflateOptions: { level: 1 },
    };
    this.wss = new WebSocketServer({
      server: this.http,
      maxPayload: cfg.limits.maxMessageBytes,
      perMessageDeflate: deflateConfig,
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
    this.log.info(
      `Servidor "${cfg.serverName}" ouvindo em ws://${cfg.host}:${this.port} (status em /status, painel em /admin${cfg.admin.password ? '' : ' - desligado: defina ADMIN_PASSWORD'})`,
    );
    this.log.info(`Mundos: ${this.worlds.list().map((w) => w.id).join(', ')} (entrada: ${this.worlds.default().id})`);

    let last = performance.now();
    this.tickTimer = setInterval(() => {
      const now = performance.now();
      this._tick((now - last) / 1000);
      last = now;
    }, 1000 / cfg.tickRate);
    this.timeTimer = setInterval(() => {
      for (const w of this.worlds.list()) this.broadcastWorld(w, { t: 'time', v: w.time, lock: w.alwaysDay || undefined });
    }, 10_000);
    this.pingTimer = setInterval(() => this._heartbeat(), 15_000);
    this.saveTimer = setInterval(() => this.saveAll().catch((e) => this.log.error(`Autosave: ${e.message}`)), cfg.autosaveSeconds * 1000);
    await this.onStarted?.();
    return this;
  }

  /** Compatibilidade: código antigo usava server.world (um mundo só). */
  get world() {
    return this.worlds.default();
  }

  _attachGame(w) {
    this.games.get(w.id)?.stop();
    this.games.delete(w.id);
    const type = w.settings.minigame?.type;
    if (!type) return;
    const game = createMinigame(type, this, w);
    if (game) {
      this.games.set(w.id, game);
      this.log.info(`Minigame ${type} ativo no mundo "${w.id}"`);
    } else {
      this.log.warn(`Mundo "${w.id}": minigame desconhecido "${type}"`);
    }
  }

  /** Recarrega o minigame de um mundo (o painel mudou as opções). */
  restartGame(w) {
    const inWorld = this.playersIn(w);
    for (const s of inWorld) this.games.get(w.id)?.onLeave(s);
    this._attachGame(w);
    for (const s of inWorld) this.games.get(w.id)?.onJoin(s);
  }

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------

  status() {
    const list = [...this.byName.values()].map((s) => s.name);
    const w = this.worlds.default();
    return {
      name: this.cfg.serverName,
      motd: this.cfg.motd,
      protocol: PROTOCOL_VERSION,
      gameVersion: this.cfg.gameVersion,
      password: !!this.cfg.password,
      players: { online: list.length, max: this.cfg.maxPlayers, list, pings: Object.fromEntries([...this.byName.values()].map((s) => [s.name, s.ping || s.latency || 0])) },
      world: { id: w.id, name: w.meta.name, mode: w.meta.mode, type: w.meta.type },
      worlds: this.worlds.list().map((o) => ({ id: o.id, name: o.meta.name, players: this.playersIn(o).length, minigame: o.settings.minigame?.type ?? null })),
    };
  }

  _http(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/api/admin/')) {
      this.admin.handle(req, res, url).catch((err) => {
        this.log.error(`Painel ${req.method} ${url.pathname}: ${err.stack ?? err}`);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Erro interno.' }));
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/status') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(this.status()));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`${this.cfg.serverName} - servidor Voxelion. Conecte pelo jogo (WebSocket). Painel: /admin\n`);
      return;
    }
    res.writeHead(404).end();
  }

  // ---------------------------------------------------------------------------
  // Conexões
  // ---------------------------------------------------------------------------

  ipOf(req) {
    if (this.cfg.trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
    }
    return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  }

  _connection(ws, req) {
    try {
      if (req?.socket?.setNoDelay) {
        req.socket.setNoDelay(true);
        req.socket.setKeepAlive(true, 10000);
      }
      if (ws._socket?.setNoDelay) {
        ws._socket.setNoDelay(true);
        ws._socket.setKeepAlive(true, 10000);
      }
    } catch {}
    const s = new Session(this, ws, this.ipOf(req));
    this.sessions.add(s);
    if (this.lists.ipBans.has(s.ip)) {
      s.kick('Seu IP está banido deste servidor.');
      return;
    }
    const helloTimer = setTimeout(() => !s.playing && s.kick('Tempo esgotado no login.'), HELLO_TIMEOUT_MS);
    ws.on('pong', () => {
      s.alive = true;
      if (s.pingStart > 0) {
        s.latency = Math.max(0, Math.round(performance.now() - s.pingStart));
        s.ping = s.latency;
      }
    });
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return s.kick('Mensagens binárias não são aceitas.');
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return s.kick('JSON inválido.');
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return s.kick('Mensagem sem tipo.');
      if (msg.t === 'ping') {
        s.lastPingAt = Date.now();
        s.send({ t: 'pong', n: msg.n });
        return;
      }
      this.enqueue(s, msg);
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      this.disconnected(s);
    });
    ws.on('error', (err) => this.log.warn(`Conexão ${s.ip}: ${err.message}`));
  }

  /** Fila por sessão: mantém a ordem das edições mesmo com leitura de região assíncrona. */
  enqueue(s, msg) {
    s.queue = s.queue.then(() => this._handle(s, msg)).catch((err) => this._onError(s, msg, err));
  }

  disconnected(s) {
    this.sessions.delete(s);
    // depois do que já estava na fila (ex.: o hello que ainda está autenticando)
    s.queue = s.queue.then(() => this._leave(s)).catch((err) => this.log.error(`Saída de ${s.name}: ${err.message}`));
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
    // trocou de mundo: o que o cliente mandou antes de saber disso é do mundo anterior
    if (s.awaitingReady && !['ready', 'chat', 'ping', 'menu_open', 'menu_click'].includes(msg.t)) return;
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
      case 'ready':
        if (msg.epoch === s.epoch) s.awaitingReady = false;
        return;
      case 'ping':
        return s.send({ t: 'pong', n: msg.n });
      case 'menu_open':
      case 'menu_click':
        return this._menuMsg(s, msg);
      case 'hello':
        throw new ClientError('Já conectado.');
      default:
        throw new ClientError(`Tipo de mensagem desconhecido: ${String(msg.t).slice(0, 32)}`);
    }
  }

  /** Confere nome, senha, ban, whitelist e vagas. Devolve o motivo da recusa ou null. */
  checkJoin(name, password, ip) {
    const { cfg } = this;
    if (!PLAYER_NAME_RE.test(name)) return 'Nome inválido (3 a 16 letras, números ou _).';
    const key = name.toLowerCase();
    if (cfg.password && password !== cfg.password) return 'Senha do servidor incorreta.';
    const ban = this.lists.bans.get(key);
    if (ban) return `Você está banido${ban.reason ? `: ${ban.reason}` : '.'}`;
    if (ip && this.lists.ipBans.has(ip)) return 'Seu IP está banido deste servidor.';
    if (this.whitelistOn && !this.lists.whitelist.has(key) && !this.lists.ops.has(key)) {
      return 'Você não está na whitelist deste servidor.';
    }
    if (this.byName.has(key) || this.pendingNames.has(key)) return 'Já existe alguém conectado com esse nome.';
    if (this.byName.size + this.pendingNames.size >= cfg.maxPlayers) return 'Servidor cheio.';
    return null;
  }

  async _hello(s, msg) {
    const { cfg } = this;
    if (msg.proto !== PROTOCOL_VERSION) {
      return s.kick(`Protocolo incompatível (servidor ${PROTOCOL_VERSION}, cliente ${msg.proto}).`);
    }
    if (cfg.strictVersion && majorMinor(msg.version) !== majorMinor(cfg.gameVersion)) {
      return s.kick(`Versão do jogo incompatível: o servidor usa ${cfg.gameVersion}, você está na ${msg.version}.`);
    }
    // conta do jogo (padrão): o nome vem da conta (Firebase), conferida pelo ID token; sem senha
    let account = null;
    if (cfg.gameAccounts?.required) {
      if (!msg.idToken) return s.kick('Entre com a conta do jogo: abra o The Sole Architect pelo launcher.');
      try {
        account = await this.gameAccounts.verify(String(msg.idToken));
      } catch (err) {
        if (err instanceof TokenError) {
          this.log.warn(`Conta do jogo recusada (${s.ip}): ${err.message}`);
          return s.kick('Conta do jogo inválida ou expirada. Feche o jogo e abra de novo pelo launcher.');
        }
        this.log.error(`Não deu para conferir a conta do jogo: ${err.message}`);
        return s.kick('O servidor não conseguiu conferir sua conta agora. Tente de novo em instantes.');
      }
      if (!s.open) return;
      if (cfg.gameAccounts.requireVerifiedEmail && !account.emailVerified) {
        return s.kick('Confirme o e-mail da sua conta (no launcher, aba Conta) antes de entrar.');
      }
      if (!PLAYER_NAME_RE.test(account.name)) {
        return s.kick('Sua conta não tem um nome de jogador válido. Escolha um no launcher, na aba Conta.');
      }
    }
    const name = account ? account.name : String(msg.name ?? '');
    const why = this.checkJoin(name, msg.password, null);
    if (why) return s.kick(why);
    if (account) {
      // trocar de nome no launcher não tira um ban
      const prev = this.players.nameForUid(account.uid);
      const ban = prev && prev !== name.toLowerCase() ? this.lists.bans.get(prev) : null;
      if (ban) return s.kick(`Você está banido${ban.reason ? `: ${ban.reason}` : '.'}`);
    }
    const key = name.toLowerCase();

    this.pendingNames.add(key);
    try {
      const auth = account
        ? await this.players.authenticateAccount(name, account.uid, msg.token)
        : await this.players.authenticate(name, msg.token);
      if (!auth.ok) return s.kick(auth.reason);
      if (!s.open) return; // desconectou enquanto autenticava
      if (auth.renamedFrom) this.log.info(`${auth.renamedFrom} agora se chama ${name} (mesma conta do jogo)`);
      s.newToken = auth.newToken ?? null;
      s.uid = account?.uid ?? null;
      await this.admit(s, name, auth.record);
    } finally {
      this.pendingNames.delete(key);
    }
  }

  /** Jogador autenticado entra no servidor (Voxelion ou Minecraft). */
  async admit(s, name, rec) {
    rec.name = name;
    rec.lastJoin = new Date().toISOString();
    rec.lastIp = s.ip;
    this._migrateRecord(rec);
    s.id = this.nextId++;
    s.name = name;
    s.record = rec;
    s.playing = true;
    this.economy.profile(rec); // cria o perfil antes de registrar no banco
    try {
      const row = this.accounts.touch(rec, s.ip);
      if (row?.profile) rec.profile = row.profile;
      s.hasAccount = !!s.uid || !!row?.hasPassword;
    } catch (err) {
      this.log.error(`Banco de dados: login de ${name} não foi registrado: ${err.message}`);
    }
    this.byName.set(name.toLowerCase(), s);
    await this.players.save(rec);
    // sempre entra pelo mundo de entrada (lobby); a posição salva em cada mundo vale ao voltar a ele
    await this._enterWorld(s, this.worlds.default(), { welcome: true });
    const prof = this.economy.profile(rec);
    prof.stats.joins = (prof.stats.joins ?? 0) + 1;
    this.broadcast({ t: 'chat', sys: true, m: this.economy.joinMessage(rec, s.name) }, s);
    this.log.info(`${s.name} entrou (${s.ip}${s.kind === 'minecraft' ? ', Minecraft' : ''}), ${this.byName.size}/${this.cfg.maxPlayers} online`);
    if (this.cfg.motd) s.system(this.cfg.motd);
    this.hudManager.welcome(s);
  }

  /** Registros de antes dos vários mundos guardavam pos/rot/data na raiz: passam para o mundo antigo. */
  _migrateRecord(rec) {
    if (rec.worlds) return;
    rec.worlds = {};
    if (rec.pos || rec.data) {
      const legacyId = path.basename(this.cfg.world.dir).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 32) || 'world';
      const id = this.worlds.get(legacyId) ? legacyId : this.worlds.default().id;
      rec.worlds[id] = { pos: rec.pos, rot: rec.rot, flags: rec.flags, data: rec.data };
      delete rec.pos;
      delete rec.rot;
      delete rec.flags;
      delete rec.data;
    }
  }

  _storeWorldState(s) {
    if (!s.record || !s.world) return;
    s.record.worlds ??= {};
    s.record.worlds[s.world.id] = { pos: s.pos, rot: s.rot, flags: s.flags, data: s.data };
    s.record.world = s.world.id;
  }

  _welcomePayload(s) {
    const w = s.world;
    const others = this.playersIn(w).filter((o) => o !== s);
    return {
      proto: PROTOCOL_VERSION,
      id: s.id,
      name: s.name,
      epoch: s.epoch,
      server: { name: this.cfg.serverName, motd: this.cfg.motd },
      world: w.publicMeta(),
      spawn: w.spawnPoint(),
      worlds: this.worlds.list().map((o) => ({ id: o.id, name: o.meta.name })),
      time: w.time,
      dayMinutes: this.cfg.dayMinutes,
      viewDistance: this.cfg.viewDistance,
      op: s.isOp,
      you: { p: s.pos, r: s.rot, f: s.flags, data: s.data },
      players: others.map((o) => ({ id: o.id, name: o.name, p: o.pos, r: o.rot, f: o.flags, ...this.economy.look(o) })),
      portals: this.portalsPayload(w),
    };
  }

  /**
   * Portais do mundo para o jogo desenhar (superfície animada, partículas, nome do destino).
   * axis: 'x' = a moldura se estende em x (o portal é atravessado em z); 'z' = o contrário.
   */
  portalsPayload(w) {
    return (w.settings.portals ?? []).map((pt) => {
      const t = this.worlds.get(pt.target);
      return { min: pt.min, max: pt.max, axis: pt.axis ?? null, label: pt.label && pt.label !== pt.target ? pt.label : t?.meta.name ?? pt.target, target: pt.target, name: t?.meta.name ?? null, players: t ? this.playersIn(t).length : 0 };
    });
  }

  /** A contagem "N jogando" em cima dos portais mudou: avisa os mundos com portais. */
  _portalCounts(except) {
    for (const w of this.worlds.list()) {
      if (!w.settings.portals?.length) continue;
      const l = this.portalsPayload(w);
      for (const o of this.playersIn(w)) if (o !== except && !o.awaitingReady) o.send({ t: 'portals', l });
    }
  }

  /** Atualiza os portais de quem está no mundo (painel mudou, ou mudou a contagem de jogadores). */
  sendPortals(w) {
    this.broadcastWorld(w, { t: 'portals', l: this.portalsPayload(w) });
  }

  /**
   * Coloca a sessão num mundo. welcome: primeira entrada (manda "welcome"); senão manda "world"
   * e espera o "ready" do cliente (que recarrega a cena).
   * at: posição forçada (portal/minigame); sem ela, a última posição neste mundo ou o spawn.
   */
  async _enterWorld(s, w, { welcome = false, at = null } = {}) {
    const st = s.record.worlds?.[w.id] ?? {};
    s.world = w;
    s.epoch++;
    s.pos = at ?? (isVec(st.pos, 3) ? st.pos : w.spawnPoint());
    s.rot = isVec(st.rot, 2) ? st.rot : [0, 0];
    s.flags = st.flags | 0;
    s.data = st.data ?? {};
    s.firstPos = null;
    s.lastMoveAt = Date.now();
    s.lastTeleportAt = 0; // movimentos do mundo anterior já são descartados até o "ready"
    s.lastPortalAt = Date.now(); // não cai de volta num portal ao chegar
    s.moved = false;
    s.record.world = w.id;
    if (welcome) {
      // só no primeiro login (ou depois de /resetauth): o cliente deve guardar por servidor
      s.send({ t: 'welcome', token: s.newToken ?? undefined, ...this._welcomePayload(s) });
      s.newToken = null;
    } else {
      s.awaitingReady = true;
      s.send({ t: 'world', ...this._welcomePayload(s) });
    }
    this.broadcastWorld(w, { t: 'join', id: s.id, name: s.name, p: s.pos, r: s.rot, f: s.flags, ...this.economy.look(s) }, s);
    const game = this.games.get(w.id);
    s.gameHud = null;
    this.hudManager.reset(s); // o cliente limpa o placar ao trocar de cena
    this._portalCounts(s);
    if (game) Promise.resolve(game.onJoin(s)).catch((e) => this.log.error(`Minigame ${w.id} (entrada de ${s.name}): ${e.stack ?? e}`));
  }

  _leaveWorld(s) {
    const w = s.world;
    if (!w) return;
    this.games.get(w.id)?.onLeave(s);
    this._storeWorldState(s);
    this.broadcastWorld(w, { t: 'leave', id: s.id }, s);
    s.hud(null);
    this._portalCounts(s);
  }

  /** Leva o jogador para outro mundo (comando, portal, painel, minigame). */
  async sendToWorld(s, worldOrId, at = null) {
    const w = typeof worldOrId === 'string' ? this.worlds.get(worldOrId) : worldOrId;
    if (!w) throw new Error(`Mundo "${worldOrId}" não existe.`);
    if (!s.playing) return;
    if (w === s.world && !at) return;
    this._leaveWorld(s);
    await this.players.save(s.record);
    await this._enterWorld(s, w, { at });
    this.log.info(`${s.name} foi para o mundo "${w.id}"`);
  }

  async _leave(s) {
    if (!s.playing) return;
    s.playing = false;
    this.byName.delete(s.name.toLowerCase());
    this._leaveWorld(s);
    await this._savePlayer(s);
    this.broadcast({ t: 'chat', sys: true, m: `${s.name} saiu do jogo.` });
    this.log.info(`${s.name} saiu, ${this.byName.size}/${this.cfg.maxPlayers} online`);
  }

  async _savePlayer(s) {
    if (!s.record) return;
    this._storeWorldState(s);
    s.record.lastSeen = new Date().toISOString();
    await this.players.save(s.record);
  }

  playersIn(w) {
    return [...this.byName.values()].filter((o) => o.world === w);
  }

  // ---------------------------------------------------------------------------
  // Jogo
  // ---------------------------------------------------------------------------

  _move(s, msg) {
    if (!isVec(msg.p, 3) || msg.p[1] < -64 || msg.p[1] > WORLD_HEIGHT + 64) throw new ClientError('Posição inválida.');
    const now = Date.now();
    const g = s.groundAt;
    let landed = false;
    if (g && now < g.until && Math.abs(msg.p[0] - g.x) <= 3 && Math.abs(msg.p[2] - g.z) <= 3) {
      s.groundAt = null; // o cliente achou o chão: aceita a altura que ele mandou
      landed = true;
    } else if (g && now >= g.until) s.groundAt = null;
    // logo depois de um teleporte do servidor o cliente ainda pode mandar a posição antiga
    if (!landed && now - s.lastTeleportAt < 1000 && s.pos && Math.hypot(msg.p[0] - s.pos[0], msg.p[1] - s.pos[1], msg.p[2] - s.pos[2]) > 4) return;
    if (!s.pos) s.firstPos = msg.p; // jogador novo: o cliente achou o chão sozinho; vale como spawn
    if (s.pos && !landed) {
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
    this._afterMove(s);
  }

  /** Vazio, portais e minigame. */
  _afterMove(s) {
    const w = s.world;
    const st = w.settings;
    if (isNum(st.voidY) && s.pos[1] < st.voidY) {
      const game = this.games.get(w.id);
      const back = game?.respawnPoint?.(s) ?? w.spawnPoint() ?? [s.pos[0], 100, s.pos[2]];
      game?.onVoid?.(s);
      s.teleport(back);
      return;
    }
    if (Array.isArray(st.portals) && Date.now() - s.lastPortalAt > PORTAL_COOLDOWN_MS) {
      for (const pt of st.portals) {
        if (!pt?.target || !isVec(pt.min, 3) || !isVec(pt.max, 3) || !inBox(s.pos, pt)) continue;
        s.lastPortalAt = Date.now();
        const target = this.worlds.get(pt.target);
        if (!target) {
          s.system(`Este portal leva a "${pt.target}", que não existe mais.`);
          return;
        }
        s.title(target.meta.name, pt.label && pt.label !== target.meta.name ? pt.label : '', 2);
        this.sendToWorld(s, target).catch((e) => this.log.error(`Portal: ${e.message}`));
        return;
      }
    }
    this.games.get(w.id)?.onMove?.(s);
  }

  /**
   * Renascer depois de morrer: o salto até o spawn não passaria na checagem de velocidade.
   * Só vale para perto de um ponto conhecido: o spawn que o cliente salvou em "data", o spawn do
   * mundo, a primeira posição do jogador ou onde ele já está.
   */
  _respawn(s, msg) {
    if (!isVec(msg.p, 3)) throw new ClientError('Posição inválida.');
    const game = this.games.get(s.world.id);
    const spots = [s.data?.spawn, s.world.spawnPoint(), s.firstPos, s.pos, game?.respawnPoint?.(s)].filter((v) => isVec(v, 3));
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
      s.send({ t: 'chunk', cx, cz, ...(await s.world.chunkPayload(cx, cz)) });
    }
  }

  /** Motivo para recusar a edição, ou null. */
  checkEdit(s, x, y, z, name) {
    if (!isInt(x) || !isInt(y) || !isInt(z) || y < 0 || y >= WORLD_HEIGHT) return 'Posição fora do mundo.';
    const game = this.games.get(s.world.id);
    const g = game?.canEdit?.(s, x, y, z, name);
    if (g !== undefined) return g; // o minigame decide (null = pode, mesmo em mundo protegido)
    if (s.isOp) return null;
    if (s.world.settings.protected) return 'Este mundo é protegido: só administradores constroem aqui.';
    if (!s.pos) return 'Posição do jogador desconhecida.';
    const eye = [s.pos[0], s.pos[1] + 1.6, s.pos[2]];
    const d = Math.hypot(x + 0.5 - eye[0], y + 0.5 - eye[1], z + 0.5 - eye[2]);
    if (d > this.cfg.reach + 1.5) return 'Longe demais.';
    return null;
  }

  async _block(s, msg) {
    const { x, y, z, b } = msg;
    if (typeof b !== 'string' || !BLOCK_NAME_RE.test(b)) throw new ClientError('Nome de bloco inválido.');
    const why = this.checkEdit(s, x, y, z, b) ?? (s.blockBucket.take() ? null : 'Rápido demais.');
    if (why) return s.send({ t: 'block_reject', x, y, z, why });
    await this.applyBlocks(s.world, [[x, y, z, b]], s);
    this.games.get(s.world.id)?.afterEdit?.(s, x, y, z, b);
  }

  /** Edição em massa (ferramentas do editor): só ops ou mundo criativo. */
  async _blocks(s, msg) {
    if (!s.isOp && s.world.meta.mode !== 1) throw new ClientError('Edição em massa só no criativo ou para ops.');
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
      const bad = typeof b !== 'string' || !BLOCK_NAME_RE.test(b) || this._batchCheck(s, x, y, z, b);
      if (bad) rejected.push(x, y, z);
      else applied.push(it);
    }
    if (rejected.length) s.send({ t: 'blocks_reject', l: rejected });
    if (applied.length) await this.applyBlocks(s.world, applied, s);
  }

  _batchCheck(s, x, y, z, b) {
    const why = this.checkEdit(s, x, y, z, b);
    return why !== null && why !== 'Longe demais.'; // em massa o editor alcança longe
  }

  /**
   * Grava blocos e avisa quem está perto no mesmo mundo. by: sessão que editou (não recebe o eco)
   * ou null (servidor/minigame: todos recebem).
   */
  async applyBlocks(w, list, by = null) {
    for (const [x, y, z, b] of list) await w.setBlock(x, y, z, b);
    const range = this.cfg.viewDistance + 3; // o cliente mantém chunks até 2 além da visão
    const msg = list.length === 1 ? { t: 'block', x: list[0][0], y: list[0][1], z: list[0][2], b: list[0][3], by: by?.id ?? 0 } : { t: 'blocks', l: list, by: by?.id ?? 0 };
    const out = JSON.stringify(msg);
    for (const o of this.playersIn(w)) {
      if (o === by) continue;
      if (list.some(([x, , z]) => o.chunkDist(chunkOf(x), chunkOf(z)) <= range)) o.sendRaw(out);
    }
  }

  async _paint(s, msg) {
    const { x, y, z, f, c } = msg;
    if (!Number.isInteger(f) || f < 0 || f > 5) throw new ClientError('Face inválida.');
    const color = c === null ? null : c;
    if (color !== null && !(Array.isArray(color) && color.length === 4 && color.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))) {
      throw new ClientError('Cor inválida (esperado [r, g, b, a] de 0 a 255).');
    }
    const why = this.checkEdit(s, x, y, z, null) ?? (s.blockBucket.take() ? null : 'Rápido demais.');
    if (why) return s.send({ t: 'paint_reject', x, y, z, f, why });
    await s.world.paint(x, y, z, f, color);
    this._broadcastNear(s.world, chunkOf(x), chunkOf(z), { t: 'paint', x, y, z, f, c: color, by: s.id }, s);
  }

  async _chat(s, msg) {
    const m = String(msg.m ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 256);
    if (!m) return;
    if (!s.chatBucket.take()) return s.system('Calma! Você está mandando mensagens rápido demais.');
    if (m.startsWith('/')) {
      // senha nunca vai para o log
      this.log.info(`${s.name} usou: ${/^\/conta\b/i.test(m) ? m.split(/\s+/).slice(0, 2).join(' ') + ' ***' : m}`);
      return runCommand(this, s, m.slice(1));
    }
    if (this.games.get(s.world.id)?.onChat?.(s, m)) return; // ex.: nota no Build Battle
    this.log.chat(`<${s.name}> ${m}`);
    // fmt: o nome com patente/emblema/título/cor (códigos &x); mc: a cor da mensagem
    this.broadcast({ t: 'chat', from: s.name, id: s.id, m, fmt: this.economy.formatName(s.record, s.name), mc: this.economy.chatColor(s.record) ?? undefined });
  }

  /** Menus do servidor (loja, perfil, jogos). */
  _menuMsg(s, msg) {
    if (!s.menuBucket.take()) return;
    if (msg.t === 'menu_open') {
      const id = String(msg.id ?? 'main').slice(0, 64);
      return this.economy.open(s, id);
    }
    return this.economy.click(s, String(msg.menu ?? '').slice(0, 64), String(msg.item ?? '').slice(0, 64));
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

  broadcastWorld(w, msg, except = null) {
    const out = JSON.stringify(msg);
    for (const o of this.byName.values()) if (o.world === w && o !== except) o.sendRaw(out);
  }

  _broadcastNear(w, cx, cz, msg, except = null) {
    const out = JSON.stringify(msg);
    const range = this.cfg.viewDistance + 3;
    for (const o of this.byName.values()) {
      if (o.world === w && o !== except && o.chunkDist(cx, cz) <= range) o.sendRaw(out);
    }
  }

  _tick(dt) {
    for (const w of this.worlds.list()) w.tick(dt, this.cfg.dayMinutes);
    this.hudManager.tick(dt);
    this.economy.tick(dt);
    for (const g of this.games.values()) {
      try {
        g.tick?.(dt);
      } catch (err) {
        this.log.error(`Minigame ${g.world.id}: ${err.stack ?? err}`);
      }
    }
    const moved = [...this.byName.values()].filter((s) => s.moved && s.pos);
    if (!moved.length) return;
    for (const s of moved) s.moved = false;
    const range = this.cfg.entityDistance;
    for (const o of this.byName.values()) {
      if (o.ws?.bufferedAmount > 128 * 1024) continue; // socket congestion: drop non-critical moves to avoid lag bufferbloat
      const l = [];
      for (const s of moved) {
        if (s === o || s.world !== o.world) continue;
        const c = s.chunk();
        if (o.chunkDist(c[0], c[1]) > range) continue;
        l.push(s.id, +s.pos[0].toFixed(3), +s.pos[1].toFixed(3), +s.pos[2].toFixed(3), +s.rot[0].toFixed(3), +s.rot[1].toFixed(3), s.flags);
      }
      if (l.length) o.send({ t: 'moves', l });
    }
  }

  _heartbeat() {
    for (const s of this.sessions) {
      if (!s.ws?.ping) continue; // sessões de Minecraft cuidam do próprio keep-alive
      if (!s.alive) {
        s.terminate();
        continue;
      }
      s.alive = false;
      s.pingStart = performance.now();
      s.ws.ping();
    }
  }

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  find(name) {
    return this.byName.get(String(name).toLowerCase()) ?? null;
  }

  /** Antes de apagar/substituir um mundo: manda quem está nele para outro. */
  async evacuate(w, reason) {
    const fallback = this.worlds.list().find((o) => o !== w && o === this.worlds.default()) ?? this.worlds.list().find((o) => o !== w);
    for (const s of this.playersIn(w)) {
      if (fallback) {
        s.system(reason);
        await this.sendToWorld(s, fallback);
      } else {
        s.kick(reason);
      }
    }
  }

  async deleteWorld(id) {
    const w = this.worlds.get(id);
    if (!w) throw new Error(`Mundo "${id}" não existe.`);
    if (this.worlds.list().length === 1) throw new Error('Não dá para apagar o único mundo do servidor.');
    if (this.worlds.default() === w) throw new Error('Este é o mundo de entrada: escolha outro antes de apagar.');
    await this.evacuate(w, `O mundo "${w.meta.name}" foi removido.`);
    this.games.get(w.id)?.stop();
    this.games.delete(w.id);
    await this.worlds.remove(id);
  }

  async createWorld(id, opts) {
    const w = await this.worlds.create(id, opts);
    this._attachGame(w);
    return w;
  }

  async importWorld(id, buf, replace) {
    const old = this.worlds.get(id);
    if (old && replace) {
      if (this.worlds.default() === old && this.worlds.list().length === 1) {
        for (const s of this.playersIn(old)) s.kick('O mundo está sendo substituído. Entre de novo em instantes.');
      } else {
        await this.evacuate(old, `O mundo "${old.meta.name}" está sendo substituído.`);
      }
      this.games.get(old.id)?.stop();
      this.games.delete(old.id);
    }
    const w = await this.worlds.importZip(id, buf, { replace });
    this._attachGame(w);
    return w;
  }

  async saveAll() {
    for (const s of this.byName.values()) await this._savePlayer(s);
    const n = await this.worlds.saveAll();
    for (const w of this.worlds.list()) {
      const near = this.playersIn(w);
      w.unloadIdle((rx, rz) =>
        near.some((s) => {
          const c = s.chunk();
          return c && Math.abs(regionOf(c[0]) - rx) <= 1 && Math.abs(regionOf(c[1]) - rz) <= 1;
        }),
      );
    }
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
      for (const g of this.games.values()) g.stop();
      this.backups?.stop();
      await this.onStopping?.();
      const all = [...this.sessions];
      for (const s of all) s.kick(reason);
      await new Promise((r) => setTimeout(r, all.length ? 300 : 0)); // deixa a mensagem de kick sair
      for (const s of all) s.terminate();
      // espera as filas pendentes e as saídas (que salvam o jogador)
      await Promise.all(all.map((s) => s.queue));
      for (const s of [...this.byName.values()]) await this._leave(s);
      await this.worlds.saveAll();
      this.accounts?.close();
      this.admin?.close();
      await new Promise((r) => this.wss.close(() => r()));
      const closed = new Promise((r) => this.http.close(() => r()));
      this.http.closeAllConnections();
      await closed;
      this.log.info('Mundos salvos. Até mais!');
    })();
    return this.stopping;
  }
}
