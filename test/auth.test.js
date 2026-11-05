// Senha obrigatória (auth.required): sala de espera, /registrar, /login e o campo "Senha da conta".

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { defaultConfig } from '../src/config.js';
import { PROTOCOL_VERSION } from '../src/constants.js';
import { createLogger } from '../src/log.js';
import { GameServer } from '../src/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelion-auth-'));
let server;

class Client {
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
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
  async hello(name, extra = {}) {
    await this.open;
    this.send({ t: 'hello', proto: PROTOCOL_VERSION, version: '1.1.0', name, ...extra });
  }
  sys(re) {
    return this.wait('chat', (m) => m.sys && re.test(m.m));
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

before(async () => {
  server = await new GameServer(
    defaultConfig({
      host: '127.0.0.1',
      port: 0,
      dataDir: path.join(tmp, 'data'),
      worldsDir: path.join(tmp, 'worlds'),
      world: { dir: path.join(tmp, 'world'), seed: '5' },
      autosaveSeconds: 3600,
      motd: '',
      auth: { required: true, maxAttempts: 3, lockMinutes: 1 },
    }),
    createLogger({ quiet: true }),
  ).start();
});

after(async () => {
  await server?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('nome novo: sala de espera até /registrar; nada de jogar antes', async () => {
  const a = new Client();
  await a.hello('Novata');
  const w = await a.wait('welcome');
  assert.equal(w.name, 'Novata');
  assert.equal(w.token, undefined); // token só depois da senha
  assert.deepEqual(w.you.data, {});
  await a.sys(/registrar/);
  // não aparece para ninguém, não fala, não constrói
  assert.equal(server.byName.has('novata'), false);
  a.send({ t: 'chat', m: 'oi' }); // texto puro vale como senha: curta demais
  await a.sys(/6 caracteres/);
  a.send({ t: 'chat', m: '/help' });
  await a.sys(/Crie sua senha/);
  a.send({ t: 'block', x: 1, y: 70, z: 1, b: 'stone' });
  assert.match((await a.wait('block_reject')).why, /conta/);
  // ninguém mais entra com o nome enquanto ela está na sala de espera
  const b = new Client();
  await b.hello('Novata');
  assert.match((await b.wait('kick')).reason, /conectado/);
  // senhas que não servem
  a.send({ t: 'chat', m: '/registrar abc abc' });
  await a.sys(/6 caracteres/);
  a.send({ t: 'chat', m: '/registrar segredo1 segredo2' });
  await a.sys(/não são iguais/);
  a.send({ t: 'chat', m: '/registrar segredo1 segredo1' });
  const sw = await a.wait('world');
  assert.equal(typeof sw.token, 'string');
  await a.sys(/Conta criada/);
  assert.equal(server.byName.has('novata'), true);
  assert.equal(server.accounts.get('Novata').hasPassword, true);
  // e a senha nunca foi para o banco em texto
  assert.doesNotMatch(server.accounts.get('Novata').passHash, /segredo1/);
  // como o jogo: recarrega a cena, confirma com "ready" e só então manda o inventário
  a.send({ t: 'ready', epoch: sw.epoch });
  a.send({ t: 'data', d: { inventory: [['stone', 3, 0]] } });
  a.send({ t: 'ping', n: 1 });
  await a.wait('pong');
  await a.close();
});

test('nome com senha: outro computador cai na sala de espera e só entra com /login', async () => {
  const intruso = new Client();
  await intruso.hello('Novata'); // sem token e sem senha
  const w = await intruso.wait('welcome');
  assert.deepEqual(w.you.data, {}); // o inventário da dona não vaza
  await intruso.sys(/\/login/);
  intruso.send({ t: 'chat', m: '/registrar outra123 outra123' });
  await intruso.sys(/já tem senha/);
  intruso.send({ t: 'chat', m: '/login errada1' });
  await intruso.sys(/incorreta/);
  intruso.send({ t: 'chat', m: '/login errada2' });
  await intruso.sys(/incorreta/);
  intruso.send({ t: 'chat', m: '/login errada3' });
  assert.match((await intruso.wait('kick')).reason, /erradas demais/);
  await intruso.closed;
  // bloqueado por um tempo neste IP, mesmo reconectando
  const de_novo = new Client();
  await de_novo.hello('Novata');
  assert.match((await de_novo.wait('kick')).reason, /Tente de novo/);
  server.loginFails.clear();

  const dona = new Client();
  await dona.hello('Novata');
  await dona.wait('welcome');
  dona.send({ t: 'chat', m: '/login segredo1' });
  const sw = await dona.wait('world');
  assert.deepEqual(sw.you.data.inventory, [['stone', 3, 0]]); // agora sim, o inventário dela
  await dona.sys(/Senha conferida/);
  await dona.close();
});

test('campo "Senha da conta": entra direto com a senha certa, recusa a errada, cria conta para nome novo', async () => {
  const ok = new Client();
  await ok.hello('Novata', { account: 'segredo1' });
  const w = await ok.wait('welcome');
  assert.equal(typeof w.token, 'string');
  assert.deepEqual(w.you.data.inventory, [['stone', 3, 0]]);
  await ok.close();

  const errada = new Client();
  await errada.hello('Novata', { account: 'nada-a-ver' });
  assert.match((await errada.wait('kick')).reason, /incorreta/);
  server.loginFails.clear();

  const nova = new Client();
  await nova.hello('Recem', { account: 'minhasenha' });
  await nova.wait('welcome');
  await nova.sys(/Conta criada/);
  assert.ok(server.accounts.verify('Recem', 'minhasenha'));
  await nova.close();
});

test('nome antigo (só token) continua do dono: outro computador não registra por cima', async () => {
  const crypto = await import('node:crypto');
  await server.players.save({ name: 'Antigo', tokenHash: crypto.createHash('sha256').update('tok-do-dono').digest('hex') });
  const outro = new Client();
  await outro.hello('Antigo');
  assert.match((await outro.wait('kick')).reason, /já tem dono/);
  const dono = new Client();
  await dono.hello('Antigo', { token: 'tok-do-dono' });
  await dono.wait('welcome');
  await dono.sys(/registrar/);
  await dono.close();
});

test('quem tem a senha derruba alguém parado na sala de espera com o nome', async () => {
  const parado = new Client();
  await parado.hello('Novata');
  await parado.wait('welcome');
  const dona = new Client();
  await dona.hello('Novata', { account: 'segredo1' });
  await dona.wait('welcome');
  assert.match((await parado.wait('kick')).reason, /dono deste nome/);
  await dona.close();
});

test('sem barra: a senha digitada pura no chat registra (duas vezes) e entra; e não vaza no chat depois', async () => {
  const a = new Client();
  await a.hello('Simples');
  await a.wait('welcome');
  a.send({ t: 'chat', m: 'batata123' });
  await a.sys(/de novo para confirmar/);
  a.send({ t: 'chat', m: 'batata123' });
  const sw = await a.wait('world');
  a.send({ t: 'ready', epoch: sw.epoch });
  await a.sys(/Conta criada/);
  a.send({ t: 'chat', m: 'batata123' });
  await a.sys(/não foi enviada/);
  await a.close();

  const b = new Client();
  await b.hello('Simples');
  await b.wait('welcome');
  b.send({ t: 'chat', m: 'batata123' });
  await b.wait('world');
  await b.sys(/Senha conferida/);
  await b.close();
});
