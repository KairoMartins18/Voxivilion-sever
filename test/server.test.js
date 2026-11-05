import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { DEFAULTS, applyEnv, defaultConfig } from '../src/config.js';
import { PROTOCOL_VERSION } from '../src/constants.js';
import { createLogger } from '../src/log.js';
import { GameServer } from '../src/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelion-test-'));

function makeConfig(extra = {}) {
  return defaultConfig({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(tmp, 'data'),
    worldsDir: path.join(tmp, 'worlds'),
    world: { dir: path.join(tmp, 'world'), seed: '123' },
    autosaveSeconds: 3600,
    motd: '',
    admin: { password: 'segredo-de-teste' },
    ...extra,
  });
}

/** Cliente de teste: guarda as mensagens e espera por um tipo. */
class Client {
  constructor(port) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.inbox = [];
    this.waiters = [];
    this.closed = new Promise((r) => this.ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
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
  wait(t, pred = () => true, ms = 2000) {
    const match = (m) => m.t === t && pred(m);
    const i = this.inbox.findIndex(match);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout esperando "${t}"`)), ms);
      this.waiters.push({ pred: match, resolve: (m) => (clearTimeout(timer), resolve(m)) });
    });
  }
  async join(name, extra = {}) {
    await this.open;
    this.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name, ...extra });
    return this.wait('welcome');
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

let server;
const quiet = createLogger({ quiet: true });

before(async () => {
  server = await new GameServer(makeConfig(), quiet).start();
});
after(async () => {
  await server?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('variáveis de ambiente sobrescrevem a config', () => {
  const cfg = structuredClone(DEFAULTS);
  applyEnv(cfg, { PORT: '8080', WORLD_SEED: 'abc', TRUST_PROXY: 'true', OPS: 'Ana, Bia', MOTD: '' });
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.world.seed, 'abc');
  assert.equal(cfg.trustProxy, true);
  assert.deepEqual(cfg._ops, ['Ana', 'Bia']);
  assert.equal(cfg.motd, DEFAULTS.motd); // vazio é ignorado
});

test('status HTTP', async () => {
  const res = await fetch(`http://127.0.0.1:${server.port}/status`);
  const s = await res.json();
  assert.equal(s.protocol, PROTOCOL_VERSION);
  assert.equal(s.players.online, 0);
});

test('login entrega mundo e token; nome fica reservado pelo token', async () => {
  const a = new Client(server.port);
  const w = await a.join('Alice');
  assert.equal(w.name, 'Alice');
  assert.equal(w.world.seed, 123);
  assert.equal(typeof w.token, 'string');
  await a.close();

  const thief = new Client(server.port);
  await thief.open;
  thief.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'alice' });
  const k = await thief.wait('kick');
  assert.match(k.reason, /token/i);

  const back = new Client(server.port);
  const w2 = await back.join('Alice', { token: w.token });
  assert.equal(w2.token, undefined); // não gera outro
  await back.close();
});

test('versão errada e nome inválido são recusados', async () => {
  const c = new Client(server.port);
  await c.open;
  c.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '0.9.0', name: 'Bob' });
  assert.match((await c.wait('kick')).reason, /Versão/);
  const d = new Client(server.port);
  await d.open;
  d.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'x' });
  assert.match((await d.wait('kick')).reason, /Nome/);
});

test('edição de bloco: valida alcance, repassa e aparece no chunk', async () => {
  const a = new Client(server.port);
  const b = new Client(server.port);
  await a.join('Builder');
  await b.join('Watcher');
  a.send({ t: 'move', p: [10.5, 80, 10.5], r: [0, 0], f: 0 });
  b.send({ t: 'move', p: [12.5, 80, 12.5], r: [0, 0], f: 0 });
  await b.wait('moves', (m) => m.l.length > 0);

  a.send({ t: 'block', x: 11, y: 81, z: 10, b: 'stone' });
  const got = await b.wait('block');
  assert.deepEqual([got.x, got.y, got.z, got.b], [11, 81, 10, 'stone']);

  a.send({ t: 'block', x: 500, y: 81, z: 10, b: 'stone' });
  assert.equal((await a.wait('block_reject')).why, 'Longe demais.');

  a.send({ t: 'want', c: [[0, 0]] });
  const ch = await a.wait('chunk', (m) => m.cx === 0 && m.cz === 0);
  const i = ch.pal.indexOf('stone');
  assert.ok(i >= 0);
  assert.deepEqual(ch.b.slice(0, 4), [11, 10, 81, i]);

  a.send({ t: 'paint', x: 11, y: 81, z: 10, f: 2, c: [10, 20, 30, 255] });
  const p = await b.wait('paint');
  assert.deepEqual(p.c, [10, 20, 30, 255]);

  await a.close();
  await b.close();
});

test('chat, comandos e permissões', async () => {
  const a = new Client(server.port);
  const b = new Client(server.port);
  await a.join('Talker');
  await b.join('Listener');
  a.send({ t: 'chat', m: 'olá mundo' });
  const m = await b.wait('chat', (x) => x.from === 'Talker');
  assert.equal(m.m, 'olá mundo');

  a.send({ t: 'chat', m: '/kick Listener' });
  assert.match((await a.wait('chat', (x) => x.sys && /permissão/.test(x.m))).m, /permissão/);

  await server.lists.ops.add('Talker');
  a.send({ t: 'chat', m: '/kick Listener tchau' });
  assert.equal((await b.wait('kick')).reason, 'tchau');
  await a.close();
});

test('respawn: aceito perto do spawn salvo, recusado longe', async () => {
  const a = new Client(server.port);
  await a.join('Ghost');
  a.send({ t: 'move', p: [0.5, 70, 0.5], r: [0, 0], f: 0 });
  a.send({ t: 'data', d: { spawn: [1000, 70, 1000] } });
  a.send({ t: 'respawn', p: [1001, 72, 1000] });
  a.send({ t: 'respawn', p: [5000, 70, 5000] }); // longe de tudo: volta
  const tp = await a.wait('teleport');
  assert.deepEqual(tp.p, [1001, 72, 1000]);
  await a.close();
});

test('mensagens inválidas viram erro, não derrubam a conexão', async () => {
  const a = new Client(server.port);
  await a.join('Fuzzer');
  a.send({ t: 'block', x: 'a', y: 1, z: 1, b: 'stone' });
  a.send({ t: 'block', x: 1, y: 1, z: 1, b: '../../etc' });
  a.send({ t: 'nada' });
  a.send({ t: 'move', p: [NaN, 1, 1] });
  assert.equal((await a.wait('error')).ref, 'block');
  a.send({ t: 'ping', n: 7 });
  assert.equal((await a.wait('pong')).n, 7);
  await a.close();
});

test('tudo persiste depois de reiniciar o servidor', async () => {
  const a = new Client(server.port);
  const w = await a.join('Saver');
  a.send({ t: 'move', p: [1.5, 70, 1.5], r: [1, 0], f: 1 });
  a.send({ t: 'block', x: 2, y: 70, z: 2, b: 'gold_block' });
  a.send({ t: 'data', d: { health: 17, inventory: [['stone', 3]] } });
  a.send({ t: 'ping', n: 1 });
  await a.wait('pong');
  await a.close();

  await server.stop();
  server = await new GameServer(makeConfig(), quiet).start();

  const again = new Client(server.port);
  const w2 = await again.join('Saver', { token: w.token });
  assert.deepEqual(w2.you.p, [1.5, 70, 1.5]);
  assert.deepEqual(w2.you.data, { health: 17, inventory: [['stone', 3]] });
  again.send({ t: 'want', c: [[0, 0]] });
  const ch = await again.wait('chunk');
  assert.ok(ch.pal.includes('gold_block'));
  assert.ok(ch.pal.includes('stone')); // do teste anterior
  await again.close();
});

test('tela de registro: cria conta com senha na entrada e o login com a senha vale em outro computador', async () => {
  if (!server.accounts.enabled) return; // sem SQLite neste ambiente
  const a = new Client(server.port);
  const w = await a.join('Registro1', { register: true, account: 'senha123' });
  assert.ok(w.token);
  await a.close();
  assert.ok(server.accounts.get('Registro1').hasPassword);
  // outro computador (sem token) entra com a senha
  const b = new Client(server.port);
  await b.join('Registro1', { account: 'senha123' });
  await b.close();
  // registrar de novo o mesmo nome é recusado
  const c = new Client(server.port);
  await c.open;
  c.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'Registro1', register: true, account: 'outra123' });
  const k = await c.wait('kick');
  assert.match(k.reason, /já tem conta/);
  // senha curta é recusada
  const d = new Client(server.port);
  await d.open;
  d.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'Registro2', register: true, account: '123' });
  const k2 = await d.wait('kick');
  assert.match(k2.reason, /6 caracteres/);
});
