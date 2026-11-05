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

/** Partes que dá para escolher no painel (na exportação e na restauração). */
export const PARTS = {
  settings: 'Nome, MOTD, senha de entrada, vagas, placar, mundo de entrada e o config.json',
  lists: 'Quem é admin, quem está banido (por nome e por IP) e a whitelist',
  worlds: 'Spawn, proteção, portais e as opções dos minigames de cada mundo (sem os blocos)',
  blocks: 'Tudo o que foi construído em cada mundo (arquivo bem maior)',
  accounts: 'Senhas (só o hash), moedas, perfis, inventário e posição dos jogadores',
};

/** Normaliza as opções: { parts: [...], worldIds: [...] } ou o formato antigo { worlds, accounts }. */
function partsOf(opts = {}) {
  if (Array.isArray(opts.parts)) return new Set(opts.parts.filter((p) => p in PARTS));
  const out = new Set(['settings', 'lists', 'worlds']);
  if (opts.worlds) out.add('blocks');
  if (opts.accounts) out.add('accounts');
  return out;
}

const slash = (n) => n.replace(/\\/g, '/');

export async function exportConfig(server, opts = {}) {
  const { cfg } = server;
  const parts = partsOf(opts);
  const only = Array.isArray(opts.worldIds) && opts.worldIds.length ? new Set(opts.worldIds) : null;
  const files = {};
  const add = (name, data, level = 6) => (files[name] = [data instanceof Uint8Array ? data : strToU8(data), { level }]);
  if (parts.has('settings')) {
    add('settings.json', JSON.stringify(Object.fromEntries(RUNTIME_KEYS.map((k) => [k, cfg[k]])), null, 2));
    if (cfg._file) {
      const c = await readIf(cfg._file);
      if (c) add('config.json', c);
    }
  }
  if (parts.has('lists')) {
    for (const f of LIST_FILES) {
      const d = await readIf(path.join(cfg.dataDir, f));
      if (d) add(`lists/${f}`, d);
    }
  }
  const worldList = server.worlds.list().filter((w) => !only || only.has(w.id));
  if (parts.has('worlds') || parts.has('blocks')) {
    await server.worlds.saveAll();
    for (const w of worldList) {
      add(`worlds/${w.id}/meta.json`, await fsp.readFile(path.join(w.dir, 'meta.json')));
      if (!parts.has('blocks')) continue;
      for (const f of await fsp.readdir(path.join(w.dir, 'regions')).catch(() => [])) {
        if (REGION_RE.test(`regions/${f}`)) add(`worlds/${w.id}/regions/${f}`, new Uint8Array(await fsp.readFile(path.join(w.dir, 'regions', f))), 0);
      }
    }
  }
  if (parts.has('accounts')) {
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
  const includes = [...parts];
  if (parts.has('worlds') || parts.has('blocks')) includes.push('worlds-config'); // como nos pacotes antigos
  add('manifest.json', JSON.stringify({ format: FORMAT, version: 2, exportedAt: new Date().toISOString(), server: cfg.serverName, gameVersion: cfg.gameVersion, worlds: worldList.map((w) => w.id), includes }, null, 2));
  return Buffer.from(zipSync(files));
}

function openPackage(buf) {
  let files;
  try {
    files = unzipSync(new Uint8Array(buf));
  } catch {
    throw new Error('Arquivo não é um .zip válido.');
  }
  const byName = new Map(Object.keys(files).map((n) => [slash(n), files[n]]));
  const get = (n) => byName.get(n);
  let manifest;
  try {
    manifest = JSON.parse(strFromU8(get('manifest.json')));
  } catch {
    manifest = null;
  }
  if (manifest?.format !== FORMAT) throw new Error('Este .zip não é uma exportação de configuração do Voxelion (falta o manifest.json).');
  return { files, get, manifest, names: [...byName.keys()] };
}

const worldIdsIn = (names) => [...new Set(names.map((n) => n.match(/^worlds\/([^/]+)\/meta\.json$/)?.[1]).filter(Boolean))].filter((id) => WORLD_ID_RE.test(id));

/** O que tem dentro de um pacote (o painel mostra antes de restaurar). */
export function inspectConfig(server, buf) {
  const { get, manifest, names } = openPackage(buf);
  const worlds = worldIdsIn(names).map((id) => {
    let meta = {};
    try {
      meta = JSON.parse(strFromU8(get(`worlds/${id}/meta.json`)));
    } catch {
      meta = {};
    }
    return {
      id,
      name: meta.name ?? id,
      minigame: meta.server?.minigame?.type ?? null,
      regions: names.filter((n) => n.startsWith(`worlds/${id}/regions/`)).length,
      exists: !!server.worlds.get(id),
    };
  });
  return {
    exportedAt: manifest.exportedAt,
    server: manifest.server,
    gameVersion: manifest.gameVersion,
    settings: !!get('settings.json'),
    configFile: !!get('config.json'),
    lists: LIST_FILES.filter((f) => get(`lists/${f}`)),
    worlds,
    blocks: worlds.some((w) => w.regions > 0),
    accounts: !!get('accounts/voxelion.db'),
    players: names.filter((n) => PLAYER_RE.test(n)).length,
  };
}

/** Restaura um pacote. opts: { parts: [...], worldIds: [...] } (sem nada: tudo). Devolve um resumo. */
export async function importConfig(server, buf, opts = {}) {
  const { cfg } = server;
  const { get, manifest, names } = openPackage(buf);
  const parts = Array.isArray(opts.parts) ? new Set(opts.parts) : new Set(Object.keys(PARTS));
  const only = Array.isArray(opts.worldIds) && opts.worldIds.length ? new Set(opts.worldIds) : null;
  const done = { settings: false, lists: 0, worlds: [], created: [], accounts: false, players: 0 };

  // configurações (as do painel) e o config.json
  if (parts.has('settings') && get('settings.json')) {
    const st = JSON.parse(strFromU8(get('settings.json')));
    applySettings(cfg, st);
    saveSettings(cfg);
    server.whitelistOn = !!cfg.whitelist;
    done.settings = true;
  }
  if (parts.has('settings') && get('config.json') && cfg._file) {
    await fsp.writeFile(`${cfg._file}.tmp`, get('config.json'));
    await fsp.rename(`${cfg._file}.tmp`, cfg._file);
    done.configFile = true; // vale no próximo reinício
  }

  // listas
  if (parts.has('lists')) {
    for (const f of LIST_FILES) {
      const d = get(`lists/${f}`);
      if (!d) continue;
      JSON.parse(strFromU8(d)); // confere antes de gravar
      await fsp.writeFile(path.join(cfg.dataDir, f), d);
      done.lists++;
    }
    if (done.lists) server.lists = loadLists(cfg.dataDir);
  }

  // mundos: só a configuração, ou com os blocos
  if (parts.has('worlds') || parts.has('blocks')) {
    for (const id of worldIdsIn(names)) {
      if (only && !only.has(id)) continue;
      const meta = JSON.parse(strFromU8(get(`worlds/${id}/meta.json`)));
      const regions = parts.has('blocks') ? names.filter((n) => n.startsWith(`worlds/${id}/regions/`) && REGION_RE.test(n.slice(`worlds/${id}/`.length))) : [];
      const w = server.worlds.get(id);
      if (w && !regions.length) {
        if (!parts.has('worlds')) continue;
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
  }

  // contas e jogadores
  if (parts.has('accounts')) {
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
    for (const name of names) {
      if (!PLAYER_RE.test(name)) continue;
      if (server.byName.has(path.basename(name, '.json'))) continue; // online: o estado atual vale
      await fsp.writeFile(path.join(pdir, path.basename(name)), get(name));
      done.players++;
    }
  }

  server.hudManager.refreshAll();
  await server.onSettingsChanged?.();
  server.log.info(`Painel: configuração restaurada (${JSON.stringify(done)})`);
  return { ok: true, from: manifest.exportedAt, server: manifest.server, ...done };
}
