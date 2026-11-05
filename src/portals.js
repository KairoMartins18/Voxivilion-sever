// Portais: animação e ligação automática.
//
// Animação: o jogo não anima nada sozinho, então o servidor manda, várias vezes por segundo, só para
// quem está no mundo, blocos "de enfeite" (mensagem "blocks", sem gravar no mundo): duas luzes que
// correm em volta da moldura, uma cortina de vidro colorido no alto da abertura (acima da cabeça,
// não atrapalha a passagem) e o piso pulsando. A cor é a do jogo de destino. Portal sem destino
// fica apagado. Quem recarrega o chunk vê a moldura original até a próxima volta da animação.
//
// Ligação: o lobby grande sempre tem as 5 molduras; portais sem destino (ou com destino apagado)
// recebem os mundos que ainda não têm portal, minigames primeiro.

import { FLOOR, RADIUS, portalFrame } from './lobby_build.js';
import { MINIGAMES, gameLabel } from './minigames/index.js';

const FRAME_SECONDS = 0.15;
const PALETTE = [
  ['red', [255, 85, 85]], ['orange', [255, 170, 51]], ['yellow', [255, 221, 68]], ['lime', [136, 221, 51]],
  ['light_blue', [102, 204, 255]], ['cyan', [34, 187, 204]], ['blue', [68, 102, 255]], ['purple', [153, 85, 255]],
  ['magenta', [221, 68, 221]], ['pink', [255, 136, 187]], ['white', [240, 240, 240]],
];
const NEXT = { red: 'orange', orange: 'yellow', yellow: 'lime', lime: 'cyan', light_blue: 'cyan', cyan: 'light_blue', blue: 'purple', purple: 'magenta', magenta: 'pink', pink: 'magenta', white: 'light_blue' };
export const PORTAL_FX_BLOCKS = PALETTE.flatMap(([c]) => [`${c}_stained_glass`, `${c}_concrete`]).concat(['sea_lantern', 'glass']);
const LOBBY_XS = [-24, -12, 0, 12, 24];
const LOBBY_Z = -RADIUS - 8;
const key = (b) => `${b[0]},${b[1]},${b[2]}`;

/** Cor da paleta mais próxima de um "#rrggbb". */
export function nearestColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''));
  if (!m) return 'light_blue';
  const n = parseInt(m[1], 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  let best = PALETTE[0][0];
  let bd = Infinity;
  for (const [name, c] of PALETTE) {
    const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
    if (d < bd) [bd, best] = [d, name];
  }
  return best;
}

export class PortalFx {
  constructor(server) {
    this.server = server;
    this.t = 0;
    this.frame = 0;
    this.geo = new Map(); // mundo -> { sig, list: [geometria por portal] | null (calculando) }
    this.sent = new Map(); // mundo -> Map(bloco -> nome enviado)
  }

  // ---------------------------------------------------------------- ligação
  /** Garante as 5 molduras do lobby grande e liga os portais livres. Chame ao subir e ao criar/apagar mundos. */
  async relink() {
    const { server } = this;
    for (const w of server.worlds.list()) {
      if (w.settings.minigame?.type !== 'lobby') continue;
      const pts = (w.settings.portals ??= []);
      let changed = false;
      for (const x of LOBBY_XS) {
        if (pts.some((p) => p?.min?.[0] === x - 1 && p?.min?.[2] === LOBBY_Z - 1)) continue;
        pts.push(await portalFrame(w, x, LOBBY_Z, '', ''));
        changed = true;
      }
      if (changed) {
        pts.sort((a, b) => a.min[0] - b.min[0]);
        server.log.info(`Lobby "${w.id}": molduras de portal completadas (${pts.length})`);
      }
      if (this._fill(w) || changed) {
        await w.save();
        server.sendPortals?.(w);
      }
    }
    this.geo.clear();
  }

  /** Liga portais sem destino aos mundos que ainda não têm portal neste mundo. */
  _fill(w) {
    const { server } = this;
    const pts = w.settings.portals ?? [];
    let changed = false;
    for (const p of pts) {
      if (p.target && !server.worlds.get(p.target)) {
        p.target = '';
        p.label = '';
        changed = true;
      }
    }
    const linked = new Set(pts.map((p) => p.target).filter(Boolean));
    const free = server.worlds.list().filter((o) => o !== w && !linked.has(o.id) && o.settings.minigame?.type !== 'lobby');
    free.sort((a, b) => Number(!!b.settings.minigame) - Number(!!a.settings.minigame));
    for (const p of pts) {
      if (p.target || !free.length) continue;
      const o = free.shift();
      p.target = o.id;
      p.label = gameLabel(o.settings.minigame?.type) ?? o.meta.name;
      changed = true;
      server.log.info(`Portal de "${w.id}" ligado a "${o.id}"`);
    }
    return changed;
  }

  // ---------------------------------------------------------------- animação
  tick(dt) {
    this.t += dt;
    if (this.t < FRAME_SECONDS) return;
    this.t = 0;
    this.frame++;
    for (const w of this.server.worlds.list()) {
      if (!w.settings.portals?.length) continue;
      const players = this.server.playersIn(w).filter((s) => !s.awaitingReady);
      if (!players.length) continue;
      const g = this._geometry(w);
      if (!g) continue;
      const out = this._render(w, g);
      if (!out.length) continue;
      const msg = JSON.stringify({ t: 'blocks', l: out, by: 0 });
      for (const s of players) s.sendRaw(msg);
    }
  }

  /** Geometria das molduras (lida do mundo uma vez; refeita se os portais mudarem). */
  _geometry(w) {
    const sig = JSON.stringify(w.settings.portals.map((p) => [p.min, p.max, p.axis, p.target]));
    const cur = this.geo.get(w.id);
    if (cur?.sig === sig) return cur.list;
    this.geo.set(w.id, { sig, list: null });
    this._measure(w)
      .then((list) => this.geo.get(w.id)?.sig === sig && this.geo.set(w.id, { sig, list }))
      .catch((e) => this.server.log.warn(`Portais de "${w.id}": ${e.message}`));
    return null;
  }

  async _measure(w) {
    const solid = async (b) => {
      const n = await w.getMod(b[0], b[1], b[2]);
      return n && n !== 'air' ? n : null;
    };
    const list = [];
    for (const pt of w.settings.portals) {
      if (!Array.isArray(pt?.min) || !Array.isArray(pt?.max)) continue;
      const cx = Math.round((pt.min[0] + pt.max[0]) / 2);
      const cz = Math.round((pt.min[2] + pt.max[2]) / 2);
      const y0 = pt.min[1];
      let axis = pt.axis;
      const atFor = (ax) => (i, y) => (ax === 'x' ? [cx + i, y, cz] : [cx, y, cz + i]);
      if (axis !== 'x' && axis !== 'z') axis = (await solid(atFor('x')(-2, y0))) ? 'x' : (await solid(atFor('z')(-2, y0))) ? 'z' : null;
      if (!axis) continue;
      const at = atFor(axis);
      if (!(await solid(at(-2, y0)))) continue; // sem moldura: nada para animar
      let top = y0;
      while (top < y0 + 12 && (await solid(at(-2, top + 1)))) top++;
      const ring = [];
      for (let y = y0; y <= top; y++) ring.push(at(-2, y));
      for (let i = -1; i <= 1; i++) ring.push(at(i, top));
      for (let y = top; y >= y0; y--) ring.push(at(2, y));
      const cells = [];
      for (const b of ring) cells.push([...b, (await solid(b)) ?? 'air']);
      const curtain = [];
      for (let y = y0 + 4; y < top; y++) for (let i = -1; i <= 1; i++) if (!(await solid(at(i, y)))) curtain.push([...at(i, y), i, y]);
      const base = [];
      for (let i = -1; i <= 1; i++) {
        const b = at(i, y0 - 1);
        base.push([...b, (await solid(b)) ?? 'air']);
      }
      const t = this.server.worlds.get(pt.target);
      const color = t ? nearestColor(MINIGAMES[t.settings.minigame?.type]?.info?.color ?? '#66ccff') : null;
      list.push({ ring: cells, curtain, base, color });
    }
    return list;
  }

  _render(w, list) {
    const n = this.frame;
    const want = new Map();
    for (const p of list) {
      const c = p.color;
      const L = p.ring.length;
      // duas luzes correndo em volta, com rastro
      const lit = new Map();
      if (c) {
        for (const h of [n % L, (n + Math.floor(L / 2)) % L]) {
          lit.set(h, 'sea_lantern');
          for (const back of [1, 2]) if (!lit.has((h - back + L) % L)) lit.set((h - back + L) % L, `${c}_stained_glass`);
        }
      }
      p.ring.forEach((b, i) => want.set(key(b), [b[0], b[1], b[2], lit.get(i) ?? b[3]]));
      // cortina tremulando no alto da abertura
      const shades = c ? [`${c}_stained_glass`, `${NEXT[c] ?? c}_stained_glass`, 'glass'] : null;
      for (const b of p.curtain) want.set(key(b), [b[0], b[1], b[2], shades ? shades[(n + b[3] + b[4] + 30) % 3] : 'air']);
      // piso pulsando
      const on = c && Math.floor(n / 4) % 2 === 0;
      for (const b of p.base) want.set(key(b), [b[0], b[1], b[2], on ? `${c}_concrete` : b[3]]);
    }
    let sent = this.sent.get(w.id);
    if (!sent) this.sent.set(w.id, (sent = new Map()));
    const out = [];
    for (const [k, b] of want) {
      if (sent.get(k) === b[3]) continue;
      sent.set(k, b[3]);
      out.push(b);
    }
    return out;
  }

  /** Alguém entrou no mundo: manda o estado inteiro de novo na próxima volta. */
  resync(w) {
    this.sent.delete(w.id);
  }
}
