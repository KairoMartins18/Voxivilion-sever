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
import { Accounts, validPassword } from './accounts.js';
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
const LOGIN_CMDS = ['login', 'logar', 'entrar', 'l', 'senha'];
const REGISTER_CMDS = ['registrar', 'register', 'reg', 'cadastrar', 'registro'];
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
    this.kind = 'voxelion';
    this.gameHud = null;
    this.hudSent = null;
    const L = server.cfg.limits;
    this.blockBucket = new TokenBucket(L.blocksPerSecond, L.blockBurst);
    this.chatBucket = new TokenBucket(L.chatPerSecond, L.chatBurst);
    this.chunkBucket = new TokenBucket(L.chunkRequestsPerSecond, L.chunkRequestsPerSecond * 2);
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
    this.limboByName = new Map(); // nome -> sessão na sala de espera (sem senha conferida)
    this.loginFails = new Map(); // 'nome|ip' -> { n, until }: senhas erradas seguidas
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
      for (const w of this.worlds.list()) this.broadcastWorld(w, { t: 'time', v: w.time });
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
      players: { online: list.length, max: this.cfg.maxPlayers, list },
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
    const s = new Session(this, ws, this.ipOf(req));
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
      if (s.limbo) return this._limboMsg(s, msg);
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
    const name = String(msg.name ?? '');
    const key = name.toLowerCase();
    let why = this.checkJoin(name, msg.password, s.ip);
    // alguém parado na sala de espera com este nome não segura o dono: quem tem a senha certa entra
    const waiting = this.limboByName.get(key);
    if (why && waiting && msg.account && this.accounts.verify(name, String(msg.account))) {
      waiting.kick('O dono deste nome entrou com a senha.');
      this._limboEnd(waiting);
      why = this.checkJoin(name, msg.password, s.ip);
    }
    if (why) return s.kick(why);

    this.pendingNames.add(key);
    try {
      if (!this.authRequired) return await this._helloToken(s, name, msg);

      // senha obrigatória
      const blocked = this._loginBlocked(key, s.ip);
      if (blocked) return s.kick(blocked);
      const acc = this.accounts.get(name);
      const typed = msg.account !== undefined && msg.account !== null && msg.account !== '' ? String(msg.account) : null;
      if (acc?.hasPassword) {
        if (typed === null) return await this._limboStart(s, name, 'login');
        if (!this.accounts.verify(name, typed)) {
          this._loginFailed(key, s.ip);
          this.log.warn(`Senha da conta errada para ${name} (${s.ip})`);
          return s.kick('Senha da conta incorreta.');
        }
        if (!s.open) return;
        return await this._authOk(s, name, { welcome: true });
      }
      // nome sem senha: se já tem dono (token de outro computador), só o dono cria a senha
      const rec = await this.players.load(name);
      if (rec?.tokenHash) {
        const auth = await this.players.authenticate(name, msg.token);
        if (!auth.ok) {
          return s.kick('Este nome já tem dono neste servidor. Entre pelo computador de sempre e crie a senha com /registrar, ou peça a um admin para liberar o nome.');
        }
      }
      // senha digitada na lista de servidores: cria a conta com ela
      if (typed !== null && !validPassword(typed) && typed.toLowerCase() !== key) {
        if (!s.open) return;
        this._register(name, typed, s.ip);
        await this._authOk(s, name, { welcome: true });
        s.system('Conta criada com a senha que você digitou na lista de servidores. Use-a sempre para entrar.');
        return;
      }
      return await this._limboStart(s, name, 'register');
    } finally {
      // na sala de espera o nome continua reservado até entrar ou sair
      if (!s.limbo) this.pendingNames.delete(key);
    }
  }

  /** Modo antigo (auth.required = false): o nome fica preso ao token; a senha da conta é opcional. */
  async _helloToken(s, name, msg) {
    const acc = this.accounts.get(name);
    let auth;
    if (acc?.hasPassword && msg.account) {
      if (!this.accounts.verify(name, String(msg.account))) return s.kick('Senha da conta incorreta.');
      auth = await this.players.forceToken(name);
    } else {
      auth = await this.players.authenticate(name, msg.token);
      if (!auth.ok) {
        return s.kick(acc?.hasPassword ? 'Este nome tem conta neste servidor: digite a senha da conta na lista de servidores.' : auth.reason);
      }
      if (auth.newToken && acc?.hasPassword) return s.kick('Este nome tem conta neste servidor: digite a senha da conta na lista de servidores.');
    }
    if (!s.open) return; // desconectou enquanto autenticava
    s.newToken = auth.newToken ?? null;
    await this.admit(s, name, auth.record);
  }

  /** Senha exigida? Sem banco de dados não há onde guardar senhas: volta ao modo do token. */
  get authRequired() {
    if (!this.cfg.auth?.required) return false;
    if (!this.accounts.enabled) {
      if (!this._warnedNoDb) this.log.warn('Senha obrigatória ligada, mas o banco de dados está desligado: os nomes ficam presos só ao token.');
      this._warnedNoDb = true;
      return false;
    }
    return true;
  }

  _loginBlocked(key, ip) {
    const f = this.loginFails.get(`${key}|${ip}`);
    if (!f?.until || f.until <= Date.now()) return null;
    return `Senhas erradas demais. Tente de novo em ${Math.ceil((f.until - Date.now()) / 60000)} min.`;
  }

  /** Conta uma senha errada (por nome e IP); devolve true se bloqueou. */
  _loginFailed(key, ip) {
    const k = `${key}|${ip}`;
    const A = this.cfg.auth ?? {};
    if (this.loginFails.size > 5000) {
      // não deixa a lista crescer sem fim: some com o que não está bloqueado agora
      for (const [kk, f] of this.loginFails) if (!f.until || f.until <= Date.now()) this.loginFails.delete(kk);
    }
    let f = this.loginFails.get(k);
    if (!f || (f.until && f.until <= Date.now())) f = { n: 0, until: 0 };
    f.n++;
    if (f.n >= (A.maxAttempts ?? 5)) f.until = Date.now() + (A.lockMinutes ?? 5) * 60_000;
    this.loginFails.set(k, f);
    return !!f.until;
  }

  _register(name, pw, ip) {
    this.accounts.touch({ name, profile: null }, ip);
    this.accounts.setPassword(name, pw);
    this.log.info(`${name} criou a conta com senha`);
  }

  /** Senha conferida (ou conta criada): entra de verdade. Um token novo vai junto. */
  async _authOk(s, name, { welcome }) {
    this.loginFails.delete(`${name.toLowerCase()}|${s.ip}`);
    const auth = await this.players.forceToken(name);
    s.newToken = auth.newToken;
    s.authAt = Date.now();
    await this.admit(s, name, auth.record, { welcome });
  }

  // ---------------------------------------------------------------------------
  // Sala de espera: conectado, mas sem senha conferida. Vê o mundo de entrada, sem inventário, sem
  // aparecer para ninguém e sem nada ser salvo, até /login ou /registrar.
  // ---------------------------------------------------------------------------

  async _limboStart(s, name, mode) {
    if (!s.open) return;
    const w = this.worlds.default();
    s.limbo = { name, mode, tries: 0 };
    this.limboByName.set(name.toLowerCase(), s);
    s.id = this.nextId++;
    s.world = w;
    s.epoch++;
    s.pos = w.spawnPoint();
    s.rot = [0, 0];
    s.flags = 0;
    s.data = {};
    const hint = mode === 'login' ? 'Digite a sua senha no chat' : 'Crie sua senha: digite-a no chat';
    s.send({ t: 'welcome', ...this._welcomePayload(s), name, op: false, players: [], you: { p: s.pos, r: s.rot, f: 0, data: {} } });
    s.title(mode === 'login' ? 'Bem-vindo de volta!' : 'Bem-vindo!', hint, 8);
    const remind = () => {
      if (mode === 'login') s.system(`O nome ${name} tem conta neste servidor. Abra o chat e digite a sua senha (ou /login <senha>).`);
      else s.system(`Para proteger o nome ${name}, crie uma senha: abra o chat e digite a senha (pelo menos 6 caracteres), depois digite de novo para confirmar. Ou: /registrar <senha> <senha>.`);
    };
    remind();
    s.limbo.remind = setInterval(remind, 20_000);
    s.limbo.timeout = setTimeout(() => {
      if (s.limbo) s.kick(mode === 'login' ? 'Tempo esgotado para digitar a senha.' : 'Tempo esgotado para criar a senha.');
    }, (this.cfg.auth?.loginTimeoutSec ?? 120) * 1000);
    this.log.info(`${name} na sala de espera (${mode === 'login' ? 'falta a senha' : 'falta criar a senha'}), ${s.ip}`);
  }

  _limboEnd(s) {
    if (!s.limbo) return;
    clearInterval(s.limbo.remind);
    clearTimeout(s.limbo.timeout);
    const key = s.limbo.name.toLowerCase();
    if (this.limboByName.get(key) === s) this.limboByName.delete(key);
    this.pendingNames.delete(key);
    s.limbo = null;
  }

  async _limboMsg(s, msg) {
    const why = 'Entre na sua conta primeiro.';
    switch (msg.t) {
      case 'ping':
        return s.send({ t: 'pong', n: msg.n });
      case 'move':
        // só para saber quais chunks mandar; nada é salvo nem mostrado aos outros
        if (isVec(msg.p, 3)) s.pos = msg.p;
        return;
      case 'want':
        return this._want(s, msg);
      case 'block':
        return s.send({ t: 'block_reject', x: msg.x, y: msg.y, z: msg.z, why });
      case 'blocks':
        return s.send({ t: 'blocks_reject', l: (Array.isArray(msg.l) ? msg.l : []).flatMap((b) => (Array.isArray(b) ? b.slice(0, 3) : [])) });
      case 'paint':
        return s.send({ t: 'paint_reject', x: msg.x, y: msg.y, z: msg.z, f: msg.f, why });
      case 'chat':
      case 'command':
      case 'cmd':
        return this._limboChat(s, String(msg.m ?? msg.text ?? msg.c ?? msg.cmd ?? '').trim());
      case 'menu_open':
      case 'menu_click':
        return s.send({ t: 'menu_msg', m: why });
      case 'hello':
        throw new ClientError('Já conectado.');
      default:
        // ready, data, respawn...: ignorados até entrar (tipos estranhos vão para o log: ajudam a achar
        // um cliente que manda o chat de outro jeito)
        if (!['ready', 'data', 'respawn'].includes(msg.t) && !(s.limbo.seen ??= new Set()).has(msg.t)) {
          s.limbo.seen.add(msg.t);
          this.log.info(`Sala de espera: ${s.limbo.name} mandou uma mensagem "${String(msg.t).slice(0, 24)}" (ignorada)`);
        }
        return;
    }
  }

  async _limboChat(s, raw) {
    if (!s.chatBucket.take()) return s.system('Calma! Espere um pouco.');
    const L = s.limbo;
    const key = L.name.toLowerCase();
    // vale com ou sem o comando: "/login x", "login x" ou só "x"; "/registrar a a", "a a" ou "a" (e
    // depois "a" de novo). Alguns clientes tratam "/..." localmente e não mandam: o texto puro resolve.
    const slash = raw.startsWith('/');
    const words = raw.replace(/^\//, '').trim().split(/\s+/).filter(Boolean);
    const first = (words[0] ?? '').toLowerCase();
    const isLogin = LOGIN_CMDS.includes(first);
    const isReg = REGISTER_CMDS.includes(first);
    const args = isLogin || isReg ? words.slice(1) : words;
    this.log.info(`Sala de espera: ${L.name} mandou ${isLogin || isReg ? `/${first}` : slash ? `o comando /${first}` : 'um texto'} (${args.length} palavra(s))`);
    if (slash && !isLogin && !isReg) return s.system(L.mode === 'login' ? 'Entre primeiro: digite a sua senha no chat (ou /login <senha>).' : 'Crie sua senha primeiro: digite a senha no chat (ou /registrar <senha> <senha>).');
    if (!args.length) return s.system(L.mode === 'login' ? 'Digite a sua senha no chat (ou /login <senha>).' : 'Digite a senha que você quer usar (ou /registrar <senha> <senha>).');

    if (L.mode === 'login') {
      if (isReg) return s.system('Este nome já tem senha: digite-a no chat (ou /login <senha>).');
      const pw = isLogin ? args[0] : words.join(' ');
      const blocked = this._loginBlocked(key, s.ip);
      if (blocked) return s.kick(blocked);
      if (!this.accounts.verify(L.name, pw)) {
        this.log.warn(`Senha da conta errada para ${L.name} (${s.ip})`);
        if (this._loginFailed(key, s.ip) || ++L.tries >= (this.cfg.auth?.maxAttempts ?? 5)) return s.kick('Senhas erradas demais.');
        return s.system('Senha incorreta. Digite de novo.');
      }
      return this._limboDone(s, 'Senha conferida. Bom jogo!');
    }

    if (isLogin) return s.system('Este nome ainda não tem senha. Digite a senha que você quer criar.');
    if (this.accounts.get(L.name)?.hasPassword) return s.system('Este nome já tem senha.');
    let a;
    let b;
    if (args.length >= 2) [a, b] = args;
    else if (L.pending) [a, b] = [L.pending, args[0]];
    else {
      const bad = validPassword(args[0]) ?? (args[0].toLowerCase() === key ? 'A senha não pode ser o seu nome.' : null);
      if (bad) return s.system(bad);
      L.pending = args[0];
      return s.system('Agora digite a mesma senha de novo para confirmar.');
    }
    L.pending = null;
    if (args.length > 2 && !isReg) return s.system('A senha não pode ter espaços. Digite de novo.');
    const bad = validPassword(a) ?? (a.toLowerCase() === key ? 'A senha não pode ser o seu nome.' : null);
    if (bad) return s.system(`${bad} Digite de novo.`);
    if (a !== b) return s.system('As duas senhas não são iguais. Comece de novo: digite a senha.');
    this._register(L.name, a, s.ip);
    return this._limboDone(s, 'Conta criada! Nos próximos logins é só digitar a senha no chat (ou em "Senha da conta" na lista de servidores).');
  }

  async _limboDone(s, message) {
    const name = s.limbo.name;
    this._limboEnd(s);
    // confere de novo: um ban ou o servidor lotado podem ter acontecido nesse meio-tempo
    const why = this.checkJoin(name, this.cfg.password, s.ip);
    if (why) return s.kick(why);
    this.pendingNames.add(name.toLowerCase());
    try {
      // "world" (e não outro "welcome"): o cliente recarrega a cena com o inventário e a posição de verdade
      await this._authOk(s, name, { welcome: false });
    } finally {
      this.pendingNames.delete(name.toLowerCase());
    }
    s.system(message);
  }

  /** Jogador autenticado entra no servidor (Voxelion ou Minecraft). */
  async admit(s, name, rec, { welcome = true } = {}) {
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
      s.hasAccount = !!row?.hasPassword;
    } catch (err) {
      this.log.error(`Banco de dados: login de ${name} não foi registrado: ${err.message}`);
    }
    this.byName.set(name.toLowerCase(), s);
    await this.players.save(rec);
    // sempre entra pelo mundo de entrada (lobby); a posição salva em cada mundo vale ao voltar a ele
    await this._enterWorld(s, this.worlds.default(), { welcome });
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
    };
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
      s.send({ t: 'world', token: s.newToken ?? undefined, ...this._welcomePayload(s) });
      s.newToken = null;
    }
    this.broadcastWorld(w, { t: 'join', id: s.id, name: s.name, p: s.pos, r: s.rot, f: s.flags, ...this.economy.look(s) }, s);
    const game = this.games.get(w.id);
    s.gameHud = null;
    this.hudManager.reset(s); // o cliente limpa o placar ao trocar de cena
    if (game) Promise.resolve(game.onJoin(s)).catch((e) => this.log.error(`Minigame ${w.id} (entrada de ${s.name}): ${e.stack ?? e}`));
  }

  _leaveWorld(s) {
    const w = s.world;
    if (!w) return;
    this.games.get(w.id)?.onLeave(s);
    this._storeWorldState(s);
    this.broadcastWorld(w, { t: 'leave', id: s.id }, s);
    s.hud(null);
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
    this._limboEnd(s);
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
      this.log.info(`${s.name} usou: ${/^\/(conta|login|logar|entrar|l|registrar|register|reg|cadastrar)\b/i.test(m) ? m.split(/\s+/).slice(0, 2).join(' ') + ' ***' : m}`);
      return runCommand(this, s, m.slice(1));
    }
    // logo depois de entrar, quem digita a senha de novo no chat (costume da sala de espera) não a espalha
    if (s.authAt && Date.now() - s.authAt < 120_000 && !/\s/.test(m) && m.length >= 6 && m.length <= 64 && this.accounts.verify(s.name, m)) {
      return s.system('Você já entrou: essa é a sua senha, e ela não foi enviada ao chat.');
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
