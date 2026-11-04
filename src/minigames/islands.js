// Base dos jogos de "uma ilha por jogador" no vazio (OneBlock, Skyblock): cada um ganha uma ilha
// numa grade (origin + i * spacing), protegida dos outros; /ilha volta para ela, cair no vazio
// também. As ilhas ficam no meta.json do mundo (server.minigame.islands).

import { Minigame } from './base.js';

export class IslandGame extends Minigame {
  static hidden = ['islands', 'origin'];

  constructor(server, world, defaults) {
    super(server, world, { origin: [200, 64, 0], spacing: 100, perRow: 16, islands: {}, ...defaults });
    this.hudT = 0;
  }

  /** A ilha do jogador; create cria uma nova (no primeiro lugar livre da grade). */
  island(s, create = true) {
    const key = s.name.toLowerCase();
    let isl = this.cfg.islands[key];
    if (!isl && create) {
      const used = new Set(Object.values(this.cfg.islands).map((v) => v.i));
      let i = 0;
      while (used.has(i)) i++;
      isl = this.cfg.islands[key] = { i, name: s.name, ...this.newIsland() };
    }
    return isl;
  }

  /** Campos extras de uma ilha nova (cada jogo põe os seus). */
  newIsland() {
    return {};
  }

  /** Centro da ilha (o bloco do OneBlock, o chão do Skyblock). */
  center(isl) {
    const [ox, oy, oz] = this.cfg.origin;
    return [ox + (isl.i % this.cfg.perRow) * this.cfg.spacing, oy, oz + Math.floor(isl.i / this.cfg.perRow) * this.cfg.spacing];
  }

  /** Onde o jogador aparece na ilha. */
  top(isl) {
    const [x, y, z] = this.center(isl);
    return [x + 0.5, y + 1, z + 0.5];
  }

  /** Dono da ilha cuja área contém (x, z). */
  ownerAt(x, z) {
    const half = this.cfg.spacing / 2;
    for (const [key, isl] of Object.entries(this.cfg.islands)) {
      const [bx, , bz] = this.center(isl);
      if (Math.abs(x - bx) < half && Math.abs(z - bz) < half) return key;
    }
    return null;
  }

  canEdit(s, x, y, z) {
    const owner = this.ownerAt(x, z);
    if (owner && owner !== s.name.toLowerCase()) return s.isOp ? undefined : `Esta ilha é de ${this.cfg.islands[owner].name ?? owner}.`;
    // plataforma de entrada (o preset monta em volta de 0, 0)
    if (Math.abs(x) <= 8 && Math.abs(z) <= 8) return s.isOp ? undefined : 'A plataforma de entrada é protegida.';
    return undefined; // alcance normal
  }

  onLeave(s) {
    s.hud(null);
  }

  respawnPoint(s) {
    const isl = this.island(s, false);
    return isl ? this.top(isl) : null;
  }

  /** /ilha (e "reiniciar", se o jogo souber refazer a ilha). */
  onCommand(s, name, args = []) {
    if (name !== 'ilha' && name !== 'is' && name !== 'island') return false;
    const sub = String(args[0] ?? '').toLowerCase();
    if (['reiniciar', 'reset', 'resetar'].includes(sub) && this.resetIsland) {
      if (String(args[1] ?? '').toLowerCase() !== 'confirmar') {
        s.system('Isso apaga tudo na sua ilha e começa do zero. Para confirmar: /ilha reiniciar confirmar');
        return true;
      }
      this.resetIsland(s).catch((e) => this.server.log.error(`Ilha de ${s.name}: ${e.stack ?? e}`));
      return true;
    }
    s.teleport(this.top(this.island(s)));
    return true;
  }

  /** Apaga tudo o que foi colocado na área da ilha (o mundo é vazio: o resto é ar). */
  async clearArea(isl) {
    const [x, , z] = this.center(isl);
    const half = Math.floor(this.cfg.spacing / 2) - 1;
    const mods = await this.world.modsInBox(x - half, 0, z - half, x + half, 449, z + half);
    await this.setBlocks(mods.filter((m) => m[3] !== 'air').map(([mx, my, mz]) => [mx, my, mz, 'air']));
  }

  tick(dt) {
    this.hudT -= dt;
    if (this.hudT > 0) return;
    this.hudT = 1;
    for (const s of this.players) this.drawHud(s);
  }

  drawHud() {}
}
