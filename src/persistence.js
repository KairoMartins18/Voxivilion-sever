// Proteção dos mundos na nuvem (Render, Railway, Fly.io):
//  - confere se a pasta dos mundos está num volume persistente. Sem volume, o disco do contêiner é
//    apagado a cada deploy. Com REQUIRE_VOLUME=true o servidor nem sobe (melhor um deploy que falha
//    do que jogadores construindo num disco que vai sumir);
//  - backups .zip de cada mundo ao subir (antes de qualquer coisa do deploy novo mexer neles) e a
//    cada N horas, guardando os últimos K por mundo em <volume>/backups.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const CLOUD_ENV = ['RENDER', 'RAILWAY_ENVIRONMENT', 'FLY_APP_NAME'];

export function onCloud(env = process.env) {
  return CLOUD_ENV.some((k) => env[k]);
}

/** A pasta está num sistema de arquivos diferente do da aplicação (= volume montado)? */
export function isSeparateVolume(dir, appDir = process.cwd()) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return fs.statSync(dir).dev !== fs.statSync(appDir).dev;
  } catch {
    return false;
  }
}

/**
 * Confere o volume. Devolve { cloud, persistent, required }. Lança erro se o volume é obrigatório
 * e não está montado.
 */
export function checkVolume(cfg, log, env = process.env, appDir = process.cwd()) {
  const cloud = onCloud(env);
  const required = /^(1|true|yes|sim)$/i.test(env.REQUIRE_VOLUME ?? '');
  const persistent = isSeparateVolume(cfg.worldsDir, appDir) && isSeparateVolume(cfg.dataDir, appDir);
  const out = { cloud, required, persistent: cloud || required ? persistent : null };
  if ((cloud || required) && !persistent) {
    const msg =
      `A pasta dos mundos (${cfg.worldsDir}) NÃO está num volume persistente: tudo o que for construído ` +
      'será apagado no próximo deploy. Monte o disco/volume da plataforma em /srv.';
    if (required) throw new Error(`${msg} (REQUIRE_VOLUME=true: o servidor não vai subir assim)`);
    log.error(msg);
  } else if (cloud) {
    log.info(`Mundos em volume persistente: ${cfg.worldsDir}`);
  }
  return out;
}

export class Backups {
  constructor(server) {
    this.server = server;
    this.dir = server.cfg.backups.dir;
    this.last = null; // { at, files, error? }
    this.timer = null;
  }

  get cfg() {
    return this.server.cfg.backups;
  }

  start() {
    if (!this.cfg.enabled) return;
    const hours = Number(this.cfg.everyHours) || 0;
    if (hours > 0) {
      this.timer = setInterval(() => this.run('periódico').catch(() => {}), hours * 3600_000);
      this.timer.unref?.();
    }
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Um .zip por mundo; apaga os mais antigos além de "keep". */
  async run(reason = 'manual') {
    const { server } = this;
    await fsp.mkdir(this.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const files = [];
    try {
      for (const w of server.worlds.list()) {
        await w.save();
        const buf = await server.worlds.exportZip(w.id);
        const file = path.join(this.dir, `${w.id}-${stamp}.zip`);
        await fsp.writeFile(`${file}.tmp`, buf);
        await fsp.rename(`${file}.tmp`, file);
        files.push(path.basename(file));
        await this._prune(w.id);
      }
      // o banco de contas (cópia consistente com VACUUM INTO, mesmo aberto)
      if (server.accounts?.enabled) {
        const file = path.join(this.dir, `banco-${stamp}.db`);
        server.accounts.backupTo(file);
        files.push(path.basename(file));
        await this._prune('banco', 'db');
      }
      this.last = { at: new Date().toISOString(), reason, files };
      server.log.info(`Backup (${reason}): ${files.length} mundo(s) em ${this.dir}`);
    } catch (err) {
      this.last = { at: new Date().toISOString(), reason, files, error: String(err.message ?? err) };
      server.log.error(`Backup falhou: ${err.stack ?? err}`);
    }
    return this.last;
  }

  async _prune(id, ext = 'zip') {
    const keep = Math.max(1, Number(this.cfg.keep) || 1);
    const re = new RegExp(`^${id}-\\d{4}-\\d{2}-\\d{2}T[\\d-]+\\.${ext}$`);
    const mine = (await fsp.readdir(this.dir)).filter((f) => re.test(f)).sort();
    for (const f of mine.slice(0, Math.max(0, mine.length - keep))) await fsp.rm(path.join(this.dir, f), { force: true });
  }

  async list() {
    const names = await fsp.readdir(this.dir).catch(() => []);
    const out = [];
    for (const f of names.filter((n) => n.endsWith('.zip') || n.endsWith('.db')).sort().reverse()) {
      const st = await fsp.stat(path.join(this.dir, f)).catch(() => null);
      if (st) out.push({ file: f, size: st.size, at: st.mtime.toISOString() });
    }
    return out;
  }
}
