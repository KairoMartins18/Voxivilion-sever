// Registro persistente de cada jogador: world/players/<nome>.json
//
// Não existem contas no Voxelion, então o nome é "reservado" no primeiro login: o servidor gera um
// token secreto, devolve ao cliente e guarda só o hash. Nos próximos logins o cliente precisa mandar
// o mesmo token. Se o jogador perder o token, um admin usa /resetauth <nome>.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

export class PlayerStore {
  /** legacy: pasta antiga (world/players, de quando havia um mundo só) lida se o jogador não estiver em dir. */
  constructor(dir, legacy = null) {
    this.dir = dir;
    this.legacy = legacy;
    fs.mkdirSync(dir, { recursive: true });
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
        out.push({ name: r.name, firstJoin: r.firstJoin, lastSeen: r.lastSeen ?? r.lastJoin, lastIp: r.lastIp, world: r.world });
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
  }

  /**
   * Confere o token. Devolve { ok, record, newToken? }.
   * Primeiro login (ou depois de /resetauth): cria o token e o devolve em newToken.
   */
  async authenticate(name, token) {
    let rec = await this.load(name);
    if (rec?.tokenHash) {
      if (!token) return { ok: false, reason: 'Este nome já tem dono neste servidor (token ausente).' };
      const a = Buffer.from(rec.tokenHash, 'hex');
      const b = Buffer.from(hash(token), 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'Token inválido para este nome.' };
      }
      return { ok: true, record: rec };
    }
    const newToken = crypto.randomBytes(24).toString('base64url');
    rec = { ...(rec ?? {}), name, tokenHash: hash(newToken), firstJoin: rec?.firstJoin ?? new Date().toISOString() };
    return { ok: true, record: rec, newToken };
  }

  async resetAuth(name) {
    const rec = await this.load(name);
    if (!rec) return false;
    delete rec.tokenHash;
    await this.save(rec);
    return true;
  }
}
