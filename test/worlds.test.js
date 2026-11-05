import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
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
      auth: { required: false }, // estes testes usam o modo do token; a senha obrigatória está em auth.test.js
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
  for (const [id, preset] of [['build', 'build_battle'], ['ob', 'oneblock'], ['lobby', 'lobby_simple']]) {
    const r = await panel.call('/worlds', { method: 'POST', body: { id, preset } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const bad = await panel.call('/worlds', { method: 'POST', body: { id: '../fora', preset: 'void' } });
  assert.equal(bad.status, 400);
  const r = await panel.call('/worlds');
  assert.equal(r.body.default, 'lobby'); // "lobby" existe e não há outro escolhido
  const lobby = r.body.worlds.find((w) => w.id === 'lobby');
  assert.equal(lobby.protected, true);
  assert.deepEqual(lobby.portals.map((p) => p.target), ['world', 'build', 'ob']);
  assert.equal(r.body.worlds.find((w) => w.id === 'build').game.plots, 12);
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
  assert.deepEqual(w.you.p, [0.5, 65, 0.5]);
  a.send({ t: 'move', p: [0.5, 65, 0.5], r: [0, 0], f: 0 });
  a.send({ t: 'block', x: 1, y: 65, z: 1, b: 'stone' });
  assert.match((await a.wait('block_reject')).why, /protegido/);

  // pedido de chunk: o servidor manda o chão do lobby
  a.send({ t: 'want', c: [[0, 0]] });
  const ch = await a.wait('chunk');
  assert.ok(ch.pal.includes('sea_lantern'));

  // cair no vazio
  a.send({ t: 'move', p: [0.5, 50, 0.5], r: [0, 0], f: 0 });
  a.send({ t: 'move', p: [0.5, 20, 0.5], r: [0, 0], f: 0 });
  assert.deepEqual((await a.wait('teleport')).p, [0.5, 65, 0.5]);

  // portal norte (z = -14) leva ao mundo "world"
  await new Promise((r) => setTimeout(r, 1100)); // passa a janela pós-teleporte
  for (const z of [-4, -8, -12, -14]) {
    a.send({ t: 'move', p: [0.5, 65, z + 0.5], r: [0, 0], f: 0 });
    await new Promise((r) => setTimeout(r, 60));
  }
  // o portal só vale depois do tempo de espera de 3 s desde a entrada no mundo
  await new Promise((r) => setTimeout(r, 2000));
  a.send({ t: 'move', p: [0.5, 66, -13.5], r: [0, 0], f: 0 });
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
  a.send({ t: 'move', p: [3.2, 66, -2.7], r: [0, 0], f: 0 });
  a.send({ t: 'chat', m: '/setworldspawn' });
  assert.deepEqual((await a.wait('spawn')).p, [3.5, 66, -2.5]);
  assert.deepEqual(server.worlds.get('lobby').spawnPoint(), [3.5, 66, -2.5]);
  a.send({ t: 'chat', m: '/setworldspawn 0.5 65 0.5' });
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

test('placar: geral com logo, do minigame e desligado pelo painel', async () => {
  const a = new Client();
  await a.join('Placar');
  const h = await a.wait('hud');
  assert.equal(h.logo, true);
  assert.ok(h.lines.includes('&fPlacar'));
  assert.equal(h.title, `&b${server.cfg.serverName}`);
  assert.equal((await a.wait('title')).logo, true); // boas-vindas com o logo
  a.send({ t: 'chat', m: '/world ob' });
  await a.switched();
  const g = await a.wait('hud', (m) => m.title === '&bOneBlock');
  assert.equal(g.footer, '&5voxelion');
  a.send({ t: 'chat', m: '/lobby' });
  await a.switched();
  let r = await panel.call('/settings', { method: 'PUT', body: { hud: { enabled: false } } });
  assert.equal(r.body.hud.enabled, false);
  await a.wait('hud', (m) => m.clear === true);
  r = await panel.call('/settings', { method: 'PUT', body: { hud: { enabled: true, lines: ['Oi {player}', 'Em {worldId}'] } } });
  const back = await a.wait('hud', (m) => !m.clear && m.lines[0] === 'Oi Placar');
  assert.equal(back.lines[1], `Em ${server.worlds.default().id}`);
  await a.close();
});

test('Skyblock: ilha em L com árvore, água e lava; /ilha reiniciar refaz', async () => {
  let r = await panel.call('/worlds', { method: 'POST', body: { id: 'sky', preset: 'skyblock' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const w = server.worlds.get('sky');
  const a = new Client();
  await a.join('Ilheu');
  a.send({ t: 'chat', m: '/world sky' });
  await a.switched();
  const tp = await a.wait('teleport', () => true, 4000);
  const [x, y, z] = [Math.floor(tp.p[0]), tp.p[1] - 1, Math.floor(tp.p[2]) - 1]; // centro da ilha
  assert.equal(await w.getMod(x, y, z), 'grass');
  assert.equal(await w.getMod(x, y, z + 3), 'water');
  assert.equal(await w.getMod(x + 3, y, z), 'lava');
  assert.equal(await w.getMod(x - 1, y + 1, z - 1), 'oak_log');
  a.send({ t: 'move', p: tp.p, r: [0, 0], f: 0 });
  a.send({ t: 'block', x: x + 1, y: y + 1, z: z + 1, b: 'cobblestone' });
  await a.wait('hud'); // dá tempo de gravar
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(await w.getMod(x + 1, y + 1, z + 1), 'cobblestone');
  a.send({ t: 'chat', m: '/ilha reiniciar confirmar' });
  await a.wait('title', (m) => m.text === 'Ilha nova', 4000);
  assert.equal(await w.getMod(x + 1, y + 1, z + 1), 'air');
  assert.equal(await w.getMod(x - 1, y + 1, z - 1), 'oak_log');
  r = await panel.call('/worlds');
  assert.equal(r.body.worlds.find((o) => o.id === 'sky').game.islands[0].name, 'Ilheu');
  await a.close();
});

test('plots: ruas protegidas, /plot auto, dono, amigo e borda', async () => {
  let r = await panel.call('/worlds', { method: 'POST', body: { id: 'plots', preset: 'plots_flat' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await server.games.get('plots').ready;
  const w = server.worlds.get('plots');
  assert.equal(await w.getMod(-3, 54, -3), 'polished_andesite'); // cruzamento do spawn
  assert.equal(await w.getMod(-1, 55, 5), 'smooth_stone_slab'); // borda de terreno livre
  const a = new Client();
  const b = new Client();
  await a.join('Dono');
  await b.join('Vizinho');
  for (const c of [a, b]) c.send({ t: 'chat', m: '/world plots' });
  const wa = await a.switched();
  await b.switched();
  assert.deepEqual(wa.spawn, [-2.5, 55, -2.5]);
  a.send({ t: 'move', p: [-2.5, 55, -2.5], r: [0, 0], f: 0 });
  a.send({ t: 'block', x: -3, y: 55, z: -1, b: 'stone' });
  assert.match((await a.wait('block_reject')).why, /rua/);
  a.send({ t: 'block', x: 1, y: 55, z: 1, b: 'stone' });
  assert.match((await a.wait('block_reject')).why, /livre/);
  a.send({ t: 'chat', m: '/plot auto' });
  const tp = await a.wait('teleport', () => true, 4000);
  assert.deepEqual(tp.p, [16, 55, -2.5]);
  assert.equal(await w.getMod(-1, 55, 5), 'bricks_slab'); // borda virou de terreno com dono
  assert.equal(await w.getMod(4, 55, 4), 'oak_log'); // árvore inicial
  a.send({ t: 'move', p: tp.p, r: [0, 0], f: 0 });
  a.send({ t: 'block', x: 16, y: 55, z: 2, b: 'stone' });
  server.byName.get('vizinho').teleport([16, 55, -3.5]); // de longe, o servidor recusaria pelo alcance
  b.send({ t: 'block', x: 17, y: 55, z: 2, b: 'stone' });
  assert.match((await b.wait('block_reject')).why, /Dono/);
  assert.equal(await w.getMod(16, 55, 2), 'stone');
  await new Promise((res) => setTimeout(res, 1100)); // passa a janela de 1 s depois do teleporte
  a.send({ t: 'move', p: [16, 55, 5], r: [0, 0], f: 0 }); // /plot add vale para o terreno onde está
  a.send({ t: 'chat', m: '/plot add vizinho' });
  await a.wait('chat', (m) => /vizinho pode construir/.test(m.m));
  b.send({ t: 'block', x: 17, y: 55, z: 2, b: 'stone' });
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(await w.getMod(17, 55, 2), 'stone');
  await a.close();
  await b.close();
});

test('backups: um ao subir, outro pelo painel, download e limite de cópias', async () => {
  const dir = path.join(tmp, 'backups');
  assert.ok(fs.readdirSync(dir).some((f) => /^world-.*\.zip$/.test(f))); // feito ao iniciar
  server.cfg.backups.keep = 1;
  let r = await panel.call('/backups', { method: 'POST' });
  assert.equal(r.status, 200);
  assert.ok(r.body.files.length >= 1);
  const worldZips = fs.readdirSync(dir).filter((f) => /^world-\d/.test(f));
  assert.equal(worldZips.length, 1); // só o mais novo fica
  r = await panel.call(`/backups/${worldZips[0]}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.subarray(0, 2).toString(), 'PK');
  assert.equal((await panel.call('/backups/..%2Fdata%2Fsettings.json')).status, 404);
});

test('volume: REQUIRE_VOLUME barra o servidor quando os mundos não estão num volume separado', async () => {
  const { checkVolume } = await import('../src/persistence.js');
  const cfg = { worldsDir: path.join(tmp, 'v', 'worlds'), dataDir: path.join(tmp, 'v', 'data') };
  const log = { info() {}, error() {} };
  assert.throws(() => checkVolume(cfg, log, { REQUIRE_VOLUME: 'true' }, tmp), /NÃO está num volume persistente/);
  assert.equal(checkVolume(cfg, log, { RENDER: 'true' }, tmp).persistent, false); // só avisa
  assert.equal(checkVolume(cfg, log, {}, tmp).persistent, null); // fora da nuvem não confere
});

test('plots no mundo normal: natureza livre, spawn protegido, terreno 64x64, bordas e teleporte até o chão', async () => {
  let r = await panel.call('/worlds', { method: 'POST', body: { id: 'surv', preset: 'plots' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const w = server.worlds.get('surv');
  assert.equal(w.meta.type, 0);
  const a = new Client();
  const b = new Client();
  await a.join('Lenhador');
  await b.join('Mineira');
  for (const c of [a, b]) c.send({ t: 'chat', m: '/world surv' });
  const wa = await a.switched();
  await b.switched();
  assert.equal(wa.spawn, null); // o servidor não conhece o relevo
  // o primeiro a pisar no chão define o spawn
  a.send({ t: 'move', p: [10.5, 70, 10.5], r: [0, 0], f: 0 });
  assert.deepEqual((await a.wait('spawn')).p, [10.5, 70, 10.5]);
  a.send({ t: 'block', x: 12, y: 69, z: 12, b: 'air' });
  assert.match((await a.wait('block_reject')).why, /spawn/);
  a.send({ t: 'chat', m: '/plot auto' });
  const tp = await a.wait('teleport', (m) => m.ground === true, 4000);
  const [px, pz] = [Math.floor(tp.p[0] / 64), Math.floor(tp.p[2] / 64)];
  assert.equal(tp.p[0], px * 64 + 32.5);
  const borders = await a.wait('borders', (m) => m.l.some((x) => x[4] === '#55ff55'));
  assert.ok(borders.l.some((x) => x[0] === px * 64 && x[2] === px * 64 + 64));
  // o cliente achou o chão bem mais baixo: a altura dele vale (sem "rápido demais")
  a.send({ t: 'move', p: [tp.p[0], 64, tp.p[2]], r: [0, 0], f: 0 });
  a.send({ t: 'block', x: Math.floor(tp.p[0]), y: 64, z: Math.floor(tp.p[2]) + 1, b: 'oak_planks' });
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(await w.getMod(Math.floor(tp.p[0]), 64, Math.floor(tp.p[2]) + 1), 'oak_planks');
  // natureza fora do spawn e dos terrenos: qualquer um mexe
  server.byName.get('mineira').teleport([200.5, 70, 200.5]);
  await new Promise((res) => setTimeout(res, 1100));
  b.send({ t: 'move', p: [200.5, 70, 200.5], r: [0, 0], f: 0 });
  b.send({ t: 'block', x: 201, y: 69, z: 201, b: 'air' });
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(await w.getMod(201, 69, 201), 'air');
  await a.close();
  await b.close();
});

test('lobby grande: lojinha abre o menu, compra, equipa, chat formatado e parkour', async () => {
  let r = await panel.call('/worlds', { method: 'POST', body: { id: 'hub', preset: 'lobby' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const w = server.worlds.get('hub');
  const cfg = w.settings.minigame;
  assert.ok(cfg.zones.length >= 9);
  assert.ok(w.settings.portals.length >= 3);
  assert.equal(await w.getMod(0, 64 + 5, 0), 'amethyst_block'); // topo da fonte
  const a = new Client();
  const b = new Client();
  await a.join('Comprador');
  await b.join('Ouvinte');
  server.economy.add(server.byName.get('comprador'), 1000);
  a.send({ t: 'chat', m: '/world hub' });
  const wa = await a.switched();
  assert.deepEqual(wa.spawn, [0.5, 65, 16.5]);
  // vai até o balcão da loja de emblemas
  const zone = cfg.zones.find((z) => z.menu === 'cat:emblemas');
  const at = [zone.min[0] + 0.5, zone.min[1], zone.min[2] + 0.5];
  server.byName.get('comprador').teleport(at);
  await new Promise((res) => setTimeout(res, 1100));
  a.drain();
  a.send({ t: 'move', p: at, r: [0, 0], f: 0 });
  const menu = await a.wait('menu', (m) => m.id === 'cat:emblemas');
  const star = menu.items.find((i) => i.id === 'item:badge_star');
  assert.equal(star.state, 'buy');
  a.send({ t: 'menu_click', menu: 'cat:emblemas', item: 'item:badge_star' });
  const after = await a.wait('menu', (m) => m.id === 'cat:emblemas');
  assert.equal(after.items.find((i) => i.id === 'item:badge_star').state, 'equipped');
  assert.equal(after.coins, menu.coins - 150);
  // compra sem moedas suficientes
  a.send({ t: 'menu_click', menu: 'cat:patentes', item: 'item:rank_lenda' });
  assert.match((await a.wait('menu_msg')).m, /patente|Faltam/);
  // o chat leva o nome formatado
  a.send({ t: 'chat', m: 'oi' });
  const c = await b.wait('chat', (m) => m.from === 'Comprador');
  assert.match(c.fmt, /★/);
  // parkour: largada -> checkpoints -> chegada
  const pk = cfg.parkour;
  const stand = (p) => [p[0] + 0.5, p[1] + 1, p[2] + 0.5];
  const s = server.byName.get('comprador');
  for (const p of [pk.start, ...pk.checkpoints, pk.end]) {
    s.teleport(stand(p));
    server.games.get('hub').onMove(s);
  }
  await a.wait('title', (m) => m.text === 'Parkour completo!');
  const prof = server.economy.profile(s.record);
  assert.equal(prof.stats.parkour, 1);
  assert.ok(prof.owned.includes('tag_parkour'));
  await a.close();
  await b.close();
});

test('Build Battle: câmaras de vidro, menu da câmara troca o piso e a votação é dentro da câmara', async () => {
  let r = await panel.call('/worlds', { method: 'POST', body: { id: 'bb2', preset: 'build_battle' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const w = server.worlds.get('bb2');
  const cfg = w.settings.minigame;
  assert.equal(cfg.plotSize, 21);
  const { x0, z0 } = cfg.plots[0];
  assert.equal(await w.getMod(x0 - 1, 71, z0 + 5), 'glass'); // parede
  assert.equal(await w.getMod(x0 + 5, 64 + 25, z0 + 5), 'glass'); // teto
  assert.equal(await w.getMod(x0 + 5, 64, z0 + 5), 'grass'); // piso
  await panel.call('/worlds/bb2', { method: 'PATCH', body: { gameConfig: { countdownSeconds: 0, buildSeconds: 30, voteSeconds: 5, resultsSeconds: 1 } } });
  await server.games.get('bb2').ready;
  const a = new Client();
  const b = new Client();
  await a.join('Camareira');
  await b.join('Vizinha2');
  for (const c of [a, b]) c.send({ t: 'chat', m: '/world bb2' });
  await a.switched();
  await b.switched();
  const ta = await a.wait('teleport', () => true, 4000);
  const game = server.games.get('bb2');
  const i = game.plotOf(server.byName.get('camareira'));
  const box = game._box(i);
  assert.ok(ta.p[0] > box.x0 && ta.p[0] < box.x1 + 1);
  // tecla N: o menu principal traz as opções da câmara
  a.send({ t: 'menu_open', id: 'main' });
  const main = await a.wait('menu', (m) => m.id === 'main');
  assert.equal(main.items[0].id, 'game:chamber');
  a.send({ t: 'menu_click', menu: 'main', item: 'game:chamber' });
  await a.wait('menu', (m) => m.id === 'game:chamber');
  a.send({ t: 'menu_click', menu: 'game:chamber', item: 'game:floor' });
  const floors = await a.wait('menu', (m) => m.id === 'game:floor');
  assert.ok(floors.items.length >= 20);
  a.send({ t: 'menu_click', menu: 'game:floor', item: 'game:floor:sand' });
  const again = await a.wait('menu', (m) => m.id === 'game:floor');
  assert.equal(again.items.find((x) => x.id === 'game:floor:sand').state, 'equipped');
  assert.equal(await w.getMod(box.x0 + 3, 64, box.z0 + 3), 'sand');
  // a parede é protegida
  a.send({ t: 'move', p: ta.p, r: [0, 0], f: 0 });
  a.send({ t: 'block', x: box.x0 - 1, y: 66, z: Math.floor(ta.p[2]), b: 'air' });
  assert.match((await a.wait('block_reject')).why, /lote/);
  // votação: todo mundo vai para dentro da câmara da vez
  game.timer = 0;
  game.tick(0.01);
  const v = await b.wait('teleport', (m) => m.p[1] > 66, 4000);
  const first = game._box(game.order[0]);
  assert.ok(v.p[0] > first.x0 && v.p[0] < first.x1 + 1 && v.p[2] > first.z0 && v.p[2] < first.z1 + 1);
  await a.close();
  await b.close();
});

test('contas: /conta criar protege o nome, a senha entra de outro computador e o perfil fica no banco', async () => {
  const a = new Client();
  const w1 = await a.join('Contista');
  assert.ok(w1.token);
  a.send({ t: 'chat', m: '/conta criar abc123 abc123' });
  await a.wait('chat', (m) => /Conta criada/.test(m.m));
  server.economy.add(server.byName.get('contista'), 77);
  await a.close();
  await new Promise((r) => setTimeout(r, 100));
  const row = server.accounts.get('Contista');
  assert.equal(row.hasPassword, true);
  assert.equal(row.profile.coins, row.coins);
  assert.ok(row.coins >= 277);
  // outro computador (sem token): sem senha não entra
  let b = new Client();
  await b.open;
  b.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'Contista' });
  assert.match((await b.wait('kick')).reason, /senha da conta/);
  b = new Client();
  await b.open;
  b.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'Contista', account: 'errada1' });
  assert.match((await b.wait('kick')).reason, /incorreta/);
  b = new Client();
  await b.open;
  b.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name: 'Contista', account: 'abc123' });
  const w2 = await b.wait('welcome');
  assert.ok(w2.token && w2.token !== w1.token); // token novo para este computador
  b.send({ t: 'chat', m: '/moedas' });
  assert.match((await b.wait('chat', (m) => /moedas/.test(m.m))).m, new RegExp(`${row.coins}`));
  await b.close();
  // painel: lista e "liberar nome"
  let r = await panel.call('/accounts?q=contis');
  assert.equal(r.body.list[0].hasPassword, true);
  assert.equal(r.body.status.engine, 'SQLite');
  r = await panel.call('/accounts/Contista/reset', { method: 'POST' });
  assert.equal(server.accounts.get('Contista').hasPassword, false);
  // a senha nunca vai para o log
  assert.ok(!server.log.backlog().some((l) => /abc123/.test(l.m ?? l)));
});

test('exportar só algumas partes; a prévia mostra o conteúdo e a restauração aplica só o marcado', async () => {
  let r = await panel.call('/config/parts');
  assert.ok(r.body.parts.settings && r.body.parts.blocks);
  r = await panel.call('/config/export?parts=settings,worlds&only=hub');
  assert.equal(r.status, 200);
  const zip = r.body;
  const names = Object.keys(unzipSync(new Uint8Array(zip)));
  assert.ok(names.includes('settings.json'));
  assert.ok(names.includes('worlds/hub/meta.json'));
  assert.ok(!names.some((n) => n.startsWith('lists/') || n.startsWith('players/') || n.includes('/regions/')));
  assert.ok(!names.some((n) => n.startsWith('worlds/') && !n.startsWith('worlds/hub/')));
  r = await panel.call('/config/inspect', { method: 'POST', raw: zip });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.settings, true);
  assert.deepEqual(r.body.worlds.map((w) => [w.id, w.exists]), [['hub', true]]);
  assert.equal(r.body.accounts, false);
  // só os mundos: as configurações do pacote não são aplicadas
  const motd = server.cfg.motd;
  await panel.call('/settings', { method: 'PUT', body: { motd: 'mudou depois' } });
  r = await panel.call('/config/import?parts=worlds', { method: 'POST', raw: zip });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.settings, false);
  assert.deepEqual(r.body.worlds, ['hub']);
  assert.equal(server.cfg.motd, 'mudou depois');
  await panel.call('/settings', { method: 'PUT', body: { motd } });
});

test('exportar e restaurar a configuração (com mundos e contas)', async () => {
  await panel.call('/settings', { method: 'PUT', body: { motd: 'Antes da atualização' } });
  const sky = server.worlds.get('sky');
  const isl = Object.values(sky.settings.minigame.islands)[0];
  let r = await panel.call('/config/export?worlds=1&accounts=1');
  assert.equal(r.status, 200);
  const zip = r.body;
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  // "atualização" bagunçou tudo
  await panel.call('/settings', { method: 'PUT', body: { motd: 'outra coisa' } });
  await panel.call('/worlds/hub', { method: 'PATCH', body: { portals: [] } });
  r = await panel.call('/worlds/sky', { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(server.worlds.get('sky'), null);
  r = await panel.call('/config/import', { method: 'POST', raw: zip });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(server.cfg.motd, 'Antes da atualização');
  assert.ok(r.body.created.includes('sky'));
  assert.ok(server.worlds.get('hub').settings.portals.length >= 3);
  // a ilha do Skyblock voltou com os blocos
  const back = server.worlds.get('sky');
  const [cx, cy, cz] = server.games.get('sky').center(isl);
  assert.equal(await back.getMod(cx, cy, cz), 'grass');
  assert.equal(r.body.accounts, true);
  assert.ok(server.accounts.get('Contista'));
  // zip qualquer é recusado
  r = await panel.call('/config/import', { method: 'POST', raw: Buffer.from(zipSync({ 'x.txt': strToU8('oi') })) });
  assert.equal(r.status, 400);
});
