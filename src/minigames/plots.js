// Mundo de sobrevivência com plots: terreno plano gerado pelo jogo, dividido numa grade de terrenos
// separados por ruas. Cada jogador pega os seus (/plot pegar ou /plot auto) e só ele (e quem ele
// adicionar) constrói lá. Ruas e terrenos livres são protegidos.
//
// Grade: célula = plotSize + road. Na célula (px, pz), o terreno ocupa os primeiros plotSize
// blocos em x e z; o resto é rua. O chão do superplano é a grama em y = surfaceY (54 no jogo).

import { Minigame } from './base.js';

const DEFAULTS = {
  plotSize: 32,
  road: 6,
  surfaceY: 54, // topo do superplano do jogo (SEA + 4)
  maxPlots: 2, // por jogador (ops sem limite)
  prebuild: 3, // ruas já desenhadas em volta do spawn (em terrenos)
  starterTree: true, // uma árvore em cada terreno novo (no superplano não há madeira)
  roadBlock: 'polished_andesite',
  borderBlock: 'smooth_stone_slab',
  claimedBorderBlock: 'bricks_slab',
  claims: {}, // "px,pz" -> { owner, name, members: [], at }
  built: [], // células com as ruas já desenhadas
};

const mod = (a, n) => ((a % n) + n) % n;
const key = (px, pz) => `${px},${pz}`;

export class Plots extends Minigame {
  static hidden = ['claims', 'built', 'plotSize', 'road', 'surfaceY'];

  constructor(server, world) {
    super(server, world, DEFAULTS);
    this.cfg.built = Array.isArray(this.cfg.built) ? this.cfg.built : [];
    this.builtSet = new Set(this.cfg.built);
    this.hudT = 0;
    this.where = new Map(); // jogador -> chave do terreno onde estava (avisa ao entrar num)
    this.ready = this._prebuild().catch((e) => server.log.error(`Plots ${world.id}: ${e.stack ?? e}`));
  }

  get cell() {
    return this.cfg.plotSize + this.cfg.road;
  }

  /** Terreno (px, pz) que contém a coluna x, z, ou null se for rua. */
  plotAt(x, z) {
    const c = this.cell;
    const fx = Math.floor(x);
    const fz = Math.floor(z);
    if (mod(fx, c) >= this.cfg.plotSize || mod(fz, c) >= this.cfg.plotSize) return null;
    return [Math.floor(fx / c), Math.floor(fz / c)];
  }

  bounds(px, pz) {
    const x0 = px * this.cell;
    const z0 = pz * this.cell;
    return { x0, z0, x1: x0 + this.cfg.plotSize - 1, z1: z0 + this.cfg.plotSize - 1 };
  }

  claim(px, pz) {
    return this.cfg.claims[key(px, pz)] ?? null;
  }

  claimsOf(name) {
    const k = name.toLowerCase();
    return Object.entries(this.cfg.claims).filter(([, c]) => c.owner === k).map(([pk]) => pk.split(',').map(Number));
  }

  canBuildIn(s, c) {
    const k = s.name.toLowerCase();
    return c && (c.owner === k || (c.members ?? []).includes(k));
  }

  // ---------------------------------------------------------------- ruas e bordas

  /** Terreno vizinho de uma coluna de rua que fica na borda dele (ou null). */
  _borderOf(x, z) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const p = this.plotAt(x + dx, z + dz);
        if (p) return p;
      }
    }
    return null;
  }

  _borderBlock(p) {
    return this.claim(p[0], p[1]) ? this.cfg.claimedBorderBlock : this.cfg.borderBlock;
  }

  /** Ruas da célula (px, pz): as faixas a leste e ao sul do terreno, com a borda. */
  async _drawCell(px, pz) {
    const k = key(px, pz);
    if (this.builtSet.has(k)) return;
    this.builtSet.add(k);
    this.cfg.built.push(k);
    const S = this.cfg.surfaceY;
    const out = [];
    const c = this.cell;
    for (let x = px * c; x < (px + 1) * c; x++) {
      for (let z = pz * c; z < (pz + 1) * c; z++) {
        if (this.plotAt(x, z)) continue;
        out.push([x, S, z, this.cfg.roadBlock]);
        const b = this._borderOf(x, z);
        if (b) out.push([x, S + 1, z, this._borderBlock(b)]);
      }
    }
    await this.setBlocks(out);
  }

  /** Garante as ruas em volta do terreno (as dele e as dos vizinhos a oeste e ao norte). */
  async _roadsAround(px, pz) {
    for (const [dx, dz] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) await this._drawCell(px + dx, pz + dz);
  }

  async _paintBorder(px, pz) {
    const { x0, z0, x1, z1 } = this.bounds(px, pz);
    const S = this.cfg.surfaceY;
    const b = this._borderBlock([px, pz]);
    const out = [];
    for (let x = x0 - 1; x <= x1 + 1; x++) out.push([x, S + 1, z0 - 1, b], [x, S + 1, z1 + 1, b]);
    for (let z = z0; z <= z1; z++) out.push([x0 - 1, S + 1, z, b], [x1 + 1, S + 1, z, b]);
    await this.setBlocks(out);
  }

  async _prebuild() {
    const r = this.cfg.prebuild | 0;
    for (let px = -r - 1; px <= r; px++) for (let pz = -r - 1; pz <= r; pz++) await this._drawCell(px, pz);
    await this.world.save();
  }

  _tree(px, pz) {
    const { x0, z0 } = this.bounds(px, pz);
    const [x, y, z] = [x0 + 4, this.cfg.surfaceY + 1, z0 + 4];
    const out = [];
    for (let dy = 0; dy < 5; dy++) out.push([x, y + dy, z, 'oak_log']);
    for (let dy = 2; dy <= 5; dy++) {
      const r = dy <= 3 ? 2 : 1;
      for (let lx = -r; lx <= r; lx++) {
        for (let lz = -r; lz <= r; lz++) {
          if (Math.abs(lx) === r && Math.abs(lz) === r && (r === 2 || dy === 5)) continue;
          if (lx === 0 && lz === 0 && dy < 5) continue;
          out.push([x + lx, y + dy, z + lz, 'oak_leaves']);
        }
      }
    }
    return out;
  }

  /** Apaga o que foi construído no terreno: ar acima do chão, o superplano original embaixo. */
  async _clear(px, pz) {
    const { x0, z0, x1, z1 } = this.bounds(px, pz);
    const S = this.cfg.surfaceY;
    const mods = await this.world.modsInBox(x0, 0, z0, x1, 449, z1);
    const out = [];
    for (const [x, y, z, name] of mods) {
      const want = y > S ? 'air' : y === S ? 'grass' : y >= S - 2 ? 'dirt' : y === 0 ? 'bedrock' : 'stone';
      if (name !== want) out.push([x, y, z, want]);
    }
    await this.setBlocks(out);
  }

  // ---------------------------------------------------------------- ações

  async doClaim(s, px, pz) {
    if (this.claim(px, pz)) throw new Error('Este terreno já tem dono.');
    const mine = this.claimsOf(s.name).length;
    if (!s.isOp && mine >= this.cfg.maxPlots) throw new Error(`Você já tem ${mine} terreno(s), o máximo é ${this.cfg.maxPlots}.`);
    this.cfg.claims[key(px, pz)] = { owner: s.name.toLowerCase(), name: s.name, members: [], at: new Date().toISOString() };
    await this._roadsAround(px, pz);
    await this._paintBorder(px, pz);
    if (this.cfg.starterTree) {
      const { x0, z0 } = this.bounds(px, pz);
      const empty = (await this.world.modsInBox(x0, this.cfg.surfaceY + 1, z0, x0 + 8, this.cfg.surfaceY + 8, z0 + 8)).length === 0;
      if (empty) await this.setBlocks(this._tree(px, pz));
    }
    await this.world.save();
    s.title('Terreno seu!', `Terreno ${px}, ${pz}`, 3);
    s.system('Só você constrói aqui. /plot add <jogador> libera para um amigo; /plot casa volta para cá.');
  }

  home(s, n = 1) {
    const list = this.claimsOf(s.name);
    const p = list[Math.max(0, Math.min(list.length - 1, n - 1))];
    if (!p) return false;
    this.tpTo(s, p);
    return true;
  }

  /** Leva para a rua na frente do terreno (no meio do lado norte). */
  tpTo(s, [px, pz]) {
    const { x0, z0 } = this.bounds(px, pz);
    s.teleport([x0 + this.cfg.plotSize / 2, this.cfg.surfaceY + 1, z0 - 2.5]);
  }

  /** Terreno livre mais perto do spawn (em anéis). */
  freePlot() {
    for (let r = 0; r < 200; r++) {
      for (let px = -r; px <= r; px++) {
        for (let pz = -r; pz <= r; pz++) {
          if (Math.max(Math.abs(px), Math.abs(pz)) !== r) continue;
          if (!this.claim(px, pz)) return [px, pz];
        }
      }
    }
    return null;
  }

  onCommand(s, name, args = []) {
    if (name !== 'plot' && name !== 'p' && name !== 'terreno') return false;
    this._command(s, String(args[0] ?? '').toLowerCase(), args.slice(1)).catch((e) => s.system(e.message));
    return true;
  }

  async _command(s, sub, args) {
    const here = s.pos ? this.plotAt(s.pos[0], s.pos[2]) : null;
    const c = here ? this.claim(...here) : null;
    const mineHere = c && (c.owner === s.name.toLowerCase() || s.isOp);
    switch (sub) {
      case 'pegar':
      case 'claim':
        if (!here) throw new Error('Fique dentro de um terreno (fora da rua) para pegá-lo.');
        return this.doClaim(s, ...here);
      case 'auto': {
        const p = this.freePlot();
        if (!p) throw new Error('Não há terreno livre.');
        await this.doClaim(s, ...p);
        return this.tpTo(s, p);
      }
      case 'casa':
      case 'home':
      case 'h':
        if (!this.home(s, Number(args[0]) || 1)) throw new Error('Você ainda não tem terreno. Use /plot auto.');
        return;
      case 'info':
        if (!here) return s.system('Você está na rua.');
        return s.system(c ? `Terreno ${here.join(', ')}: dono ${c.name}${c.members?.length ? `, liberado para ${c.members.join(', ')}` : ''}.` : `Terreno ${here.join(', ')}: livre (/plot pegar).`);
      case 'add':
      case 'remove': {
        if (!mineHere) throw new Error('Fique num terreno seu.');
        const who = String(args[0] ?? '').toLowerCase();
        if (!/^[a-z0-9_]{3,16}$/.test(who)) throw new Error(`Uso: /plot ${sub} <jogador>`);
        c.members = (c.members ?? []).filter((m) => m !== who);
        if (sub === 'add') c.members.push(who);
        await this.world.save();
        return s.system(sub === 'add' ? `${who} pode construir neste terreno.` : `${who} não constrói mais aqui.`);
      }
      case 'limpar':
      case 'clear':
        if (!mineHere) throw new Error('Fique num terreno seu.');
        if (String(args[0] ?? '').toLowerCase() !== 'confirmar') return s.system('Isso apaga tudo o que foi construído aqui. Para confirmar: /plot limpar confirmar');
        await this._clear(...here);
        await this.world.save();
        return s.system('Terreno limpo.');
      case 'largar':
      case 'unclaim':
      case 'abandonar':
        if (!mineHere) throw new Error('Fique num terreno seu.');
        if (String(args[0] ?? '').toLowerCase() !== 'confirmar') return s.system('Você perde o terreno e tudo o que tem nele. Para confirmar: /plot largar confirmar');
        await this._clear(...here);
        delete this.cfg.claims[key(...here)];
        await this._paintBorder(...here);
        await this.world.save();
        return s.system('Terreno devolvido.');
      default:
        return s.system('/plot auto · /plot pegar · /plot casa [n] · /plot info · /plot add|remove <jogador> · /plot limpar · /plot largar');
    }
  }

  // ---------------------------------------------------------------- regras

  canEdit(s, x, y, z) {
    if (s.isOp) return undefined;
    const p = this.plotAt(x, z);
    if (!p) return 'A rua é protegida.';
    const c = this.claim(...p);
    if (!c) return 'Terreno livre: use /plot pegar para construir nele.';
    if (!this.canBuildIn(s, c)) return `Este terreno é de ${c.name}.`;
    return undefined; // alcance normal
  }

  onJoin(s) {
    if (!this.claimsOf(s.name).length) {
      s.title('Plots', 'Use /plot auto para ganhar um terreno', 5);
      s.system('Bem-vindo! /plot auto pega um terreno livre para você. /plot para ver os comandos.');
    }
    this.where.delete(s.name.toLowerCase());
    this.drawHud(s);
  }

  onLeave(s) {
    this.where.delete(s.name.toLowerCase());
    s.hud(null);
  }

  onMove(s) {
    const p = this.plotAt(s.pos[0], s.pos[2]);
    const k = p ? key(...p) : '';
    const name = s.name.toLowerCase();
    if (this.where.get(name) === k) return;
    this.where.set(name, k);
    if (p) {
      const c = this.claim(...p);
      s.title('', c ? `Terreno de ${c.name}` : 'Terreno livre · /plot pegar', 1.5);
    }
    this.drawHud(s);
  }

  tick(dt) {
    this.hudT -= dt;
    if (this.hudT > 0) return;
    this.hudT = 1;
    for (const s of this.players) this.drawHud(s);
  }

  drawHud(s) {
    const p = s.pos ? this.plotAt(s.pos[0], s.pos[2]) : null;
    const c = p ? this.claim(...p) : null;
    const mine = this.claimsOf(s.name).length;
    const lines = ['&7Você está em'];
    if (!p) lines.push('&fRua');
    else lines.push(`&fTerreno ${p[0]}, ${p[1]}`, c ? `&7Dono: &d${c.name}` : '&aLivre &7(/plot pegar)');
    lines.push('', `&7Seus terrenos: &e${mine}&7/${s.isOp ? '∞' : this.cfg.maxPlots}`, '', '&7/plot para ajuda');
    s.hud('&bPlots', lines);
  }

  status() {
    return {
      claims: Object.entries(this.cfg.claims).map(([k, c]) => ({ plot: k, name: c.name, members: c.members ?? [] })),
    };
  }
}
