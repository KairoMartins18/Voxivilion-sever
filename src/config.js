import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = {
  host: '0.0.0.0',
  port: 7777,
  serverName: 'Servidor Voxelion',
  motd: 'Bem-vindo ao servidor!',
  maxPlayers: 20,
  password: '', // vazio = sem senha
  whitelist: false,
  // atrás de nginx/caddy: usa X-Forwarded-For para o IP do jogador (bans por IP)
  trustProxy: false,

  // versão do jogo aceita; com strictVersion, clientes de outra versão maior.menor são recusados
  gameVersion: '1.1.0',
  strictVersion: true,

  dataDir: './data', // ops.json, bans.json, whitelist.json
  world: {
    dir: './world', // pasta no formato do jogo (pode copiar um mundo de user://worlds)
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
  WHITELIST: ['whitelist', (v) => v === 'true' || v === '1'],
  TRUST_PROXY: ['trustProxy', (v) => v === 'true' || v === '1'],
  GAME_VERSION: ['gameVersion', String],
  VIEW_DISTANCE: ['viewDistance', Number],
  WORLD_NAME: ['world.name', String],
  WORLD_SEED: ['world.seed', String],
  WORLD_MODE: ['world.mode', Number],
  WORLD_TYPE: ['world.type', Number],
  OPS: ['_ops', (v) => v.split(',').map((s) => s.trim()).filter(Boolean)],
};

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
  const base = path.dirname(abs);
  cfg.dataDir = path.resolve(base, cfg.dataDir);
  cfg.world.dir = path.resolve(base, cfg.world.dir);
  cfg._file = fs.existsSync(abs) ? abs : null;
  return cfg;
}
