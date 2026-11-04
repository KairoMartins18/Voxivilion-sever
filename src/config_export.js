// Exportar / restaurar a configuração do servidor num .zip (painel → Configurações).
//
// O pacote sempre leva o que dá trabalho refazer à mão:
//   manifest.json                    formato, data, versão
//   settings.json                    tudo o que o painel muda (nome, MOTD, senha, placar, mundo de entrada...)
//   config.json                      o arquivo de configuração, se houver
//   lists/ops.json, bans.json, ip-bans.json, whitelist.json
//   worlds/<id>/meta.json            cada mundo: nome, seed, tipo, spawn, proteção, portais e as opções
//                                    dos minigames (lojinhas e parkour do lobby, câmaras, ilhas, terrenos)
// e, se marcado:
//   worlds/<id>/regions/*            os blocos de cada mundo (mundos=1)
//   accounts/voxelion.db + players/  contas, moedas, perfis e o estado dos jogadores (contas=1)
//
// Ao restaurar (depois de uma atualização, num servidor novo...), o que veio no pacote substitui o
// atual: configurações e listas valem na hora; mundos que existem recebem as configurações (e os
// blocos, se vieram); mundos que não existem são criados.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { RUNTIME_KEYS, applySettings, saveSettings } from './config.js';
import { loadLists } from './lists.js';
import { WORLD_ID_RE } from './worlds.js';

export const FORMAT = 'voxelion-config';
const LIST_FILES = ['ops.json', 'bans.json', 'ip-bans.json', 'whitelist.json'];
const PLAYER_RE = /^players\/[a-z0-9_]{3,16}\.json$/;
const REGION_RE = /^regions\/r\.-?\d+\.-?\d+\.(vrg|bin)$/;

const readIf = async (file) => {
  try {
    return new Uint8Array(await fsp.readFile(file));
  } catch {
    return null;
  }
};

export async function exportConfig(server, { worlds = false, accounts = false } = {}) {
  const { cfg } = server;
  const files = {};
  const add = (name, data, level = 6) => (files[name] = [data instanceof Uint8Array ? data : strToU8(data), { level }]);
  const includes = ['settings', 'lists', 'worlds-config'];
  const settings = Object.fromEntries(RUNTIME_KEYS.map((k) => [k, cfg[k]]));
  add('settings.json', JSON.stringify(settings, null, 2));
  if (cfg._file) {
    const c = await readIf(cfg._file);
    if (c) add('config.json', c);
  }
  for (const f of LIST_FILES) {
    const d = await readIf(path.join(cfg.dataDir, f));
    if (d) add(`lists/${f}`, d);
  }
  await server.worlds.saveAll();
  for (const w of server.worlds.list()) {
    add(`worlds/${w.id}/meta.json`, await fsp.readFile(path.join(w.dir, 'meta.json')));
    if (!worlds) continue;
    for (const f of await fsp.readdir(path.join(w.dir, 'regions')).catch(() => [])) {
      if (REGION_RE.test(`regions/${f}`)) add(`worlds/${w.id}/regions/${f}`, new Uint8Array(await fsp.readFile(path.join(w.dir, 'regions', f))), 0);
    }
  }
  if (worlds) includes.push('worlds');
  if (accounts) {
    includes.push('accounts');
    for (const s of server.byName.values()) await server._savePlayer(s);
    if (server.accounts?.enabled) {
      const tmp = path.join(os.tmpdir(), `voxelion-db-${process.pid}-${Date.now()}.db`);
      server.accounts.backupTo(tmp);
      add('accounts/voxelion.db', new Uint8Array(await fsp.readFile(tmp)));
      await fsp.rm(tmp, { force: true });
    }
    const pdir = path.join(cfg.dataDir, 'players');
    for (const f of await fsp.readdir(pdir).catch(() => [])) {
      if (PLAYER_RE.test(`players/${f}`)) add(`players/${f}`, new Uint8Array(await fsp.readFile(path.join(pdir, f))));
    }
  }
  add('manifest.json', JSON.stringify({ format: FORMAT, version: 1, exportedAt: new Date().toISOString(), server: cfg.serverName, gameVersion: cfg.gameVersion, worlds: server.worlds.list().map((w) => w.id), includes }, null, 2));
  return Buffer.from(zipSync(files));
}

/** Restaura um pacote. Devolve um resumo do que foi aplicado. */
export async function importConfig(server, buf) {
  const { cfg } = server;
  let files;
  try {
    files = unzipSync(new Uint8Array(buf));
  } catch {
    throw new Error('Arquivo não é um .zip válido.');
  }
  const get = (n) => files[n] ?? files[n.replace(/\//g, '\\')];
  let manifest;
  try {
    manifest = JSON.parse(strFromU8(get('manifest.json')));
  } catch {
    manifest = null;
  }
  if (manifest?.format !== FORMAT) throw new Error('Este .zip não é uma exportação de configuração do Voxelion (falta o manifest.json).');
  const done = { settings: false, lists: 0, worlds: [], created: [], accounts: false, players: 0 };

  // configurações (as do painel) e o config.json
  if (get('settings.json')) {
    const st = JSON.parse(strFromU8(get('settings.json')));
    applySettings(cfg, st);
    saveSettings(cfg);
    server.whitelistOn = !!cfg.whitelist;
    done.settings = true;
  }
  if (get('config.json') && cfg._file) {
    await fsp.writeFile(`${cfg._file}.tmp`, get('config.json'));
    await fsp.rename(`${cfg._file}.tmp`, cfg._file);
    done.configFile = true; // vale no próximo reinício
  }

  // listas
  for (const f of LIST_FILES) {
    const d = get(`lists/${f}`);
    if (!d) continue;
    JSON.parse(strFromU8(d)); // confere antes de gravar
    await fsp.writeFile(path.join(cfg.dataDir, f), d);
    done.lists++;
  }
  if (done.lists) server.lists = loadLists(cfg.dataDir);

  // mundos
  const ids = new Set(Object.keys(files).map((n) => n.replace(/\\/g, '/').match(/^worlds\/([^/]+)\/meta\.json$/)?.[1]).filter(Boolean));
  for (const id of ids) {
    if (!WORLD_ID_RE.test(id)) continue;
    const meta = JSON.parse(strFromU8(get(`worlds/${id}/meta.json`)));
    const regions = Object.keys(files).map((n) => n.replace(/\\/g, '/')).filter((n) => n.startsWith(`worlds/${id}/regions/`) && REGION_RE.test(n.slice(`worlds/${id}/`.length)));
    const w = server.worlds.get(id);
    if (w && !regions.length) {
      // só a configuração: nome, spawn, proteção, portais, minigame
      for (const k of ['name', 'server', 'server_spawn', 'start_time', 'mode']) if (meta[k] !== undefined) w.meta[k] = meta[k];
      await w.save();
      server.restartGame(w);
      done.worlds.push(id);
      continue;
    }
    // mundo novo, ou com blocos: monta um zip só dele e usa a mesma importação do painel
    const sub = { 'meta.json': get(`worlds/${id}/meta.json`) };
    for (const n of regions) sub[n.slice(`worlds/${id}/`.length)] = get(n);
    await server.importWorld(id, Buffer.from(zipSync(sub)), !!w);
    (w ? done.worlds : done.created).push(id);
  }
  if (cfg.defaultWorld && !server.worlds.get(cfg.defaultWorld)) cfg.defaultWorld = '';

  // contas e jogadores
  const db = get('accounts/voxelion.db');
  if (db && server.accounts) {
    const file = server.accounts.file;
    server.accounts.close();
    await fsp.writeFile(`${file}.chegando`, db);
    for (const ext of ['-wal', '-shm']) await fsp.rm(`${file}${ext}`, { force: true });
    await fsp.rename(`${file}.chegando`, file);
    server.accounts.open();
    done.accounts = true;
  }
  const pdir = path.join(cfg.dataDir, 'players');
  fs.mkdirSync(pdir, { recursive: true });
  for (const n of Object.keys(files)) {
    const name = n.replace(/\\/g, '/');
    if (!PLAYER_RE.test(name)) continue;
    if (server.byName.has(path.basename(name, '.json'))) continue; // online: o estado atual vale
    await fsp.writeFile(path.join(pdir, path.basename(name)), get(n));
    done.players++;
  }

  server.hudManager.refreshAll();
  await server.onSettingsChanged?.();
  server.log.info(`Painel: configuração restaurada (${JSON.stringify(done)})`);
  return { ok: true, from: manifest.exportedAt, server: manifest.server, ...done };
}
