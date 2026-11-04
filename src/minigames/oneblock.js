// OneBlock: cada jogador ganha uma ilha que é um único bloco no vazio. Quebrou, nasce outro no
// lugar, sorteado da fase atual. As fases avançam com o número de blocos quebrados.
// O progresso fica no meta.json do mundo (server.minigame.islands).

import { Minigame } from './base.js';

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
  islands: {}, // nome minúsculo -> { i, broken }
  regenDelayMs: 150,
};

function pick(weights) {
  const entries = Object.entries(weights);
  let r = Math.random() * entries.reduce((a, [, w]) => a + w, 0);
  for (const [name, w] of entries) {
    r -= w;
    if (r <= 0) return name;
  }
  return entries[0][0];
}

export class OneBlock extends Minigame {
  constructor(server, world) {
    super(server, world, DEFAULTS);
    this.hudT = 0;
  }

  phaseOf(broken) {
    return PHASES.findIndex((p) => broken < p.until);
  }

  _island(s, create = true) {
    const key = s.name.toLowerCase();
    let isl = this.cfg.islands[key];
    if (!isl && create) {
      const used = new Set(Object.values(this.cfg.islands).map((v) => v.i));
      let i = 0;
      while (used.has(i)) i++;
      isl = this.cfg.islands[key] = { i, broken: 0, name: s.name };
    }
    return isl;
  }

  blockPos(isl) {
    const [ox, oy, oz] = this.cfg.origin;
    return [ox + (isl.i % this.cfg.perRow) * this.cfg.spacing, oy, oz + Math.floor(isl.i / this.cfg.perRow) * this.cfg.spacing];
  }

  _top(isl) {
    const [x, y, z] = this.blockPos(isl);
    return [x + 0.5, y + 1, z + 0.5];
  }

  /** Dono da ilha mais perto de (x, z) se estiver dentro da área dela. */
  _ownerAt(x, z) {
    const half = this.cfg.spacing / 2;
    for (const [key, isl] of Object.entries(this.cfg.islands)) {
      const [bx, , bz] = this.blockPos(isl);
      if (Math.abs(x - bx) < half && Math.abs(z - bz) < half) return key;
    }
    return null;
  }

  async onJoin(s) {
    const fresh = !this.cfg.islands[s.name.toLowerCase()];
    const isl = this._island(s);
    const [x, y, z] = this.blockPos(isl);
    const cur = await this.world.getMod(x, y, z);
    if (!cur || cur === 'air') await this.setBlocks([[x, y, z, 'grass']]);
    if (fresh) {
      s.teleport(this._top(isl));
      s.title('OneBlock', 'Quebre o bloco: ele sempre volta, cada vez diferente', 4);
      s.system('Sua ilha é este bloco. Use /ilha para voltar a ela. Caiu? Você volta para cá.');
    }
    this._hud(s);
  }

  onLeave(s) {
    s.hud(null);
  }

  canEdit(s, x, y, z) {
    const owner = this._ownerAt(x, z);
    if (owner && owner !== s.name.toLowerCase()) return s.isOp ? undefined : `Esta ilha é de ${this.cfg.islands[owner].name ?? owner}.`;
    // plataforma de entrada (o preset monta em volta de 0, 0)
    if (Math.abs(x) <= 8 && Math.abs(z) <= 8) return s.isOp ? undefined : 'A plataforma de entrada é protegida.';
    return undefined; // alcance normal
  }

  afterEdit(s, x, y, z, name) {
    if (name !== 'air') return;
    const isl = this._island(s, false);
    if (!isl) return;
    const [bx, by, bz] = this.blockPos(isl);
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
    }
  }

  respawnPoint(s) {
    const isl = this._island(s, false);
    return isl ? this._top(isl) : null;
  }

  onCommand(s, name) {
    if (name !== 'ilha' && name !== 'is' && name !== 'island') return false;
    s.teleport(this._top(this._island(s)));
    return true;
  }

  tick(dt) {
    this.hudT -= dt;
    if (this.hudT > 0) return;
    this.hudT = 1;
    for (const s of this.players) this._hud(s);
  }

  _hud(s) {
    const isl = this._island(s, false);
    if (!isl) return;
    const i = this.phaseOf(isl.broken);
    const p = PHASES[i];
    const lines = [`Fase: ${p.name} (${i + 1}/${PHASES.length})`, `Blocos: ${isl.broken}`];
    if (Number.isFinite(p.until)) lines.push(`Próxima fase: ${p.until - isl.broken}`);
    s.hud('OneBlock', lines);
  }

  status() {
    return {
      islands: Object.values(this.cfg.islands)
        .map((v) => ({ name: v.name, broken: v.broken, phase: PHASES[this.phaseOf(v.broken)].name }))
        .sort((a, b) => b.broken - a.broken),
    };
  }
}
