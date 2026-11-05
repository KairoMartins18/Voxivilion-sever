// Portais animados e ligados sozinhos, música do servidor e as regras dos jogos novos (party.js).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { defaultConfig } from '../src/config.js';
import { PROTOCOL_VERSION } from '../src/constants.js';
import { createLogger } from '../src/log.js';
import { audioKind } from '../src/music.js';
import { GameServer } from '../src/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelion-party-'));
const PASSWORD = 'senha-do-painel';
let server;
let base;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    this.inbox = [];
    this.waiters = [];
    this.closed = new Promise((r) => this.ws.on('close', r));
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const i = this.waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) this.waiters.splice(i, 1)[0].resolve(msg);
      else this.inbox.push(msg);
    });
    this.open = new Promise((r) => this.ws.on('open', r));
  }
  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }
  wait(t, pred = () => true, ms = 3000) {
    const match = (m) => m.t === t && pred(m);
    const i = this.inbox.findIndex(match);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout esperando "${t}"`)), ms);
      this.waiters.push({ pred: match, resolve: (m) => (clearTimeout(timer), resolve(m)) });
    });
  }
  async hello(name) {
    await this.open;
    this.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name });
    return this.wait('welcome');
  }
  async go(world) {
    this.send({ t: 'chat', m: `/world ${world}` });
    const w = await this.wait('world');
    this.send({ t: 'ready', epoch: w.epoch });
    await this.flush();
    return w;
  }
  async flush() {
    this.send({ t: 'ping', n: 1 });
    await this.wait('pong');
  }
  move(p) {
    this.send({ t: 'move', p, r: [0, 0], f: 0 });
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

const panel = {
  cookie: '',
  async call(p, { method = 'GET', body, raw } = {}) {
    const res = await fetch(`${base}/api/admin${p}`, {
      method,
      headers: { 'x-voxelion-admin': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  },
};

/** Começa uma partida com um jogador já dentro do mundo e espera o teleporte para a arena. */
async function startWith(c, id) {
  const g = server.games.get(id);
  g.cfg.minPlayers = 1;
  await c.go(id);
  await g.start();
  const tp = await c.wait('teleport');
  await sleep(1050); // o servidor ignora movimentos longe por 1 s depois de um teleporte
  c.move(tp.p);
  await c.flush();
  return { g, tp: tp.p };
}

async function finishGame(g) {
  if (g.state === 'playing') g.end();
  g.timer = 0;
  g.tick(0.05);
  while (g.busy) await sleep(20);
}

before(async () => {
  server = await new GameServer(
    defaultConfig({
      host: '127.0.0.1',
      port: 0,
      dataDir: path.join(tmp, 'data'),
      worldsDir: path.join(tmp, 'worlds'),
      world: { dir: path.join(tmp, 'world'), seed: '9' },
      autosaveSeconds: 3600,
      motd: '',
      maxSpeed: 100000,
      admin: { password: PASSWORD },
    }),
    createLogger({ quiet: true }),
  ).start();
  base = `http://127.0.0.1:${server.port}`;
  await panel.call('/login', { method: 'POST', body: { password: PASSWORD } });
});

after(async () => {
  await server?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('lobby grande: sempre 5 molduras; minigame novo ganha portal; apagar libera', async () => {
  let r = await panel.call('/worlds', { method: 'POST', body: { id: 'lobby', preset: 'lobby' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const lobby = server.worlds.get('lobby');
  assert.equal(lobby.settings.portals.length, 5);
  assert.deepEqual(lobby.settings.portals.map((p) => p.target).filter(Boolean), ['world']);
  for (const [id, preset] of [['mina', 'minefield'], ['lava', 'lava_rise']]) {
    r = await panel.call('/worlds', { method: 'POST', body: { id, preset } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const targets = lobby.settings.portals.map((p) => p.target);
  assert.ok(targets.includes('mina') && targets.includes('lava'));
  assert.equal(lobby.settings.portals.find((p) => p.target === 'mina').label, 'Campo minado');
  r = await panel.call('/worlds/lava', { method: 'DELETE' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!lobby.settings.portals.some((p) => p.target === 'lava'));
});

test('portais animados: quem está no lobby recebe luzes correndo na moldura (sem gravar no mundo)', async () => {
  server.cfg.defaultWorld = 'lobby';
  const a = new Client();
  const w = await a.hello('Turista');
  assert.equal(w.world.id, 'lobby');
  const pt = server.worlds.get('lobby').settings.portals.find((p) => p.target === 'mina');
  const cx = (pt.min[0] + pt.max[0]) / 2;
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    const m = await a.wait('blocks', (x) => x.by === 0, 2000);
    for (const [x, , , b] of m.l) if (Math.abs(x - cx) <= 2) seen.add(b);
  }
  assert.ok(seen.has('sea_lantern'), [...seen].join(','));
  assert.ok([...seen].some((b) => b.endsWith('_stained_glass')), [...seen].join(','));
  // o mundo continua com a moldura original
  assert.equal(await server.worlds.get('lobby').getMod(cx - 2, pt.min[1], pt.min[2] + 1), 'obsidian');
  await a.close();
  server.cfg.defaultWorld = '';
});

test('música: trilhas servidas por HTTP, playlist ao entrar no mundo, /musica off e vinheta no fim da partida', async () => {
  let res = await fetch(`${base}/music/`);
  const list = await res.json();
  assert.ok(list.tracks.length >= 7);
  res = await fetch(`${base}${list.tracks.find((t) => t.id === 'praca').url}`);
  assert.equal(res.headers.get('content-type'), 'audio/wav');
  assert.equal(audioKind(Buffer.from(await res.arrayBuffer())), 'wav');
  assert.equal((await fetch(`${base}/music/..%2Fconfig.json`)).status, 404);

  const a = new Client();
  await a.hello('Ouvinte');
  const first = await a.wait('music');
  assert.ok(first.tracks?.length, JSON.stringify(first));
  await a.go('mina');
  const m = await a.wait('music');
  assert.equal(m.tracks[0].id, 'arena'); // jogo de partida: trilha da arena
  a.send({ t: 'chat', m: '/musica off' });
  assert.equal((await a.wait('music')).stop, true);
  a.send({ t: 'chat', m: '/musica on' });
  assert.equal((await a.wait('music')).tracks[0].id, 'arena');
  const g = server.games.get('mina');
  g.cfg.minPlayers = 1;
  await g.start();
  g.end();
  const j = await a.wait('jingle');
  assert.ok(['vitoria', 'fim'].includes(j.id));
  await finishGame(g);
  await a.close();
});

test('painel: enviar música, escolher para um mundo, recusar arquivo que não é áudio', async () => {
  let r = await panel.call('/music');
  assert.equal(r.status, 200);
  assert.ok(r.body.tracks.some((t) => t.id === 'arena' && t.builtin));
  r = await panel.call('/music/upload?title=Tema%20do%20Lobby', { method: 'POST', raw: Buffer.from('isto não é áudio') });
  assert.equal(r.status, 400);
  const wav = fs.readFileSync(path.join(tmp, 'data', 'music', 'fim.wav'));
  r = await panel.call('/music/upload?title=Tema%20do%20Lobby', { method: 'POST', raw: wav });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, 'tema_do_lobby');
  r = await panel.call('/music/world/lobby', { method: 'PUT', body: { playlist: ['tema_do_lobby'], volume: 0.4 } });
  assert.equal(r.status, 200);
  assert.deepEqual(server.music.worldMusic(server.worlds.get('lobby')).playlist, ['tema_do_lobby']);
  r = await panel.call('/music/track/tema_do_lobby', { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.deepEqual(server.music.worldMusic(server.worlds.get('lobby')).playlist, ['praca']); // voltou ao padrão
  r = await panel.call('/music/track/praca', { method: 'DELETE' });
  assert.equal(r.status, 400); // as que vêm com o servidor ficam
});

test('Campo minado: pisar numa mina mostra o TNT e volta ao começo', async () => {
  const a = new Client();
  await a.hello('Sapador');
  const { g } = await startWith(a, 'mina');
  const [x, y, z] = [...g.mines][0].split(',').map(Number);
  a.inbox = [];
  a.move([x + 0.5, y + 1, z + 0.5]);
  const back = await a.wait('teleport');
  assert.deepEqual(back.p, g.respawnFor(server.find('Sapador')));
  assert.equal(await server.worlds.get('mina').getMod(x, y, z), 'tnt');
  await finishGame(g);
  await a.close();
});

test('Ponte de vidro, Batatinha frita, Pinte o chão e A lava sobe: regras principais', async () => {
  for (const [id, preset] of [['vidro', 'glass_bridge'], ['batata', 'red_light'], ['tinta', 'paint_floor'], ['lava2', 'lava_rise']]) {
    const r = await panel.call('/worlds', { method: 'POST', body: { id, preset } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await server.games.get(id).ready;
  }
  const a = new Client();
  await a.hello('Atleta');

  // vidro errado quebra
  let { g } = await startWith(a, 'vidro');
  const [fk] = [...g.fragile.keys()];
  const [fx, fy, fz] = fk.split(',').map(Number);
  a.move([fx + 0.5, fy + 1, fz + 0.5]);
  await a.flush();
  await sleep(50);
  assert.equal(await server.worlds.get('vidro').getMod(fx, fy, fz), 'air');
  await finishGame(g);

  // mexeu no vermelho: volta ao começo
  ({ g } = await startWith(a, 'batata'));
  g.phaseT = 0;
  g.onRound(0.01); // vira vermelho
  g.watching = true;
  a.inbox = [];
  const s = server.find('Atleta');
  a.move([s.pos[0] + 2, s.pos[1], s.pos[2] + 2]);
  assert.match((await a.wait('title', (m) => /Mexeu/.test(m.text))).text, /Mexeu/);
  await finishGame(g);

  // pintar: cada bloco pisado vale 1 ponto
  ({ g } = await startWith(a, 'tinta'));
  const [x, y, z] = g.A;
  for (let i = 0; i < 4; i++) a.move([x + 0.5 + i, y + 1, z + 0.5]);
  await a.flush();
  g.onRound(0.05);
  assert.ok(g.scores.get('atleta') >= 4, String(g.scores.get('atleta')));
  await finishGame(g);

  // lava alcança quem ficou embaixo
  ({ g } = await startWith(a, 'lava2'));
  g.lavaY = g.A[1] + 5;
  g.onRound(0.05);
  assert.equal(g.state, 'ended');
  await finishGame(g);
  await a.close();
});
