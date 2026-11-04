// OneBlock: cada jogador ganha uma ilha que é um único bloco no vazio. Quebrou, nasce outro no
// lugar, sorteado da fase atual. As fases avançam com o número de blocos quebrados.
// O progresso fica no meta.json do mundo (server.minigame.islands).

import { IslandGame } from './islands.js';

export const PHASES = [
  { name: 'Planície', until: 40, blocks: { grass: 6, dirt: 5, oak_log: 4, oak_leaves: 2, sand: 2, clay: 1, pumpkin: 1, melon: 1 } },
  { name: 'Floresta', until: 100, blocks: { oak_log: 4, birch_log: 3, birch_leaves: 2, podzol: 2, moss_block: 2, coarse_dirt: 2, mossy_cobblestone: 1, hay_bale: 1 } },
  { name: 'Subsolo', until: 200, blocks: { stone: 8, cobblestone: 4, gravel: 3, coal_ore: 4, iron_ore: 3, copper_ore: 3, tuff: 2, calcite: 1 } },
  { name: 'Deserto', until: 280, blocks: { sand: 6, sandstone: 5, red_sand: 3, terracotta: 3, cactus: 1, sugar_cane: 1, gold_ore: 2 } },
  { name: 'Cavernas profundas', until: 400, blocks: { deepslate: 8, deepslate_iron_ore: 3, deepslate_gold_ore: 2, redstone_ore: 3, lapis_ore: 2, deepslate_diamond_ore: 1, amethyst_block: 1 } },
  { name: 'Oceano', until: 500, blocks: { prismarine: 4, dark_prismarine: 2, sea_lantern: 1, sponge: 1, packed_ice: 2, blue_ice: 1, clay: 2 } },
  { name: 'Inferno', until: 650, blocks: { netherrack: 8, soul_sand: 3, blackstone: 3, basalt: 3, glowstone: 2, obsidian: 1 } },
  { name: 'O Fim', until: Infinity, blocks: { end_stone: 8, end_stone_bricks: 3, obsidian: 3, diamond_ore: 1, emerald_ore: 1, amethyst_block: 1 } },
];

const DEFAULTS = {
  origin: [200, 64, 0],
  spacing: 100,
  perRow: 16,
  regenDelayMs: 150,
};

export function pick(weights) {
  const entries = Object.entries(weights);
  let r = Math.random() * entries.reduce((a, [, w]) => a + w, 0);
  for (const [name, w] of entries) {
    r -= w;
    if (r <= 0) return name;
  }
  return entries[0][0];
}

export class OneBlock extends IslandGame {
  constructor(server, world) {
    super(server, world, DEFAULTS);
  }

  phaseOf(broken) {
    return PHASES.findIndex((p) => broken < p.until);
  }

  newIsland() {
    return { broken: 0 };
  }

  async onJoin(s) {
    const fresh = !this.cfg.islands[s.name.toLowerCase()];
    const isl = this.island(s);
    const [x, y, z] = this.center(isl);
    const cur = await this.world.getMod(x, y, z);
    if (!cur || cur === 'air') await this.setBlocks([[x, y, z, 'grass']]);
    if (fresh) {
      s.teleport(this.top(isl));
      s.title('OneBlock', 'Quebre o bloco: ele sempre volta, cada vez diferente', 4);
      s.system('Sua ilha é este bloco. Use /ilha para voltar a ela. Caiu? Você volta para cá.');
    }
    this.drawHud(s);
  }

  afterEdit(s, x, y, z, name) {
    if (name !== 'air') return;
    const isl = this.island(s, false);
    if (!isl) return;
    const [bx, by, bz] = this.center(isl);
    if (x !== bx || y !== by || z !== bz) return;
    const before = this.phaseOf(isl.broken);
    isl.broken++;
    const phase = this.phaseOf(isl.broken);
    const next = pick(PHASES[phase].blocks);
    setTimeout(async () => {
      if (this.stopped) return;
      const cur = await this.world.getMod(bx, by, bz);
      if (cur === 'air' || cur === null) await this.setBlocks([[bx, by, bz, next]]);
    }, this.cfg.regenDelayMs);
    if (phase !== before) {
      s.title(`Fase: ${PHASES[phase].name}`, `${isl.broken} blocos quebrados`, 4);
      this.say(`${s.name} chegou à fase ${PHASES[phase].name}!`);
      this.server.economy.add(s, 30, `fase ${PHASES[phase].name}`);
    }
  }

  drawHud(s) {
    const isl = this.island(s, false);
    if (!isl) return;
    const i = this.phaseOf(isl.broken);
    const p = PHASES[i];
    const lines = ['&7Fase', `&e${p.name} &7(${i + 1}/${PHASES.length})`, '', `&7Blocos: &f${isl.broken}`];
    if (Number.isFinite(p.until)) lines.push(`&7Próxima fase: &a${p.until - isl.broken}`);
    lines.push('', '&7/ilha volta para a ilha');
    s.hud('&bOneBlock', lines);
  }

  status() {
    return {
      islands: Object.values(this.cfg.islands)
        .map((v) => ({ name: v.name, broken: v.broken, phase: PHASES[this.phaseOf(v.broken)].name }))
        .sort((a, b) => b.broken - a.broken),
    };
  }
}
