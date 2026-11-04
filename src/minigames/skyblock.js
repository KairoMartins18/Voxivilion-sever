// Skyblock: cada jogador ganha a ilha clássica em "L" no vazio (terra, uma árvore, areia, uma fonte
// de água e uma de lava presas na terra, para montar o gerador de pedregulho). O resto é com ele.
// /ilha volta para ela; /ilha reiniciar confirmar começa de novo.

import { IslandGame } from './islands.js';

const DEFAULTS = {
  origin: [0, 64, 200],
  spacing: 120,
  perRow: 12,
  blocksPerLevel: 50, // nível da ilha = blocos colocados / isto
};

/** Blocos da ilha com o centro (chão onde o jogador nasce) em x, y, z. */
export function skyblockIsland(x, y, z) {
  const out = [];
  const put = (dx, dy, dz, b) => out.push([x + dx, y + dy, z + dz, b]);
  const inL = (dx, dz) => (dx >= -1 && dx <= 4 && dz >= -1 && dz <= 1) || (dx >= -1 && dx <= 1 && dz >= 2 && dz <= 4);
  for (let dx = -1; dx <= 4; dx++) {
    for (let dz = -1; dz <= 4; dz++) {
      if (!inL(dx, dz)) continue;
      put(dx, -2, dz, dz >= 2 ? 'sand' : 'dirt'); // o braço do "L" tem areia embaixo
      put(dx, -1, dz, 'dirt');
      put(dx, 0, dz, 'grass');
    }
  }
  // fontes cercadas por terra dos quatro lados (não escorrem até o jogador abrir caminho)
  put(0, 0, 3, 'water');
  put(3, 0, 0, 'lava');
  put(0, -3, 0, 'bedrock');
  // árvore no canto
  const [tx, tz] = [-1, -1];
  for (let dy = 1; dy <= 4; dy++) put(tx, dy, tz, 'oak_log');
  for (let dy = 3; dy <= 6; dy++) {
    const r = dy <= 4 ? 2 : 1;
    for (let lx = -r; lx <= r; lx++) {
      for (let lz = -r; lz <= r; lz++) {
        if (Math.abs(lx) === r && Math.abs(lz) === r && (r === 2 || dy === 6)) continue; // sem as quinas
        if (lx === 0 && lz === 0 && dy <= 4) continue; // tronco
        put(tx + lx, dy, tz + lz, 'oak_leaves');
      }
    }
  }
  return out;
}

export class Skyblock extends IslandGame {
  constructor(server, world) {
    super(server, world, DEFAULTS);
    this.counting = new Set();
  }

  newIsland() {
    return { level: 0, blocks: 0 };
  }

  top(isl) {
    const [x, y, z] = this.center(isl);
    return [x + 0.5, y + 1, z + 1.5];
  }

  async build(isl) {
    const [x, y, z] = this.center(isl);
    await this.setBlocks(skyblockIsland(x, y, z));
  }

  async onJoin(s) {
    const fresh = !this.cfg.islands[s.name.toLowerCase()];
    const isl = this.island(s);
    if (fresh) {
      await this.build(isl);
      await this.world.save();
      s.teleport(this.top(isl));
      s.title('Skyblock', 'Uma ilha, uma árvore e o vazio. Boa sorte!', 5);
      s.system('Junte água e lava para fazer pedregulho sem fim. /ilha volta para a ilha; /ilha reiniciar começa do zero.');
    }
    this.count(s);
    this.drawHud(s);
  }

  async resetIsland(s) {
    const isl = this.island(s);
    await this.clearArea(isl);
    Object.assign(isl, this.newIsland());
    await this.build(isl);
    await this.world.save();
    s.teleport(this.top(isl));
    s.title('Ilha nova', '', 3);
  }

  /** Recalcula quantos blocos o jogador tem na ilha (sem contar a ilha inicial). */
  async count(s) {
    const key = s.name.toLowerCase();
    const isl = this.cfg.islands[key];
    if (!isl || this.counting.has(key)) return;
    this.counting.add(key);
    try {
      const [x, , z] = this.center(isl);
      const half = Math.floor(this.cfg.spacing / 2) - 1;
      const mods = await this.world.modsInBox(x - half, 0, z - half, x + half, 449, z + half);
      const blocks = Math.max(0, mods.filter((m) => m[3] !== 'air').length - skyblockIsland(0, 0, 0).length);
      const level = Math.floor(blocks / Math.max(1, this.cfg.blocksPerLevel));
      if (level > (isl.level ?? 0)) {
        s.title(`Ilha nível ${level}`, '', 3);
        this.say(`A ilha de ${s.name} chegou ao nível ${level}!`);
        this.server.economy.add(s, 20 * (level - (isl.level ?? 0)), `ilha nível ${level}`);
      }
      Object.assign(isl, { blocks, level });
    } finally {
      this.counting.delete(key);
    }
  }

  tick(dt) {
    this.countT = (this.countT ?? 0) - dt;
    if (this.countT <= 0) {
      this.countT = 15;
      for (const s of this.players) this.count(s).catch(() => {});
    }
    super.tick(dt);
  }

  drawHud(s) {
    const isl = this.island(s, false);
    if (!isl) return;
    const next = ((isl.level ?? 0) + 1) * this.cfg.blocksPerLevel;
    s.hud('&bSkyblock', [
      '&7Nível da ilha', `&a${isl.level ?? 0}`, '',
      `&7Blocos: &f${isl.blocks ?? 0}`, `&7Próximo nível: &e${Math.max(0, next - (isl.blocks ?? 0))}`, '',
      '&7/ilha volta para a ilha',
    ]);
  }

  status() {
    return {
      islands: Object.values(this.cfg.islands)
        .map((v) => ({ name: v.name, level: v.level ?? 0, blocks: v.blocks ?? 0 }))
        .sort((a, b) => b.blocks - a.blocks),
    };
  }
}
