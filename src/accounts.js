// Contas dos jogadores num banco de dados SQLite (node:sqlite, embutido no Node: nada para
// instalar e nenhum servidor de banco separado). O arquivo fica em data/voxelion.db, no mesmo
// volume persistente dos mundos, e entra nos backups.
//
// - Todo jogador ganha uma linha ao entrar; o perfil dele (moedas, itens da loja, estatísticas)
//   passa a ser lido e gravado no banco, que vale sobre o arquivo local. Posições e inventário de
//   cada mundo continuam em data/players/<nome>.json.
// - Conta com senha: /conta criar <senha> <senha>. Com ela o jogador entra de qualquer computador
//   (digitando a senha da conta na lista de servidores). Sem ela, o nome fica preso ao token do
//   computador onde entrou pela primeira vez, como antes.
// - Senhas: scrypt com sal aleatório; o banco nunca guarda a senha.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// carregado na hora de abrir: num Node sem node:sqlite o servidor sobe mesmo assim (contas desligadas)
// em vez de cair no import e deixar a versão anterior no ar
const require = createRequire(import.meta.url);

const SCRYPT_N = 16384;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 32, { N: SCRYPT_N });
  return `scrypt$${SCRYPT_N}$${salt.toString('base64')}$${h.toString('base64')}`;
}

export function verifyPassword(pw, stored) {
  const [kind, n, salt, h] = String(stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !h) return false;
  const want = Buffer.from(h, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), want.length, { N: Number(n) || SCRYPT_N });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

export function validPassword(pw) {
  const p = String(pw ?? '');
  if (p.length < 6) return 'A senha precisa ter pelo menos 6 caracteres.';
  if (p.length > 64) return 'A senha pode ter no máximo 64 caracteres.';
  return null;
}

const now = () => new Date().toISOString();

export class Accounts {
  constructor(server, file) {
    this.server = server;
    this.file = file;
    this.db = null;
    this.error = null;
  }

  get enabled() {
    return !!this.db;
  }

  /** Abre (e cria, se preciso) o banco. Um erro não derruba o servidor: fica em this.error. */
  open() {
    try {
      let DatabaseSync;
      try {
        ({ DatabaseSync } = require('node:sqlite'));
      } catch {
        throw new Error(`este Node (${process.version}) não tem node:sqlite; use Node 22.15 ou mais novo`);
      }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.db = new DatabaseSync(this.file);
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
      this.db.exec(`CREATE TABLE IF NOT EXISTS accounts (
        name_lower TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        pass_hash TEXT,
        coins INTEGER NOT NULL DEFAULT 0,
        profile TEXT,
        created_at TEXT NOT NULL,
        last_login TEXT,
        last_ip TEXT
      )`);
      this.server.log.info(`Banco de dados: ${this.file} (${this.count().accounts} conta(s))`);
    } catch (err) {
      this.error = err.message;
      this.db = null;
      this.server.log.error(`Banco de dados: não foi possível abrir ${this.file}: ${err.message}`);
    }
    return this;
  }

  close() {
    try {
      this.db?.close();
    } catch {
      // já fechado
    }
    this.db = null;
  }

  count() {
    if (!this.db) return { accounts: 0, withPassword: 0 };
    const r = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(pass_hash IS NOT NULL), 0) AS p FROM accounts').get();
    return { accounts: Number(r.n), withPassword: Number(r.p) };
  }

  /**
   * Teste de verdade: lê e consegue a trava de escrita (sem gravar nada).
   * Devolve null se está tudo certo, senão o motivo.
   */
  check() {
    if (!this.db) return this.error ?? 'banco não aberto';
    try {
      this.db.prepare('SELECT 1 AS ok').get();
      this.db.exec('BEGIN IMMEDIATE; ROLLBACK;');
      return null;
    } catch (err) {
      return err.message;
    }
  }

  status() {
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      size = 0;
    }
    const problem = this.check();
    return { engine: 'SQLite', version: this.db ? this.db.prepare('SELECT sqlite_version() AS v').get().v : null, file: this.file, size, connected: this.enabled, ok: !problem, error: problem, ...this.count() };
  }

  _row(r) {
    if (!r) return null;
    let profile = null;
    try {
      profile = r.profile ? JSON.parse(r.profile) : null;
    } catch {
      profile = null;
    }
    return { name: r.name, hasPassword: !!r.pass_hash, passHash: r.pass_hash, coins: Number(r.coins), profile, createdAt: r.created_at, lastLogin: r.last_login, lastIp: r.last_ip };
  }

  get(name) {
    if (!this.db) return null;
    return this._row(this.db.prepare('SELECT * FROM accounts WHERE name_lower = ?').get(String(name).toLowerCase()));
  }

  /** Entrou no servidor: cria a linha se não existir e marca o login. Devolve a linha. */
  touch(rec, ip) {
    if (!this.db) return null;
    const p = rec.profile ?? null;
    this.db.prepare(`INSERT INTO accounts (name_lower, name, coins, profile, created_at, last_login, last_ip) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name_lower) DO UPDATE SET name = excluded.name, last_login = excluded.last_login, last_ip = excluded.last_ip`)
      .run(rec.name.toLowerCase(), rec.name, Number(p?.coins ?? 0), p ? JSON.stringify(p) : null, now(), now(), ip ?? null);
    return this.get(rec.name);
  }

  saveProfile(rec) {
    if (!this.db || !rec?.profile || !rec.name) return;
    const p = rec.profile;
    this.db.prepare(`INSERT INTO accounts (name_lower, name, coins, profile, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(name_lower) DO UPDATE SET coins = excluded.coins, profile = excluded.profile`)
      .run(rec.name.toLowerCase(), rec.name, Number(p.coins ?? 0), JSON.stringify(p), now());
  }

  /** null tira a senha (a conta volta a depender só do token). */
  setPassword(name, pw) {
    if (!this.db) return false;
    const r = this.db.prepare('UPDATE accounts SET pass_hash = ? WHERE name_lower = ?').run(pw === null ? null : hashPassword(pw), String(name).toLowerCase());
    return Number(r.changes) > 0;
  }

  verify(name, pw) {
    const row = this.get(name);
    return !!row?.passHash && verifyPassword(pw, row.passHash);
  }

  list({ search = '', limit = 100 } = {}) {
    if (!this.db) return [];
    const q = `%${String(search).toLowerCase().replace(/[%_\\]/g, '')}%`;
    return this.db
      .prepare('SELECT name, pass_hash, coins, created_at, last_login, last_ip FROM accounts WHERE name_lower LIKE ? ORDER BY last_login DESC LIMIT ?')
      .all(q, Math.max(1, Math.min(500, Number(limit) || 100)))
      .map((r) => ({ name: r.name, hasPassword: !!r.pass_hash, coins: Number(r.coins), createdAt: r.created_at, lastLogin: r.last_login, lastIp: r.last_ip }));
  }

  /** Cópia consistente do banco (para os backups), mesmo com ele aberto. */
  backupTo(file) {
    if (!this.db) return false;
    fs.rmSync(file, { force: true });
    this.db.prepare('VACUUM INTO ?').run(file);
    return true;
  }
}
