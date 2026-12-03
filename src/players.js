// Registro persistente de cada jogador: data/players/<nome>.json
// (com o banco de dados ligado, o perfil — moedas, loja, estatísticas — vem do banco: onLoad/onSave)
//
// Com as contas do jogo (padrão, src/game_accounts.js), cada nome fica preso ao uid da conta que entrou
// com ele primeiro (rec.uid), e o índice uid -> nome (data/account_uids.json) leva o registro junto quando
// a conta troca de nome no launcher.
//
// Sem contas do jogo (gameAccounts.required = false, ex.: LAN de teste), o nome é "reservado" no primeiro
// login: o servidor gera um token secreto, devolve ao cliente e guarda só o hash. Nos próximos logins o
// cliente precisa mandar o mesmo token. Em ambos os casos, um admin libera o nome com /resetauth <nome>.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function tokenMatches(tokenHash, token) {
  if (!token) return false;
  const a = Buffer.from(tokenHash, 'hex');
  const b = Buffer.from(hash(token), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class PlayerStore {
  /** legacy: pasta antiga (world/players, de quando havia um mundo só) lida se o jogador não estiver em dir. */
  constructor(dir, legacy = null) {
    this.dir = dir;
    this.legacy = legacy;
    this.onLoad = null; // (rec) => void: o banco de dados completa o registro
    this.onSave = null; // (rec) => void: e grava o perfil
    fs.mkdirSync(dir, { recursive: true });
    this.uidFile = path.join(path.dirname(dir), 'account_uids.json');
    this._uids = null;
  }

  /** uid da conta do jogo -> nome (minúsculo) com que entrou pela última vez. */
  uids() {
    if (!this._uids) {
      try {
        this._uids = JSON.parse(fs.readFileSync(this.uidFile, 'utf8'));
      } catch {
        this._uids = {};
      }
    }
    return this._uids;
  }

  async _saveUids() {
    const tmp = `${this.uidFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.uids(), null, 2));
    await fsp.rename(tmp, this.uidFile);
  }

  /** Nome com que essa conta entrou da última vez (ou null). */
  nameForUid(uid) {
    return this.uids()[uid] ?? null;
  }

  /**
   * Conta do jogo já conferida (uid do Firebase). Devolve { ok, record, renamedFrom? } ou { ok: false, reason }.
   * - nome preso a outra conta: recusa;
   * - nome reservado antes das contas (só token): passa para a conta se este computador tiver o token;
   * - a conta entrou antes com outro nome (trocou no launcher): o registro (posição, itens, moedas) vem junto.
   */
  async authenticateAccount(name, uid, token) {
    const key = name.toLowerCase();
    let rec = await this.load(name);
    if (rec?.uid && rec.uid !== uid) return { ok: false, reason: 'Este nome pertence a outra conta neste servidor.' };
    if (!rec?.uid && rec?.tokenHash && !tokenMatches(rec.tokenHash, token)) {
      return {
        ok: false,
        reason: `O nome ${name} já tinha dono neste servidor antes das contas do jogo. Entre uma vez pelo computador antigo, ou peça a um admin: /resetauth ${name}`,
      };
    }
    let renamedFrom = null;
    const prev = this.uids()[uid];
    if (!rec && prev && prev !== key) {
      const old = await this.load(prev);
      if (old?.uid === uid) {
        renamedFrom = old.name;
        rec = old;
      }
    }
    rec = { ...(rec ?? {}), name, uid, firstJoin: rec?.firstJoin ?? new Date().toISOString() };
    delete rec.tokenHash;
    if (renamedFrom) {
      await this.save(rec); // grava com o nome novo antes de apagar o antigo
      await fsp.rm(this._file(renamedFrom)).catch(() => {});
    }
    this.uids()[uid] = key;
    await this._saveUids();
    return { ok: true, record: rec, renamedFrom };
  }

  _file(name, dir = this.dir) {
    return path.join(dir, `${name.toLowerCase()}.json`);
  }

  async load(name) {
    for (const dir of [this.dir, this.legacy]) {
      if (!dir) continue;
      try {
        const rec = JSON.parse(await fsp.readFile(this._file(name, dir), 'utf8'));
        if (dir === this.legacy) rec._legacy = true;
        this.onLoad?.(rec);
        return rec;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    return null;
  }

  /** Todos os jogadores que já entraram (para o painel). */
  async all() {
    const out = [];
    for (const f of await fsp.readdir(this.dir).catch(() => [])) {
      if (!f.endsWith('.json')) continue;
      try {
        const r = JSON.parse(await fsp.readFile(path.join(this.dir, f), 'utf8'));
        out.push({ name: r.name, firstJoin: r.firstJoin ?? r.profile?.firstJoin, lastSeen: r.lastSeen ?? r.lastJoin, lastIp: r.lastIp, world: r.world, coins: r.profile?.coins ?? 0, owned: r.profile?.owned?.length ?? 0 });
      } catch {
        // arquivo corrompido: ignora na listagem
      }
    }
    return out;
  }

  async save(rec) {
    delete rec._legacy;
    const file = this._file(rec.name);
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(rec, null, 2));
    await fsp.rename(tmp, file);
    this.onSave?.(rec);
  }

  /**
   * Confere o token. Devolve { ok, record, newToken? }.
   * Primeiro login (ou depois de /resetauth): cria o token e o devolve em newToken.
   */
  async authenticate(name, token) {
    let rec = await this.load(name);
    if (rec?.uid) return { ok: false, reason: 'Este nome pertence a uma conta do jogo: entre pelo launcher com ela.' };
    if (rec?.tokenHash) {
      if (!token) return { ok: false, reason: 'Este nome já tem dono neste servidor (token ausente).' };
      if (!tokenMatches(rec.tokenHash, token)) return { ok: false, reason: 'Token inválido para este nome.' };
      return { ok: true, record: rec };
    }
    const newToken = crypto.randomBytes(24).toString('base64url');
    rec = { ...(rec ?? {}), name, tokenHash: hash(newToken), firstJoin: rec?.firstJoin ?? new Date().toISOString() };
    return { ok: true, record: rec, newToken };
  }

  async resetAuth(name) {
    const rec = await this.load(name);
    if (!rec) return false;
    if (rec.uid && this.uids()[rec.uid] === name.toLowerCase()) {
      delete this.uids()[rec.uid];
      await this._saveUids();
    }
    delete rec.tokenHash;
    delete rec.uid;
    await this.save(rec);
    return true;
  }
}
