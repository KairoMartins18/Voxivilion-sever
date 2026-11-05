// Jogos de partida (arena): todos sobem, montam a arena, começam, terminam e pagam; e as regras
// principais de alguns deles.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { defaultConfig } from '../src/config.js';
import { PROTOCOL_VERSION } from '../src/constants.js';
import { createLogger } from '../src/log.js';
import { MINIGAMES, catalog, gameOptions, isArena } from '../src/minigames/index.js';
import { GameServer } from '../src/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelion-arcade-'));
let server;
const ARENAS = Object.keys(MINIGAMES).filter((t) => isArena(MINIGAMES[t]));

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
  async join(name, world) {
    await this.open;
    this.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name });
    await this.wait('welcome');
    this.send({ t: 'chat', m: `/world ${world}` });
    const w = await this.wait('world');
    this.send({ t: 'ready', epoch: w.epoch });
    this.send({ t: 'ping', n: 0 });
    await this.wait('pong');
    this.inbox = [];
  }
  /** Último teleporte recebido (a posição em que o servidor pôs o jogador). */
  async teleported() {
    const m = await this.wait('teleport');
    this.pos = m.p;
    return m.p;
  }
  /** O servidor ignora movimentos longe da posição por 1 s depois de um teleporte. */
  settle() {
    return sleep(1050);
  }
  move(p) {
    this.pos = p;
    this.send({ t: 'move', p, r: [0, 0], f: 0 });
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flush = async (c) => {
  c.send({ t: 'ping', n: 1 });
  await c.wait('pong');
};

before(async () => {
  server = await new GameServer(
    defaultConfig({
      host: '127.0.0.1',
      port: 0,
      dataDir: path.join(tmp, 'data'),
      worldsDir: path.join(tmp, 'worlds'),
      world: { dir: path.join(tmp, 'world'), seed: '3' },
      autosaveSeconds: 3600,
      motd: '',
      maxSpeed: 100000, // os testes "andam" pulando direto para as posições
      auth: { required: false },
    }),
    createLogger({ quiet: true }),
  ).start();
  for (const t of ARENAS) await server.createWorld(t, { preset: t });
  for (const t of ARENAS) await server.games.get(t).ready;
});

after(async () => {
  await server?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('catálogo: pelo menos 10 jogos de partida novos, cada um com preset, descrição e opções', () => {
  assert.ok(ARENAS.length >= 10, `só ${ARENAS.length}`);
  const cat = catalog();
  for (const t of ARENAS) {
    const c = cat.find((x) => x.type === t);
    assert.ok(c.label && c.desc && c.icon, t);
    assert.ok(gameOptions(t).minPlayers?.label, `${t}: opções comuns`);
    for (const [k, o] of Object.entries(gameOptions(t))) assert.ok(o.label, `${t}.${k} sem rótulo`);
  }
});

test('todo jogo de partida: monta a arena, começa com 2 jogadores, termina e paga moedas', async () => {
  for (const t of ARENAS) {
    const g = server.games.get(t);
    assert.ok(g, `${t}: minigame não ligou`);
    assert.ok(g.cfg.lastBox, `${t}: arena não foi montada`);
    g.cfg.minPlayers = 1;
    const a = new Client();
    const b = new Client();
    await a.join(`A_${t}`.slice(0, 16), t);
    await b.join(`B_${t}`.slice(0, 16), t);
    const coins = server.economy.profile(server.find(`A_${t}`.slice(0, 16)).record).coins;
    await g.start();
    assert.equal(g.state, 'playing', `${t}: não começou`);
    assert.equal(g.participants.length, 2, t);
    const p = await a.teleported();
    assert.ok(Math.hypot(p[0] - g.A[0], p[2] - g.A[2]) < 200, `${t}: não levou à arena`);
    for (let i = 0; i < 5; i++) g.tick(0.25); // roda a partida um pouco (sem erro)
    g.timer = 0;
    g.tick(0.05);
    if (g.state === 'playing') g.end(); // jogos com fases próprias
    assert.equal(g.state, 'ended', `${t}: não terminou`);
    assert.ok(g.lastResults?.ranking.length >= 1, `${t}: sem resultado`);
    assert.ok(server.economy.profile(server.find(`A_${t}`.slice(0, 16)).record).coins > coins, `${t}: não pagou`);
    g.timer = 0;
    g.tick(0.05);
    await sleep(50);
    while (g.busy) await sleep(20);
    assert.ok(['waiting', 'countdown'].includes(g.state), `${t}: não voltou a esperar (${g.state})`);
    await a.close();
    await b.close();
    await sleep(30);
  }
});

test('Spleef: só o chão de neve quebra, e quem cai é eliminado; o último vence', async () => {
  const g = server.games.get('spleef');
  const a = new Client();
  const b = new Client();
  await a.join('Neve1', 'spleef');
  await b.join('Neve2', 'spleef');
  await g.start();
  g.elapsed = 10; // passou o tempo de espera
  const p = await a.teleported();
  await b.teleported();
  await a.settle();
  a.move(p);
  const [x, y, z] = [Math.floor(p[0]), g.A[1], Math.floor(p[2])];
  a.send({ t: 'block', x, y: y + 1, z, b: 'stone' });
  assert.match((await a.wait('block_reject')).why, /chão/);
  a.send({ t: 'block', x, y, z, b: 'air' });
  await flush(a);
  assert.equal(await server.worlds.get('spleef').getMod(x, y, z), 'air');
  b.move([x + 0.5, g.fallY() - 1, z + 0.5]);
  await flush(b);
  assert.equal(g.state, 'ended');
  assert.equal(g.lastResults.ranking[0].name, 'Neve1');
  await a.close();
  await b.close();
  g.timer = 0;
  g.tick(0.05);
  while (g.busy) await sleep(20);
});

test('Caça ao ouro: quebrar um tesouro dá pontos; o resto da arena não quebra', async () => {
  const g = server.games.get('gold_rush');
  g.cfg.minPlayers = 1;
  const a = new Client();
  await a.join('Garimpeiro', 'gold_rush');
  await g.start();
  const p = await a.teleported();
  await a.settle();
  a.move(p);
  g.cfg.spawnEvery = 0;
  for (let i = 0; i < 20; i++) g.onRound(0.1);
  const [k, t] = [...g.treasure][0];
  const [x, y, z] = k.split(',').map(Number);
  a.move([x + 0.5, y, z + 2.5]);
  a.send({ t: 'block', x, y: y - 1, z, b: 'air' });
  assert.match((await a.wait('block_reject')).why, /tesouros/);
  a.send({ t: 'block', x, y, z, b: 'air' });
  await flush(a);
  assert.equal(g.scores.get('garimpeiro'), t[1]);
  g.end();
  assert.equal(g.lastResults.ranking[0].name, 'Garimpeiro');
  await a.close();
  g.timer = 0;
  g.tick(0.05);
  while (g.busy) await sleep(20);
});

test('Corrida de parkour: checkpoint guarda o progresso, cair volta a ele, o diamante termina', async () => {
  const g = server.games.get('parkour_race');
  g.cfg.minPlayers = 1;
  const a = new Client();
  await a.join('Saltador', 'parkour_race');
  await g.start();
  await a.teleported();
  await a.settle();
  const cp = [...g.cpAt.keys()][0].split(',').map(Number);
  a.move([cp[0] + 0.5, cp[1] + 1, cp[2] + 0.5]);
  assert.match((await a.wait('title', (m) => /Checkpoint/.test(m.text))).text, /Checkpoint/);
  a.move([cp[0] + 0.5, g.fallY() - 2, cp[2] + 0.5]);
  const back = await a.teleported();
  assert.deepEqual(back, g.cps[1]);
  await a.settle();
  const goal = [...g.goal][0].split(',').map(Number);
  a.move([goal[0] + 0.5, goal[1] + 1, goal[2] + 0.5]);
  await flush(a);
  assert.equal(g.state, 'ended');
  assert.equal(g.finished[0], 'saltador');
  await a.close();
  g.timer = 0;
  g.tick(0.05);
  while (g.busy) await sleep(20);
});

test('Quiz: quem está na cor certa quando o tempo acaba ganha o ponto', async () => {
  const g = server.games.get('quiz');
  g.cfg.minPlayers = 1;
  const a = new Client();
  await a.join('Sabido', 'quiz');
  await g.start();
  await a.teleported();
  await a.settle();
  const pad = g._pad(g.right);
  a.move([pad.x0 + 3.5, g.A[1] + 1, pad.z0 + 3.5]);
  await flush(a);
  g.onRound(g.cfg.answerSeconds + 1);
  assert.equal(g.scores.get('sabido'), 1);
  g.end();
  await a.close();
  g.timer = 0;
  g.tick(0.05);
  while (g.busy) await sleep(20);
});

test('painel: catálogo e opções com rótulo para cada minigame', async () => {
  const w = server.worlds.get('quiz');
  assert.equal(w.settings.minigame.type, 'quiz');
  assert.equal(w.settings.protected, true);
  assert.equal(w.meta.terrain_enabled, false);
  // o preset de cada jogo aparece na lista de mundos novos
  const { presetList } = await import('../src/presets.js');
  const list = presetList();
  for (const t of ARENAS) assert.ok(list.find((p) => p.id === t && p.minigame === t && p.arena), t);
});
