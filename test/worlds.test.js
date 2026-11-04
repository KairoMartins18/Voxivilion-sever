import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import WebSocket from 'ws';
import { defaultConfig } from '../src/config.js';
import { PROTOCOL_VERSION } from '../src/constants.js';
import { createLogger } from '../src/log.js';
import { PHASES } from '../src/minigames/oneblock.js';
import { PRESETS, PRESET_BLOCKS } from '../src/presets.js';
import { GameServer } from '../src/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelion-worlds-'));
const PASSWORD = 'senha-do-painel';
let server;
let base;

class Client {
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    this.inbox = [];
    this.waiters = [];
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const i = this.waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) this.waiters.splice(i, 1)[0].resolve(msg);
      else this.inbox.push(msg);
    });
    this.open = new Promise((r) => this.ws.on('open', r));
    this.closed = new Promise((r) => this.ws.on('close', r));
  }
  send(m) {
    this.ws.send(JSON.stringify(m));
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
  drain() {
    this.inbox = [];
  }
  async join(name) {
    await this.open;
    this.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name });
    const w = await this.wait('welcome');
    this.epoch = w.epoch;
    return w;
  }
  /** Espera a troca de mundo e confirma como o jogo faz depois de recarregar a cena. */
  async switched() {
    const w = await this.wait('world');
    this.send({ t: 'ready', epoch: w.epoch });
    return w;
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

/** Cliente HTTP do painel (guarda o cookie). */
const panel = {
  cookie: '',
  async call(p, { method = 'GET', body, raw, header = true } = {}) {
    const res = await fetch(`${base}/api/admin${p}`, {
      method,
      headers: { ...(header ? { 'x-voxelion-admin': '1' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  },
};

before(async () => {
  // jogador de antes dos vários mundos, com token na pasta antiga
  const legacyPlayers = path.join(tmp, 'world', 'players');
  fs.mkdirSync(legacyPlayers, { recursive: true });
  const crypto = await import('node:crypto');
  fs.writeFileSync(
    path.join(legacyPlayers, 'veterano.json'),
    JSON.stringify({ name: 'Veterano', tokenHash: crypto.createHash('sha256').update('tok-antigo').digest('hex'), pos: [5, 70, 5], data: { health: 9 } }),
  );
  server = await new GameServer(
    defaultConfig({
      host: '127.0.0.1',
      port: 0,
      dataDir: path.join(tmp, 'data'),
      worldsDir: path.join(tmp, 'worlds'),
      world: { dir: path.join(tmp, 'world'), seed: '7' },
      autosaveSeconds: 3600,
      motd: '',
      admin: { password: PASSWORD },
    }),
    createLogger({ quiet: true }),
  ).start();
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('presets e minigames só usam blocos que existem no jogo', () => {
  const known = new Set(fs.readFileSync(new URL('./fixtures/game-blocks.txt', import.meta.url), 'utf8').split(/\r?\n/));
  known.add('air');
  const used = new Set(PRESET_BLOCKS);
  for (const p of PHASES) for (const b of Object.keys(p.blocks)) used.add(b);
  used.add('grass'); // chão do Build Battle
  const missing = [...used].filter((b) => !known.has(b));
  assert.deepEqual(missing, []);
  assert.ok(PRESETS.lobby && PRESETS.build_battle && PRESETS.oneblock);
});

test('painel: desligado sem cabeçalho, senha errada, login', async () => {
  let r = await panel.call('/info', { header: false });
  assert.equal(r.body.enabled, true);
  assert.equal(r.body.authed, false);
  r = await panel.call('/overview');
  assert.equal(r.status, 401);
  r = await panel.call('/login', { method: 'POST', body: { password: PASSWORD }, header: false });
  assert.equal(r.status, 403); // sem o cabeçalho anti-CSRF
  r = await panel.call('/login', { method: 'POST', body: { password: 'errada' } });
  assert.equal(r.status, 401);
  r = await panel.call('/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(r.status, 200);
  assert.match(panel.cookie, /^vxadmin=/);
  r = await panel.call('/overview');
  assert.equal(r.status, 200);
  assert.equal(r.body.worlds, 1);
  const page = await fetch(`${base}/admin`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Painel Voxelion/);
  assert.equal((await fetch(`${base}/admin/../src/server.js`)).status, 404);
});

test('painel cria mundos pelos presets; lobby vira entrada', async () => {
  for (const [id, preset] of [['build', 'build_battle'], ['ob', 'oneblock'], ['lobby', 'lobby']]) {
    const r = await panel.call('/worlds', { method: 'POST', body: { id, preset } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const bad = await panel.call('/worlds', { method: 'POST', body: { id: '../fora', preset: 'void' } });
  assert.equal(bad.status, 400);
  const r = await panel.call('/worlds');
  assert.equal(r.body.default, 'lobby'); // "lobby" existe e não há outro escolhido
  const lobby = r.body.worlds.find((w) => w.id === 'lobby');
  assert.equal(lobby.protected, true);
  // minigames ganham os primeiros portais; as vagas que sobram ficam apagadas
  assert.deepEqual(lobby.portals.map((p) => p.target), ['build', 'ob', 'world', '', '', '']);
  assert.ok(lobby.portals.every((p) => p.frame));
  assert.equal(r.body.worlds.find((w) => w.id === 'build').game.plots, 8);
});

test('lobby: minigame novo ganha um portal livre; apagar o mundo apaga o portal', async () => {
  const lobby = server.worlds.get('lobby');
  const r = await panel.call('/worlds', { method: 'POST', body: { id: 'ob2', preset: 'oneblock' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pt = lobby.settings.portals[3];
  assert.equal(pt.target, 'ob2');
  assert.equal(pt.label, 'OneBlock');
  // a moldura ganhou o visual do OneBlock: grama flutuando em cima
  assert.equal(await lobby.getMod(pt.frame.x, 64 + 7, pt.frame.z), 'grass');
  const del = await panel.call('/worlds/ob2', { method: 'DELETE' });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.equal(lobby.settings.portals[3].target, '');
  assert.equal(await lobby.getMod(pt.frame.x, 64 + 7, pt.frame.z), 'air');
  const [px, pz] = pt.frame.axis === 'x' ? [pt.frame.x + 2, pt.frame.z] : [pt.frame.x, pt.frame.z + 2];
  assert.equal(await lobby.getMod(px, 64 + 1, pz), 'blackstone'); // coluna do portal apagado
});

test('jogador antigo mantém o token e a posição no mundo antigo', async () => {
  const c = new Client();
  await c.open;
  c.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'Veterano', token: 'tok-antigo' });
  const w = await c.wait('welcome');
  assert.equal(w.world.id, 'lobby');
  c.send({ t: 'chat', m: '/world world' });
  const sw = await c.switched();
  assert.equal(sw.world.id, 'world');
  assert.deepEqual(sw.you.p, [5, 70, 5]);
  assert.equal(sw.you.data.health, 9);
  await c.close();
});

test('lobby: protegido, portal leva a outro mundo, vazio devolve ao spawn', async () => {
  const a = new Client();
  const w = await a.join('Andarilho');
  assert.equal(w.world.id, 'lobby');
  assert.equal(w.world.terrain_enabled, false);
  assert.deepEqual(w.you.p, [0.5, 65, 10.5]);
  a.send({ t: 'move', p: [0.5, 65, 10.5], r: [0, 0], f: 0 });
  a.send({ t: 'block', x: 1, y: 65, z: 1, b: 'stone' });
  assert.match((await a.wait('block_reject')).why, /protegido/);

  // pedido de chunk: o servidor manda o chão do lobby
  a.send({ t: 'want', c: [[0, 0]] });
  const ch = await a.wait('chunk');
  assert.ok(ch.pal.includes('sea_lantern'));

  // cair no vazio
  a.send({ t: 'move', p: [0.5, 50, 10.5], r: [0, 0], f: 0 });
  a.send({ t: 'move', p: [0.5, 20, 10.5], r: [0, 0], f: 0 });
  assert.deepEqual((await a.wait('teleport')).p, [0.5, 65, 10.5]);

  // terceiro portal (leste, x = 19, z = -7) leva ao mundo "world"
  await new Promise((r) => setTimeout(r, 1100)); // passa a janela pós-teleporte
  for (const [x, z] of [[4, 6], [8, 2], [12, -2], [16, -5], [17, -6.5]]) {
    a.send({ t: 'move', p: [x + 0.5, 65, z + 0.5], r: [0, 0], f: 0 });
    await new Promise((r) => setTimeout(r, 60));
  }
  // o portal só vale depois do tempo de espera de 3 s desde a entrada no mundo
  await new Promise((r) => setTimeout(r, 2000));
  a.send({ t: 'move', p: [19.5, 66, -6.5], r: [0, 0], f: 0 });
  const sw = await a.switched();
  assert.equal(sw.world.id, 'world');
  assert.equal(sw.world.seed, 7);
  await a.close();
});

test('troca de mundo: mensagens do mundo anterior são ignoradas até o "ready"', async () => {
  const a = new Client();
  await a.join('Viajante');
  a.send({ t: 'chat', m: '/world ob' });
  const sw = await a.wait('world');
  assert.equal(sw.world.id, 'ob');
  // edição atrasada do lobby chegando depois da troca: descartada sem resposta
  a.send({ t: 'block', x: 200, y: 64, z: 0, b: 'air' });
  a.send({ t: 'ready', epoch: sw.epoch });
  a.send({ t: 'ping', n: 1 });
  await a.wait('pong');
  assert.equal(await server.worlds.get('ob').getMod(200, 64, 0), 'grass'); // a ilha continua lá
  await a.close();
});

test('OneBlock: a ilha nasce, o bloco quebrado volta com outro da fase', async () => {
  const a = new Client();
  await a.join('Minerador');
  a.send({ t: 'chat', m: '/world ob' });
  await a.switched();
  const tp = await a.wait('teleport'); // primeira vez: vai para a ilha
  const [x, y, z] = [Math.floor(tp.p[0]), tp.p[1] - 1, Math.floor(tp.p[2])];
  assert.equal(await server.worlds.get('ob').getMod(x, y, z), 'grass');
  a.send({ t: 'move', p: tp.p, r: [0, 0], f: 0 });
  // ilha de outro jogador é protegida
  a.send({ t: 'block', x: 200, y: 64, z: 0, b: 'air' });
  if (x !== 200) assert.match((await a.wait('block_reject')).why, /ilha/);
  a.send({ t: 'block', x, y, z, b: 'air' });
  const back = await a.wait('block', (m) => m.x === x && m.b !== 'air', 2000);
  assert.ok(Object.keys(PHASES[0].blocks).includes(back.b));
  a.send({ t: 'chat', m: '/world list' });
  await a.close();
});

test('Build Battle: rodada completa com lotes, tema, votos e limpeza', async () => {
  const w = server.worlds.get('build');
  await panel.call('/worlds/build', { method: 'PATCH', body: { gameConfig: { countdownSeconds: 0, buildSeconds: 1.5, voteSeconds: 0.6, resultsSeconds: 0.3 } } });
  await server.games.get('build').ready;
  const a = new Client();
  const b = new Client();
  await a.join('Pedreiro');
  await b.join('Arquiteta');
  a.send({ t: 'chat', m: '/world build' });
  b.send({ t: 'chat', m: '/world build' });
  await a.switched();
  await b.switched();
  // com 2 jogadores começa sozinho: cada um vai para o seu lote
  const ta = await a.wait('teleport', () => true, 4000);
  await b.wait('teleport', () => true, 4000);
  const theme = (await a.wait('title')).text;
  assert.ok(theme.length > 0);
  a.send({ t: 'move', p: ta.p, r: [0, 0], f: 0 });
  const [px, , pz] = ta.p.map(Math.floor);
  a.send({ t: 'block', x: px, y: 66, z: pz, b: 'stone' }); // dentro do lote
  a.send({ t: 'block', x: 0, y: 66, z: 0, b: 'stone' }); // fora
  assert.match((await a.wait('block_reject')).why, /lote/);
  // votação: B vota no lote de A
  await b.wait('title', (m) => /Lote 1/.test(m.text), 4000);
  b.send({ t: 'chat', m: '5' });
  assert.match((await b.wait('chat', (m) => m.sys && /Nota 5/.test(m.m))).m, /Nota 5/);
  await a.wait('title', (m) => /venceu/.test(m.text), 6000);
  // depois do resultado, os lotes voltam ao chão liso
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(await w.getMod(px, 66, pz), 'air');
  const st = server.games.get('build').status();
  assert.equal(st.lastResults.scores[0].name, 'Pedreiro');
  await a.close();
  await b.close();
});

test('/setworldspawn muda o spawn do mundo de quem digitou', async () => {
  await server.lists.ops.add('Construtora');
  const a = new Client();
  await a.join('Construtora');
  a.send({ t: 'move', p: [3.2, 66, 7.3], r: [0, 0], f: 0 });
  a.send({ t: 'chat', m: '/setworldspawn' });
  assert.deepEqual((await a.wait('spawn')).p, [3.5, 66, 7.5]);
  assert.deepEqual(server.worlds.get('lobby').spawnPoint(), [3.5, 66, 7.5]);
  a.send({ t: 'chat', m: '/setworldspawn 0.5 65 10.5' });
  await a.wait('spawn');
  await a.close();
});

test('zip: baixa, envia como mundo novo e ignora arquivos fora da lista', async () => {
  const dl = await panel.call('/worlds/build/download');
  assert.equal(dl.status, 200);
  let r = await panel.call('/worlds/import?id=copia', { method: 'POST', raw: dl.body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const copia = server.worlds.get('copia');
  assert.equal(copia.settings.minigame.type, 'build_battle');
  assert.ok(await copia.getMod(40, 64, -15));

  // zip malicioso: caminhos para fora e arquivos que não são de mundo
  const evil = zipSync({
    'meu_mundo/meta.json': strToU8(JSON.stringify({ name: 'Lobby feito em casa', seed: 1, terrain_enabled: false })),
    'meu_mundo/regions/r.0.0.vrg': new Uint8Array([1, 2, 3]),
    'meu_mundo/../../fora.txt': strToU8('não deveria existir'),
    'meu_mundo/regions/../../../x.js': strToU8('nem isso'),
    'meu_mundo/player.save': strToU8('ignorado'),
  });
  r = await panel.call('/worlds/import?id=casa&lobby=1', { method: 'POST', raw: Buffer.from(evil) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const dir = server.worlds.get('casa').dir;
  assert.deepEqual(fs.readdirSync(dir).sort(), ['meta.json', 'regions']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'regions')), ['r.0.0.vrg']);
  assert.ok(!fs.existsSync(path.join(tmp, 'fora.txt')));
  assert.equal(server.worlds.default().id, 'casa'); // "usar como lobby"
  assert.equal(server.worlds.get('casa').settings.protected, true);

  r = await panel.call('/worlds/import?id=lixo', { method: 'POST', raw: Buffer.from('isto não é zip') });
  assert.equal(r.status, 400);
  r = await panel.call('/worlds/import?id=build', { method: 'POST', raw: dl.body });
  assert.match(r.body.error, /substituir/);
});

test('apagar mundo leva quem está nele para a entrada e guarda na lixeira', async () => {
  const a = new Client();
  await a.join('Ultimo');
  a.send({ t: 'chat', m: '/world copia' });
  await a.switched();
  const r = await panel.call('/worlds/copia', { method: 'DELETE' });
  assert.equal(r.status, 200);
  const sw = await a.switched();
  assert.equal(sw.world.id, 'casa');
  assert.ok(fs.readdirSync(path.join(tmp, 'worlds', '.lixeira')).some((d) => d.startsWith('copia-')));
  assert.equal((await panel.call('/worlds/casa', { method: 'DELETE' })).status, 400); // é a entrada
  await a.close();
});

test('painel: comando, jogador e listas', async () => {
  const a = new Client();
  await a.join('Alvo');
  let r = await panel.call('/command', { method: 'POST', body: { line: 'world list' } });
  assert.ok(r.body.output.some((l) => l.startsWith('lobby')));
  r = await panel.call('/players/Alvo/send', { method: 'POST', body: { world: 'ob' } });
  assert.equal(r.status, 200);
  assert.equal((await a.wait('world')).world.id, 'ob');
  r = await panel.call('/lists/bans', { method: 'POST', body: { action: 'add', key: 'Alvo', reason: 'teste' } });
  assert.equal(r.status, 200);
  assert.equal((await a.wait('kick')).reason, 'Você foi banido: teste');
  r = await panel.call('/settings', { method: 'PUT', body: { motd: 'Olá do painel', maxPlayers: 5 } });
  assert.equal(r.body.motd, 'Olá do painel');
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'settings.json'), 'utf8')).maxPlayers, 5);
});
