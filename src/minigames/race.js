// Minigames de corrida: chega primeiro quem vence. Cair devolve ao último ponto seguro.

import { ArenaGame, COLORS, key, rect, rnd, shuffle, underFeet } from './arena.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------------------
// Corrida de parkour: um percurso novo a cada partida, com checkpoints.
// ---------------------------------------------------------------------------
export class ParkourRace extends ArenaGame {
  static info = { label: 'Corrida de parkour', icon: '⤴', color: '#66ddff', desc: 'Percurso de pulos gerado a cada partida, com checkpoints. Chega primeiro quem vence.', goal: 'Pule até o diamante! Caiu? Volta ao último checkpoint.', mode: 0, kind: 'race', solo: true };
  static defaults = { jumps: 30, checkpointEvery: 10, difficulty: 2, roundSeconds: 300, minPlayers: 1 };
  static options = {
    jumps: { label: 'Pulos no percurso', type: 'number', min: 5, max: 120 },
    checkpointEvery: { label: 'Checkpoint a cada (pulos)', type: 'number', min: 3, max: 50 },
    difficulty: { label: 'Dificuldade', type: 'select', choices: [[1, 'Fácil'], [2, 'Normal'], [3, 'Difícil']], help: 'Distância e altura dos pulos.' },
  };
  static blocks = ['quartz_block', 'gold_block', 'diamond_block', 'glowstone', ...COLORS.map((c) => c[0])];

  arenaBlocks() {
    const [x0, y0, z0] = this.A;
    const c = this.cfg;
    const diff = clamp(Number(c.difficulty) || 2, 1, 3);
    const out = rect([], x0 - 2, x0 + 2, z0 - 2, z0 + 2, y0, 'quartz_block');
    this.cps = [[x0 + 0.5, y0 + 1, z0 + 0.5]];
    this.cpAt = new Map();
    this.goal = new Set();
    let x = x0;
    let y = y0;
    let z = z0 + 2;
    let minY = y0;
    for (let i = 1; i <= c.jumps; i++) {
      let gap = 1 + rnd(diff === 1 ? 2 : 3);
      let dy = rnd(3) - 1;
      if (y + dy < y0 - 3) dy = 1;
      if (y + dy > y0 + 25) dy = -1;
      if (gap >= 3 && dy > 0) dy = 0;
      if (diff === 3 && gap < 3 && rnd(3) === 0) gap++;
      x = clamp(x + rnd(3) - 1, x0 - 6, x0 + 6);
      y += dy;
      z += gap + 1;
      minY = Math.min(minY, y);
      if (i % c.checkpointEvery === 0 && i < c.jumps) {
        const idx = this.cps.length;
        for (const b of rect([], x - 1, x + 1, z, z + 2, y, 'gold_block')) {
          out.push(b);
          this.cpAt.set(key(b[0], b[1], b[2]), idx);
        }
        this.cps.push([x + 0.5, y + 1, z + 1.5]);
        z += 2;
      } else {
        out.push([x, y, z, COLORS[i % 8][0]]);
      }
    }
    z += 3;
    for (const b of rect([], x - 2, x + 2, z, z + 4, y, 'diamond_block')) {
      out.push(b);
      this.goal.add(key(b[0], b[1], b[2]));
    }
    for (const [dx, dz] of [[-2, 0], [2, 0], [-2, 4], [2, 4]]) out.push([x + dx, y + 1, z + dz, 'glowstone']);
    this.minY = minY;
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    return Array.from({ length: n }, (_, i) => [x - 1.5 + (i % 4), y + 1, z - 1.5 + Math.floor(i / 4) % 4]);
  }
  fallY() {
    return (this.minY ?? this.A[1]) - 6;
  }
  onStart() {
    this.prog = new Map();
  }
  onPlayerMove(s) {
    const k = this.k(s);
    for (const [x, y, z] of underFeet(s.pos)) {
      const kk = key(x, y, z);
      if (this.goal.has(kk)) return this.finish(s);
      const cp = this.cpAt.get(kk);
      if (cp !== undefined && cp > (this.prog.get(k) ?? 0)) {
        this.prog.set(k, cp);
        s.title('Checkpoint!', `${cp} de ${this.cps.length - 1}`, 1.5);
      }
    }
  }
  respawnFor(s) {
    return this.cps?.[this.prog?.get(this.k(s)) ?? 0] ?? null;
  }
  progress(k) {
    return (this.prog?.get(k) ?? 0) * 10000 + (this.session(k)?.pos?.[2] ?? 0);
  }
  hudLines(s) {
    return this.prog ? ['', `&7Checkpoint: &f${this.prog.get(this.k(s)) ?? 0}&7/${(this.cps?.length ?? 1) - 1}`] : [];
  }
}

// ---------------------------------------------------------------------------
// Labirinto: um labirinto novo a cada partida; o centro dourado é a chegada.
// ---------------------------------------------------------------------------
export class Maze extends ArenaGame {
  static info = { label: 'Labirinto', icon: '▦', color: '#55cc55', desc: 'Labirinto de cerca viva gerado a cada partida. Ache o centro dourado primeiro.', goal: 'Ache o centro dourado do labirinto!', mode: 0, kind: 'race', solo: true };
  static defaults = { cells: 11, wallHeight: 3, wallBlock: 'dark_oak_leaves', floorBlock: 'grass', loops: 10, roundSeconds: 300, minPlayers: 1 };
  static options = {
    cells: { label: 'Tamanho (células por lado)', type: 'number', min: 5, max: 25, help: 'Ímpar fica com o centro certinho.' },
    wallHeight: { label: 'Altura das paredes', type: 'number', min: 2, max: 6 },
    wallBlock: { label: 'Bloco das paredes', type: 'block' },
    floorBlock: { label: 'Bloco do chão', type: 'block' },
    loops: { label: 'Atalhos extras (%)', type: 'number', min: 0, max: 50, help: 'Paredes derrubadas a mais: mais de um caminho.' },
  };
  static blocks = ['dark_oak_leaves', 'grass', 'gold_block', 'sea_lantern', 'glowstone'];

  arenaBlocks() {
    const n = clamp(this.cfg.cells | 0, 3, 41);
    const C = 3;
    const size = n * C + 1;
    const [cx, y, cz] = this.A;
    const x0 = cx - Math.floor(size / 2);
    const z0 = cz - Math.floor(size / 2);
    const open = Array.from({ length: size }, () => new Uint8Array(size));
    const cellAt = (i, j) => [1 + i * C, 1 + j * C];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const [a, b] = cellAt(i, j);
      open[a][b] = open[a + 1][b] = open[a][b + 1] = open[a + 1][b + 1] = 1;
    }
    const carve = (i, j, di, dj) => {
      const [a, b] = cellAt(i, j);
      if (di) for (const k of [0, 1]) open[a + (di > 0 ? 2 : -1)][b + k] = 1;
      else for (const k of [0, 1]) open[a + k][b + (dj > 0 ? 2 : -1)] = 1;
    };
    // caminho em profundidade (recursive backtracker) sem recursão
    const seen = Array.from({ length: n }, () => new Uint8Array(n));
    const stack = [[rnd(n), rnd(n)]];
    seen[stack[0][0]][stack[0][1]] = 1;
    while (stack.length) {
      const [i, j] = stack[stack.length - 1];
      const nb = shuffle([[1, 0], [-1, 0], [0, 1], [0, -1]]).filter(([di, dj]) => i + di >= 0 && i + di < n && j + dj >= 0 && j + dj < n && !seen[i + di][j + dj]);
      if (!nb.length) {
        stack.pop();
        continue;
      }
      const [di, dj] = nb[0];
      carve(i, j, di, dj);
      seen[i + di][j + dj] = 1;
      stack.push([i + di, j + dj]);
    }
    const extra = Math.floor(((n * n) * (this.cfg.loops | 0)) / 100);
    for (let e = 0; e < extra; e++) {
      const i = rnd(n - 1);
      const j = rnd(n);
      if (rnd(2)) carve(i, j, 1, 0);
      else carve(j, i, 0, 1);
    }
    const out = [];
    const mid = Math.floor(n / 2);
    const [ga, gb] = cellAt(mid, mid);
    this.goalBox = [x0 + ga, z0 + gb, x0 + ga + 2, z0 + gb + 2];
    for (let a = 0; a < size; a++) for (let b = 0; b < size; b++) {
      const inGoal = a >= ga && a < ga + 2 && b >= gb && b < gb + 2;
      out.push([x0 + a, y, z0 + b, inGoal ? 'gold_block' : this.cfg.floorBlock]);
      if (!open[a][b]) {
        for (let h = 1; h <= this.cfg.wallHeight; h++) out.push([x0 + a, y + h, z0 + b, this.cfg.wallBlock]);
        if ((a + b) % 12 === 0) out.push([x0 + a, y + this.cfg.wallHeight, z0 + b, 'glowstone']);
      }
    }
    out.push([x0 + ga, y + this.cfg.wallHeight + 2, z0 + gb, 'sea_lantern']);
    this.corners = [[0, 0], [n - 1, 0], [0, n - 1], [n - 1, n - 1]].map(([i, j]) => {
      const [a, b] = cellAt(i, j);
      return [x0 + a + 1, y + 1, z0 + b + 1];
    });
    return out;
  }
  startPoints(n) {
    return Array.from({ length: n }, (_, i) => this.corners[i % 4]);
  }
  onPlayerMove(s) {
    const [x, y, z] = s.pos;
    const g = this.goalBox;
    if (x >= g[0] && x <= g[2] && z >= g[1] && z <= g[3] && y < this.A[1] + 3) this.finish(s);
  }
  respawnFor(s) {
    return this.corners[this.participants.indexOf(this.k(s)) % 4] ?? this.corners[0];
  }
  progress(k) {
    const p = this.session(k)?.pos;
    if (!p) return -1e9;
    const g = this.goalBox;
    return -Math.hypot(p[0] - (g[0] + g[2]) / 2, p[2] - (g[1] + g[3]) / 2);
  }
}

// ---------------------------------------------------------------------------
// Dropper: caia pelo poço desviando dos obstáculos até a água lá embaixo. Vários níveis.
// ---------------------------------------------------------------------------
export class Dropper extends ArenaGame {
  static info = { label: 'Dropper', icon: '⇩', color: '#77aaff', desc: 'Caia por poços cheios de obstáculos até a água. Bateu, volta para o alto.', goal: 'Caia até a água sem bater nos obstáculos!', mode: 0, kind: 'race', solo: true };
  static defaults = { levels: 3, height: 60, spacing: 7, holeSize: 3, roundSeconds: 300, minPlayers: 1 };
  static options = {
    levels: { label: 'Níveis (poços)', type: 'number', min: 1, max: 8 },
    height: { label: 'Altura de cada poço', type: 'number', min: 20, max: 150 },
    spacing: { label: 'Distância entre obstáculos', type: 'number', min: 4, max: 15 },
    holeSize: { label: 'Tamanho do buraco de passagem', type: 'number', min: 1, max: 5, help: 'Menor = mais difícil.' },
  };
  static blocks = ['water', 'stone', 'glass', 'gold_block', 'white_concrete', ...COLORS.map((c) => c[0])];

  arenaBlocks() {
    const [ax, ay, az] = this.A;
    const L = clamp(this.cfg.levels | 0, 1, 8);
    const out = [];
    this.shafts = [];
    for (let i = 0; i < L; i++) {
      const cx = ax + Math.round((i - (L - 1) / 2) * 12);
      const cz = az;
      const bottom = ay;
      const top = ay + this.cfg.height;
      const wall = COLORS[(i * 3) % COLORS.length][0];
      for (let y = bottom; y <= top; y++) {
        const mat = (y - bottom) % 10 === 5 ? 'glass' : wall;
        for (let d = -4; d <= 4; d++) out.push([cx + d, y, cz - 4, mat], [cx + d, y, cz + 4, mat], [cx - 4, y, cz + d, mat], [cx + 4, y, cz + d, mat]);
      }
      rect(out, cx - 3, cx + 3, cz - 3, cz + 3, bottom, 'stone');
      rect(out, cx - 3, cx + 3, cz - 3, cz + 3, bottom + 1, 'water');
      rect(out, cx - 3, cx + 3, cz - 3, cz + 3, bottom + 2, 'water');
      const hole = clamp(this.cfg.holeSize | 0, 1, 5);
      for (let y = top - 6; y >= bottom + 8; y -= Math.max(4, this.cfg.spacing | 0)) {
        const hx = cx - 3 + rnd(8 - hole);
        const hz = cz - 3 + rnd(8 - hole);
        for (let x = cx - 3; x <= cx + 3; x++) for (let z = cz - 3; z <= cz + 3; z++) {
          const inHole = x >= hx && x < hx + hole && z >= hz && z < hz + hole;
          if (!inHole && rnd(10) > 0) out.push([x, y, z, (x + z) % 2 ? 'white_concrete' : wall]);
        }
      }
      rect(out, cx - 1, cx + 1, cz - 7, cz - 5, top, 'gold_block');
      this.shafts.push({ cx, cz, top, bottom, start: [cx + 0.5, top + 1, cz - 5.5] });
    }
    return out;
  }
  startPoints(n) {
    return Array.from({ length: n }, () => this.shafts[0].start);
  }
  onStart() {
    this.level = new Map();
    this.still = new Map();
  }
  respawnFor(s) {
    return this.shafts?.[this.level?.get(this.k(s)) ?? 0]?.start ?? null;
  }
  onRound() {
    const now = Date.now();
    for (const k of this.alive) {
      if (this.finished.includes(k)) continue;
      const s = this.session(k);
      if (!s?.pos) continue;
      const lv = this.level.get(k) ?? 0;
      const sh = this.shafts[lv];
      const [x, y, z] = s.pos;
      const inside = Math.abs(x - (sh.cx + 0.5)) <= 3.6 && Math.abs(z - (sh.cz + 0.5)) <= 3.6;
      if (!inside) {
        this.still.delete(k);
        continue;
      }
      if (y <= sh.bottom + 3.2) {
        this.still.delete(k);
        if (lv + 1 >= this.shafts.length) this.finish(s);
        else {
          this.level.set(k, lv + 1);
          s.title(`Nível ${lv + 2}`, `de ${this.shafts.length}`, 2);
          s.teleport(this.shafts[lv + 1].start);
        }
        continue;
      }
      if (y >= sh.top - 0.5) continue;
      // parado no meio do poço = bateu num obstáculo
      const st = this.still.get(k);
      if (!st || Math.abs(st.y - y) > 0.05) this.still.set(k, { y, t: now });
      else if (now - st.t > 700) {
        this.still.delete(k);
        s.title('Bateu!', 'Tente de novo', 1.2);
        s.teleport(sh.start);
      }
    }
  }
  progress(k) {
    const lv = this.level?.get(k) ?? 0;
    const sh = this.shafts?.[lv];
    const y = this.session(k)?.pos?.[1] ?? sh?.top ?? 0;
    return lv * 1000 + (sh ? sh.top - y : 0);
  }
  hudLines(s) {
    return this.level ? ['', `&7Nível: &f${(this.level.get(this.k(s)) ?? 0) + 1}&7/${this.shafts.length}`] : [];
  }
}
