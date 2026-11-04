// ops.json, bans.json, ip-bans.json e whitelist.json (nomes guardados em minúsculas).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

class JsonList {
  constructor(file) {
    this.file = file;
    this.items = new Map(); // chave -> registro
    if (fs.existsSync(file)) {
      for (const it of JSON.parse(fs.readFileSync(file, 'utf8'))) this.items.set(it.key, it);
    }
  }
  has(key) {
    return this.items.has(key.toLowerCase());
  }
  get(key) {
    return this.items.get(key.toLowerCase());
  }
  async add(key, extra = {}) {
    this.items.set(key.toLowerCase(), { key: key.toLowerCase(), ...extra, at: new Date().toISOString() });
    await this.save();
  }
  async remove(key) {
    const had = this.items.delete(key.toLowerCase());
    if (had) await this.save();
    return had;
  }
  keys() {
    return [...this.items.keys()];
  }
  async save() {
    const tmp = `${this.file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify([...this.items.values()], null, 2));
    await fsp.rename(tmp, this.file);
  }
}

export function loadLists(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  return {
    ops: new JsonList(path.join(dataDir, 'ops.json')),
    bans: new JsonList(path.join(dataDir, 'bans.json')),
    ipBans: new JsonList(path.join(dataDir, 'ip-bans.json')),
    whitelist: new JsonList(path.join(dataDir, 'whitelist.json')),
  };
}
