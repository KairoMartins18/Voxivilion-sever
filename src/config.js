import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = {
  host: '0.0.0.0',
  port: 7777,
  serverName: 'Servidor Voxelion',
  motd: 'Bem-vindo ao servidor!',
  maxPlayers: 20,
  password: '', // vazio = sem senha

  // Conta do jogo (Firebase, a mesma do launcher): o jogador entra sem senha, com o nome da conta.
  // required = false volta ao login só por nome + token deste computador (ex.: LAN de teste sem internet).
  gameAccounts: {
    required: true,
    projectId: 'solearch-8ea4a',
    requireVerifiedEmail: false,
  },
  whitelist: false,
  // atrás de nginx/caddy: usa X-Forwarded-For para o IP do jogador (bans por IP)
  trustProxy: false,

  // versão do jogo aceita; com strictVersion, clientes de outra versão maior.menor são recusados
  gameVersion: '1.1.0',
  strictVersion: true,

  dataDir: './data', // ops.json, bans.json, whitelist.json, players/, settings.json (o que o painel muda)
  worldsDir: './worlds', // um mundo por pasta, no formato do jogo
  defaultWorld: '', // onde os jogadores entram; vazio = "lobby" se existir, senão o primeiro

  admin: {
    password: '', // vazio = painel desligado (também via ADMIN_PASSWORD)
    maxUploadMB: 200,
  },

  // Compatibilidade com o Minecraft Java (fase 3): ligada pelo painel
  minecraft: {
    enabled: false,
    port: 25565,
  },

  // Placar lateral com o logo (o painel edita; veja src/hud.js)
  hud: {},

  // Backups .zip de cada mundo (src/persistence.js). dir vazio = "backups" ao lado de worldsDir
  // (na nuvem: /srv/backups, no mesmo volume). onStart: um backup a cada vez que o servidor sobe,
  // ou seja, a cada deploy, antes de a versão nova mexer nos mundos.
  backups: {
    enabled: true,
    onStart: true,
    everyHours: 6,
    keep: 4,
    dir: '',
  },

  // Primeiro mundo, criado só se não houver nenhum. "dir" também carrega um mundo antigo (versões
  // anteriores usavam uma pasta só, ./world).
  world: {
    dir: './world',
    name: 'Mundo do Servidor',
    seed: '', // vazio = aleatória; texto vira número como no jogo
    mode: 0, // 0 sobrevivência, 1 criativo
    type: 0, // 0 normal, 1 plano, 2 cidade
  },

  viewDistance: 8, // chunks: até onde o cliente pode pedir alterações e recebe edições
  entityDistance: 6, // chunks: até onde um jogador vê os outros se mexendo
  reach: 10, // blocos: distância máxima para quebrar/colocar
  maxSpeed: 60, // blocos/s antes de o servidor corrigir a posição (voo criativo é rápido)
  dayMinutes: 15, // Game.day_minutes
  tickRate: 20,
  autosaveSeconds: 120,

  limits: {
    blocksPerSecond: 40,
    blockBurst: 400,
    chatPerSecond: 1,
    chatBurst: 5,
    chunkRequestsPerSecond: 200,
    maxMessageBytes: 256 * 1024,
    maxBatchBlocks: 4096, // mensagem "blocks" (só ops / criativo)
  },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

// Variáveis de ambiente (Railway, Fly.io, Render...) têm prioridade sobre o config.json.
const ENV_KEYS = {
  PORT: ['port', Number],
  SERVER_NAME: ['serverName', String],
  MOTD: ['motd', String],
  MAX_PLAYERS: ['maxPlayers', Number],
  VOXELION_PASSWORD: ['password', String],
  GAME_ACCOUNTS: ['gameAccounts.required', (v) => !['off', 'false', '0'].includes(v.toLowerCase())],
  FIREBASE_PROJECT_ID: ['gameAccounts.projectId', String],
  REQUIRE_VERIFIED_EMAIL: ['gameAccounts.requireVerifiedEmail', (v) => v === 'true' || v === '1'],
  WHITELIST: ['whitelist', (v) => v === 'true' || v === '1'],
  TRUST_PROXY: ['trustProxy', (v) => v === 'true' || v === '1'],
  GAME_VERSION: ['gameVersion', String],
  VIEW_DISTANCE: ['viewDistance', Number],
  WORLD_NAME: ['world.name', String],
  WORLD_SEED: ['world.seed', String],
  WORLD_MODE: ['world.mode', Number],
  WORLD_TYPE: ['world.type', Number],
  OPS: ['_ops', (v) => v.split(',').map((s) => s.trim()).filter(Boolean)],
  ADMIN_PASSWORD: ['admin.password', String],
  DEFAULT_WORLD: ['defaultWorld', String],
  WORLD_DIR: ['world.dir', String],
  WORLDS_DIR: ['worldsDir', String],
  HOST: ['host', String],
  BACKUP_HOURS: ['backups.everyHours', Number],
  BACKUP_KEEP: ['backups.keep', Number],
};

// O que o painel pode mudar em tempo de execução (gravado em data/settings.json, vale sobre tudo).
export const RUNTIME_KEYS = ['serverName', 'motd', 'maxPlayers', 'password', 'whitelist', 'defaultWorld', 'minecraft', 'hud'];

export function applySettings(cfg, settings) {
  for (const k of RUNTIME_KEYS) {
    if (!(k in settings)) continue;
    cfg[k] = k === 'minecraft' || k === 'hud' ? { ...cfg[k], ...settings[k] } : settings[k];
  }
}

export function loadSettings(cfg) {
  const file = path.join(cfg.dataDir, 'settings.json');
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function saveSettings(cfg) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const out = {};
  for (const k of RUNTIME_KEYS) out[k] = cfg[k];
  const file = path.join(cfg.dataDir, 'settings.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(out, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

export function applyCliArgs(cfg, args = process.argv.slice(2)) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => args[++i];
    if (a === '--port' || a === '-p') cfg.port = Number(next()) || cfg.port;
    else if (a === '--host' || a === '-h') cfg.host = String(next() ?? cfg.host);
    else if (a === '--world' || a === '-w') {
      cfg.world.dir = path.resolve(process.cwd(), String(next() ?? cfg.world.dir));
      cfg._exactWorld = true;
    }
    else if (a === '--worlds') cfg.worldsDir = String(next() ?? cfg.worldsDir);
    else if (a === '--name' || a === '-n') cfg.serverName = String(next() ?? cfg.serverName);
    else if (a === '--max-players' || a === '-m') cfg.maxPlayers = Number(next()) || cfg.maxPlayers;
    else if (a === '--no-deflate') cfg.noDeflate = true;
  }
}

export function applyEnv(cfg, env) {
  for (const [name, [key, conv]] of Object.entries(ENV_KEYS)) {
    if (env[name] === undefined || env[name] === '') continue;
    const parts = key.split('.');
    let obj = cfg;
    for (const p of parts.slice(0, -1)) obj = obj[p];
    obj[parts.at(-1)] = conv(env[name]);
  }
}

/** Lê config.json (ou o caminho em VOXELION_CONFIG). Algumas chaves podem vir de variáveis de ambiente. */
export function loadConfig(file = process.env.VOXELION_CONFIG ?? 'config.json') {
  let user = {};
  const abs = path.resolve(file);
  if (fs.existsSync(abs)) {
    user = JSON.parse(fs.readFileSync(abs, 'utf8'));
  }
  const cfg = merge(DEFAULTS, user);
  applyEnv(cfg, process.env);
  applyCliArgs(cfg);
  const base = path.dirname(abs);
  cfg.dataDir = path.resolve(base, cfg.dataDir);
  cfg.worldsDir = path.resolve(base, cfg.worldsDir);
  if (!cfg._exactWorld) cfg.world.dir = path.resolve(base, cfg.world.dir);
  if (cfg.backups.dir) cfg.backups.dir = path.resolve(base, cfg.backups.dir);
  cfg._file = fs.existsSync(abs) ? abs : null;
  return cfg; // o data/settings.json (painel) é aplicado pelo GameServer ao iniciar
}

/** Cópia profunda dos padrões (testes e quem monta a config sem arquivo). */
export function defaultConfig(over = {}) {
  return merge(structuredClone(DEFAULTS), over);
}
