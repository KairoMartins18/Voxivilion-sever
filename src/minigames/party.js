// Mais 10 jogos de partida (arena.js): lava que sobe, ponte, toupeira, sequência de cores,
// esconde-esconde, pintar o chão, dança das cadeiras, ponte de vidro, batatinha frita e campo minado.

import { ArenaGame, COLORS, disc, key, pickOne, rect, rnd, shuffle, underFeet } from './arena.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const unkey = (k) => k.split(',').map(Number);

/** Cerca de vidro em volta de um retângulo (x0..x1, z0..z1), de y + 1 até y + h. */
function fence(out, x0, x1, z0, z1, y, h, mat = 'glass') {
  for (let k = 1; k <= h; k++) {
    for (let x = x0 - 1; x <= x1 + 1; x++) out.push([x, y + k, z0 - 1, mat], [x, y + k, z1 + 1, mat]);
    for (let z = z0; z <= z1; z++) out.push([x0 - 1, y + k, z, mat], [x1 + 1, y + k, z, mat]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// A lava sobe: suba pelas plataformas antes que a lava alcance você.
// ---------------------------------------------------------------------------
export class LavaRise extends ArenaGame {
  static info = { label: 'A lava sobe', icon: '♨', color: '#ff5522', desc: 'A lava sobe aos poucos: escale as plataformas. Quem a lava alcança sai.', goal: 'Suba! A lava está subindo.', mode: 0, kind: 'elimination' };
  static defaults = { size: 10, height: 40, riseEvery: 4, extraPlatforms: 40, roundSeconds: 400 };
  static options = {
    size: { label: 'Metade do lado da torre', type: 'number', min: 5, max: 20 },
    height: { label: 'Altura da torre', type: 'number', min: 15, max: 120 },
    riseEvery: { label: 'A lava sobe 1 bloco a cada (s)', type: 'number', min: 1, max: 30 },
    extraPlatforms: { label: 'Plataformas extras', type: 'number', min: 0, max: 200, help: 'Além do caminho garantido até o topo.' },
  };
  static blocks = ['stone', 'glass', 'oak_planks', 'stone_bricks', 'gold_block', 'lava'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const { size: s, height: H } = this.cfg;
    const out = rect([], x - s, x + s, z - s, z + s, y, 'stone');
    fence(out, x - s, x + s, z - s, z + s, y, H + 3);
    this.solid = new Set();
    const plat = (px, py, pz, r, mat) => {
      for (const b of rect([], px - r, px + r, pz - r, pz + r, py, mat)) {
        if (Math.abs(b[0] - x) > s || Math.abs(b[2] - z) > s) continue;
        out.push(b);
        this.solid.add(key(b[0], b[1], b[2]));
      }
    };
    // caminho garantido: pulos de 1-2 de altura e 2-3 de distância
    let px = x;
    let pz = z;
    let py = y;
    while (py < y + H - 2) {
      py += 1 + rnd(2);
      const a = Math.random() * Math.PI * 2;
      px = clamp(Math.round(px + Math.cos(a) * 3), x - s + 1, x + s - 1);
      pz = clamp(Math.round(pz + Math.sin(a) * 3), z - s + 1, z + s - 1);
      plat(px, py, pz, rnd(3) ? 0 : 1, rnd(2) ? 'oak_planks' : 'stone_bricks');
    }
    plat(px, y + H, pz, 1, 'gold_block');
    for (let i = 0; i < this.cfg.extraPlatforms; i++) plat(x - s + 1 + rnd(2 * s - 1), y + 2 + rnd(H - 2), z - s + 1 + rnd(2 * s - 1), rnd(2), rnd(2) ? 'oak_planks' : 'stone_bricks');
    return out;
  }
  onStart() {
    this.lavaY = this.A[1];
    this.riseT = this.cfg.riseEvery * 2; // um respiro no começo
  }
  onRound(dt) {
    this.riseT -= dt;
    for (const k of [...this.alive]) {
      const s = this.session(k);
      if (s?.pos && s.pos[1] < this.lavaY + 0.6) this.eliminate(s, 'foi pego pela lava');
    }
    if (this.riseT > 0 || this.lavaY >= this.A[1] + this.cfg.height - 1) return;
    this.riseT = this.cfg.riseEvery;
    this.lavaY++;
    const [x, , z] = this.A;
    const s = this.cfg.size;
    const out = [];
    for (let dx = -s; dx <= s; dx++) for (let dz = -s; dz <= s; dz++) if (!this.solid.has(key(x + dx, this.lavaY, z + dz))) out.push([x + dx, this.lavaY, z + dz, 'lava']);
    this.setBlocks(out).catch(() => {});
  }
  respawnFor() {
    return null;
  }
  hudLines(s) {
    return this.lavaY ? ['', `&7Lava: &c${this.lavaY - this.A[1]}&7 · você: &f${Math.max(0, Math.floor((s.pos?.[1] ?? 0) - this.A[1]))}`] : [];
  }
}

// ---------------------------------------------------------------------------
// Corrida da ponte: cada um constrói uma ponte na sua raia até o outro lado.
// ---------------------------------------------------------------------------
export class BridgeRace extends ArenaGame {
  static info = { label: 'Corrida da ponte', icon: '═', color: '#c08040', desc: 'Construa uma ponte sobre o vazio até a plataforma dourada. Sem voar!', goal: 'Construa a ponte até o ouro!', mode: 1, kind: 'race', solo: true, noFly: true };
  static defaults = { gap: 24, roundSeconds: 240, minPlayers: 1, maxPlayers: 8 };
  static options = { gap: { label: 'Comprimento do vão', type: 'number', min: 6, max: 80 } };
  static blocks = ['quartz_block', 'gold_block', 'glowstone', ...COLORS.map((c) => c[0])];

  _lane(i) {
    const n = this.cfg.maxPlayers;
    return { x: this.A[0] - Math.floor((n * 6) / 2) + i * 6 + 3, z0: this.A[2], z1: this.A[2] + 2 + this.cfg.gap };
  }
  arenaBlocks() {
    const y = this.A[1];
    const out = [];
    this.goal = new Set();
    for (let i = 0; i < this.cfg.maxPlayers; i++) {
      const L = this._lane(i);
      rect(out, L.x - 1, L.x + 1, L.z0 - 2, L.z0, y, COLORS[i % COLORS.length][0]);
      for (const b of rect([], L.x - 1, L.x + 1, L.z1 + 1, L.z1 + 3, y, 'gold_block')) {
        out.push(b);
        this.goal.add(key(b[0], b[1], b[2]));
      }
      out.push([L.x, y + 1, L.z1 + 3, 'glowstone']);
    }
    return out;
  }
  startPoints(n) {
    return Array.from({ length: n }, (_, i) => {
      const L = this._lane(i);
      return [L.x + 0.5, this.A[1] + 1, L.z0 - 0.5];
    });
  }
  fallY() {
    return this.A[1] - 6;
  }
  respawnFor(s) {
    return this.startPoints(this.participants.length)[Math.max(0, this.participants.indexOf(this.k(s)))];
  }
  canPlay(s, x, y, z) {
    const L = this._lane(this.participants.indexOf(this.k(s)));
    if (Math.abs(x - L.x) > 1 || z <= L.z0 || z > L.z1 || y < this.A[1] - 2 || y > this.A[1] + 2) return 'Construa só na sua raia, entre o começo e o ouro.';
    return null;
  }
  onPlayerMove(s) {
    for (const [x, y, z] of underFeet(s.pos)) if (this.goal.has(key(x, y, z))) return this.finish(s);
  }
  progress(k) {
    return this.session(k)?.pos?.[2] ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Acerte a toupeira: blocos aparecem nos buracos por pouco tempo. Cuidado com o TNT.
// ---------------------------------------------------------------------------
const MOLES = [['brown_wool', 1, 70], ['gold_block', 3, 18], ['tnt', -3, 12]];

export class WhackAMole extends ArenaGame {
  static info = { label: 'Acerte a toupeira', icon: '✊', color: '#aa7744', desc: 'Blocos surgem nos buracos por um instante: lã vale 1, ouro 3; TNT tira 3.', goal: 'Quebre as toupeiras antes que sumam (fuja do TNT)!', mode: 1, kind: 'score', solo: true };
  static defaults = { grid: 5, upMs: 1600, spawnEvery: 0.6, roundSeconds: 75, minPlayers: 1 };
  static options = {
    grid: { label: 'Buracos por lado', type: 'number', min: 3, max: 9 },
    upMs: { label: 'Tempo que a toupeira fica de pé (ms)', type: 'number', min: 300, max: 5000 },
    spawnEvery: { label: 'Uma toupeira nova a cada (s)', type: 'number', min: 0.1, max: 5 },
  };
  static blocks = ['grass', 'coarse_dirt', 'glass', ...MOLES.map((m) => m[0])];

  _holes() {
    const [x, , z] = this.A;
    const g = this.cfg.grid;
    const out = [];
    for (let i = 0; i < g; i++) for (let j = 0; j < g; j++) out.push([x - (g - 1) * 1.5 + i * 3, z - (g - 1) * 1.5 + j * 3].map(Math.round));
    return out;
  }
  arenaBlocks() {
    const [x, y, z] = this.A;
    const r = Math.ceil(this.cfg.grid * 1.5) + 1;
    const out = rect([], x - r, x + r, z - r, z + r, y, 'grass');
    for (const [hx, hz] of this._holes()) out.push([hx, y, hz, 'coarse_dirt']);
    fence(out, x - r, x + r, z - r, z + r, y, 2);
    this.up = new Map();
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const r = Math.ceil(this.cfg.grid * 1.5);
    return Array.from({ length: n }, (_, i) => [x - r + 0.5 + (i % 4) * 2, y + 1, z + r - 0.5]);
  }
  onStart() {
    this.spawnT = 1;
  }
  onRound(dt) {
    const now = Date.now();
    const gone = [];
    for (const [k, m] of this.up) {
      if (m.until > now) continue;
      this.up.delete(k);
      gone.push([...unkey(k), 'air']);
    }
    this.spawnT -= dt;
    if (this.spawnT <= 0) {
      // fica mais rápido conforme o tempo passa
      this.spawnT = Math.max(0.15, this.cfg.spawnEvery * (0.5 + this.timer / this.cfg.roundSeconds / 2));
      const free = this._holes().filter(([hx, hz]) => !this.up.has(key(hx, this.A[1] + 1, hz)));
      if (free.length) {
        const [hx, hz] = pickOne(free);
        let r = rnd(100);
        const m = MOLES.find(([, , w]) => (r -= w) < 0) ?? MOLES[0];
        this.up.set(key(hx, this.A[1] + 1, hz), { m, until: now + this.cfg.upMs });
        gone.push([hx, this.A[1] + 1, hz, m[0]]);
      }
    }
    if (gone.length) this.setBlocks(gone).catch(() => {});
  }
  canPlay(s, x, y, z, name) {
    return name === 'air' && this.up.has(key(x, y, z)) ? null : 'Só as toupeiras quebram.';
  }
  afterPlay(s, x, y, z, name) {
    const k = key(x, y, z);
    const mole = this.up.get(k);
    if (name !== 'air' || !mole) return;
    this.up.delete(k);
    this.addScore(s, mole.m[1]);
    s.title(mole.m[1] > 0 ? `+${mole.m[1]}` : `${mole.m[1]}`, mole.m[0] === 'tnt' ? 'BUM!' : '', 0.7);
  }
}

// ---------------------------------------------------------------------------
// Sequência de cores: as placas acendem numa ordem; pise nelas na mesma ordem.
// ---------------------------------------------------------------------------
const PADS = [['red_concrete', 'Vermelho', -1, -1], ['blue_concrete', 'Azul', 1, -1], ['lime_concrete', 'Verde', -1, 1], ['yellow_concrete', 'Amarelo', 1, 1]];

export class Simon extends ArenaGame {
  static info = { label: 'Sequência de cores', icon: '◈', color: '#44ddaa', desc: 'As placas acendem numa ordem que cresce a cada rodada. Pise nelas na mesma ordem; errou, saiu.', goal: 'Decore a ordem das cores e pise nelas!', mode: 0, kind: 'elimination', solo: true };
  static defaults = { startLength: 2, flashMs: 700, secondsPerStep: 2.5, roundSeconds: 900, minPlayers: 1 };
  static options = {
    startLength: { label: 'Tamanho da 1ª sequência', type: 'number', min: 1, max: 8 },
    flashMs: { label: 'Tempo de cada luz (ms)', type: 'number', min: 250, max: 2000 },
    secondsPerStep: { label: 'Segundos para cada passo', type: 'number', min: 1, max: 6 },
  };
  static blocks = ['quartz_block', 'glowstone', 'glass', ...PADS.map((p) => p[0])];

  _pad(p) {
    const [x, , z] = this.A;
    return { x0: x + (p[2] < 0 ? -7 : 2), z0: z + (p[3] < 0 ? -7 : 2) };
  }
  _padBlocks(lit = null) {
    const out = [];
    for (const p of PADS) {
      const { x0, z0 } = this._pad(p);
      rect(out, x0, x0 + 4, z0, z0 + 4, this.A[1], p === lit ? 'glowstone' : p[0]);
    }
    return out;
  }
  arenaBlocks() {
    const [x, y, z] = this.A;
    const out = rect([], x - 7, x + 6, z - 1, z + 1, y, 'quartz_block');
    rect(out, x - 1, x + 1, z - 7, z + 6, y, 'quartz_block');
    fence(out, x - 7, x + 6, z - 7, z + 6, y, 2);
    return out.concat(this._padBlocks());
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    return Array.from({ length: n }, (_, i) => [x + 0.5 + ((i % 3) - 1) * 0.7, y + 1, z + 0.5 + ((Math.floor(i / 3) % 3) - 1) * 0.7]);
  }
  respawnFor() {
    return [this.A[0] + 0.5, this.A[1] + 1, this.A[2] + 0.5];
  }
  _padAt(pos) {
    if (pos[1] > this.A[1] + 2.5) return null;
    return PADS.find((p) => {
      const { x0, z0 } = this._pad(p);
      return pos[0] >= x0 && pos[0] < x0 + 5 && pos[2] >= z0 && pos[2] < z0 + 5;
    }) ?? null;
  }
  onStart() {
    this.seq = Array.from({ length: Math.max(1, this.cfg.startLength - 1) }, () => pickOne(PADS));
    this.round = 0;
    this._next();
  }
  _next() {
    this.round++;
    this.seq.push(pickOne(PADS));
    this.phase = 'show';
    this.showI = -1;
    this.phaseT = 1;
    this.progressOf = new Map();
    this.onPad = new Map();
    this.titleAll(`Rodada ${this.round}`, `Preste atenção: ${this.seq.length} cores`, 2);
  }
  onRound(dt) {
    if (!this.phase) return;
    this.phaseT -= dt;
    if (this.phase === 'show') {
      if (this.phaseT > 0) return;
      this.showI++;
      if (this.showI >= this.seq.length * 2) {
        this.setBlocks(this._padBlocks()).catch(() => {});
        this.phase = 'play';
        this.phaseT = this.seq.length * this.cfg.secondsPerStep + 3;
        this.titleAll('Sua vez!', 'Pise nas cores na mesma ordem', 2);
        return;
      }
      // alterna: acende (passo par) e apaga (passo ímpar)
      const lit = this.showI % 2 === 0 ? this.seq[this.showI / 2] : null;
      this.setBlocks(this._padBlocks(lit)).catch(() => {});
      this.phaseT = lit ? this.cfg.flashMs / 1000 : 0.25;
      return;
    }
    if (this.phase === 'play' && this.phaseT <= 0) {
      for (const k of [...this.alive]) {
        if ((this.progressOf.get(k) ?? 0) < this.seq.length) this.eliminate(this.session(k) ?? { name: k, teleport() {}, title() {} }, 'não completou a sequência a tempo');
      }
      if (this.state === 'playing') {
        for (const k of this.alive) this.session(k)?.teleport(this.respawnFor());
        this._next();
      }
    }
  }
  onPlayerMove(s) {
    if (this.phase !== 'play') return;
    const k = this.k(s);
    const pad = this._padAt(s.pos);
    const was = this.onPad.get(k) ?? null;
    this.onPad.set(k, pad);
    if (!pad || pad === was) return;
    const i = this.progressOf.get(k) ?? 0;
    if (i >= this.seq.length) return;
    if (this.seq[i] !== pad) return this.eliminate(s, `errou a cor (era ${this.seq[i][1]})`);
    this.progressOf.set(k, i + 1);
    if (i + 1 === this.seq.length) {
      this.addScore(s, this.seq.length);
      s.title('Certo!', 'Espere os outros', 1.5);
      s.teleport(this.respawnFor());
    }
  }
  hudLines(s) {
    if (!this.seq) return [];
    return ['', `&7Rodada: &f${this.round} &7(${this.seq.length} cores)`, this.phase === 'play' ? `&7Seus passos: &a${this.progressOf.get(this.k(s)) ?? 0}&7/${this.seq.length}` : '&eObserve...'];
  }
}

// ---------------------------------------------------------------------------
// Esconde-esconde: o pegador conta, depois procura. Quem é achado vira pegador.
// ---------------------------------------------------------------------------
export class HideSeek extends ArenaGame {
  static info = { label: 'Esconde-esconde', icon: '◐', color: '#7799ff', desc: 'Esconda-se pela vila! O pegador sai depois da contagem; quem ele encosta vira pegador. Sobreviva até o fim.', goal: 'Se esconda! (ou, se for o pegador, ache todo mundo)', mode: 0, kind: 'score' };
  static defaults = { size: 20, hideSeconds: 25, touchDistance: 1.8, houses: 14, roundSeconds: 240 };
  static options = {
    size: { label: 'Metade do lado do mapa', type: 'number', min: 10, max: 40 },
    hideSeconds: { label: 'Tempo para se esconder (s)', type: 'number', min: 5, max: 120 },
    touchDistance: { label: 'Distância do toque (blocos)', type: 'number', min: 1, max: 4 },
    houses: { label: 'Casinhas e esconderijos', type: 'number', min: 0, max: 60 },
  };
  static blocks = ['grass', 'glass', 'oak_planks', 'spruce_planks', 'oak_log', 'oak_leaves', 'hay_bale', 'bricks', 'pumpkin'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const s = this.cfg.size;
    const out = rect([], x - s, x + s, z - s, z + s, y, 'grass');
    fence(out, x - s, x + s, z - s, z + s, y, 4);
    for (let i = 0; i < this.cfg.houses; i++) {
      const hx = x - s + 3 + rnd(2 * s - 8);
      const hz = z - s + 3 + rnd(2 * s - 8);
      if (Math.abs(hx - x) < 5 && Math.abs(hz - z) < 5) continue;
      const mat = pickOne(['oak_planks', 'spruce_planks', 'bricks']);
      // casinha 5x5 com porta (2 de altura) e telhado
      for (let dx = 0; dx < 5; dx++) for (let dz = 0; dz < 5; dz++) {
        const edge = dx === 0 || dx === 4 || dz === 0 || dz === 4;
        if (edge && !(dz === 0 && dx === 2)) for (let h = 1; h <= 3; h++) out.push([hx + dx, y + h, hz + dz, mat]);
        else if (edge && dz === 0 && dx === 2) out.push([hx + dx, y + 3, hz + dz, mat]);
        out.push([hx + dx, y + 4, hz + dz, 'oak_log']);
      }
    }
    for (let i = 0; i < this.cfg.houses * 2; i++) {
      const bx = x - s + 1 + rnd(2 * s - 1);
      const bz = z - s + 1 + rnd(2 * s - 1);
      const kind = rnd(3);
      if (kind === 0) out.push([bx, y + 1, bz, 'oak_leaves'], [bx, y + 2, bz, 'oak_leaves'], [bx + 1, y + 1, bz, 'oak_leaves']);
      else if (kind === 1) out.push([bx, y + 1, bz, 'hay_bale'], [bx, y + 2, bz, 'hay_bale'], [bx, y + 1, bz + 1, 'hay_bale']);
      else out.push([bx, y + 1, bz, 'pumpkin']);
    }
    // jaula do pegador, no alto
    const cy = y + 12;
    rect(out, x - 1, x + 1, z - 1, z + 1, cy, 'glass');
    rect(out, x - 1, x + 1, z - 1, z + 1, cy + 4, 'glass');
    fence(out, x - 1, x + 1, z - 1, z + 1, cy, 3);
    this.cage = [x + 0.5, cy + 1, z + 0.5];
    return out;
  }
  onStart(players) {
    const n = Math.max(1, Math.floor(players.length / 6));
    this.seekers = new Set(shuffle([...this.alive]).slice(0, n));
    this.released = false;
    this.hideT = this.cfg.hideSeconds;
    for (const k of this.seekers) {
      const s = this.session(k);
      s?.teleport(this.cage);
      s?.title('Você é o pegador!', `Conte até ${this.cfg.hideSeconds}...`, 3);
    }
    for (const k of this.alive) if (!this.seekers.has(k)) this.session(k)?.title('Esconda-se!', `O pegador sai em ${this.cfg.hideSeconds} s`, 3);
    this.say(`Pegador: ${[...this.seekers].map((k) => this.names.get(k)).join(', ')}.`);
  }
  respawnFor(s) {
    return this.seekers?.has(this.k(s)) && !this.released ? this.cage : [this.A[0] + 0.5, this.A[1] + 1, this.A[2] + 0.5];
  }
  onRound(dt) {
    if (!this.seekers) return;
    if (!this.released) {
      this.hideT -= dt;
      if (this.hideT <= 0) {
        this.released = true;
        for (const k of this.seekers) this.session(k)?.teleport([this.A[0] + 0.5, this.A[1] + 1, this.A[2] + 0.5]);
        this.titleAll('Lá vou eu!', 'O pegador saiu', 2);
      }
      return;
    }
    // quem continua escondido ganha 1 ponto por segundo
    for (const k of this.alive) if (!this.seekers.has(k)) this.scores.set(k, (this.scores.get(k) ?? 0) + dt);
    for (const sk of [...this.seekers]) {
      const a = this.session(sk);
      if (!a?.pos) continue;
      for (const k of this.alive) {
        if (this.seekers.has(k)) continue;
        const b = this.session(k);
        if (!b?.pos || Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) > this.cfg.touchDistance) continue;
        this.seekers.add(k);
        this.scores.set(sk, (this.scores.get(sk) ?? 0) + 15);
        b.title('Achado!', 'Agora você também procura', 2);
        this.say(`${a.name} achou ${b.name}!`);
      }
    }
    this.checkEnd();
  }
  checkEnd() {
    if (this.state !== 'playing' || !this.seekers) return;
    const hiders = [...this.alive].filter((k) => !this.seekers.has(k));
    if (this.released && hiders.length === 0) {
      this.say('Todos foram achados!');
      this.end();
    }
  }
  hudLines(s) {
    if (!this.seekers) return [];
    const hiders = [...this.alive].filter((k) => !this.seekers.has(k)).length;
    return ['', this.seekers.has(this.k(s)) ? '&cVocê procura' : '&aVocê se esconde', `&7Escondidos: &f${hiders}`, this.released ? '' : `&7Pegador sai em &e${Math.ceil(this.hideT)} s`];
  }
}

// ---------------------------------------------------------------------------
// Pinte o chão: cada jogador tem uma cor; o chão onde você pisa fica com a sua cor.
// ---------------------------------------------------------------------------
export class PaintFloor extends ArenaGame {
  static info = { label: 'Pinte o chão', icon: '▧', color: '#ff44aa', desc: 'O chão onde você pisa fica com a sua cor (e rouba a dos outros). Mais chão pintado vence.', goal: 'Corra e pinte o máximo de chão com a sua cor!', mode: 0, kind: 'score' };
  static defaults = { size: 12, roundSeconds: 90 };
  static options = { size: { label: 'Metade do lado da arena', type: 'number', min: 5, max: 30 } };
  static blocks = ['white_concrete', 'glass', ...COLORS.map((c) => c[0])];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const s = this.cfg.size;
    const out = rect([], x - s, x + s, z - s, z + s, y, 'white_concrete');
    fence(out, x - s, x + s, z - s, z + s, y, 2);
    this.owner = new Map();
    this.pendingPaint = new Map();
    return out;
  }
  onStart() {
    const pal = COLORS.filter((c) => c[0] !== 'white_concrete');
    this.colorOf = new Map(this.participants.map((k, i) => [k, pal[i % pal.length]]));
    for (const k of this.participants) {
      const c = this.colorOf.get(k);
      this.session(k)?.title(`Sua cor: ${c[1]}`, 'Pise para pintar', 3);
    }
  }
  onPlayerMove(s) {
    const k = this.k(s);
    const c = this.colorOf?.get(k);
    if (!c) return;
    const [x, y, z] = this.A;
    const r = this.cfg.size;
    for (const [bx, by, bz] of underFeet(s.pos)) {
      if (by !== y || Math.abs(bx - x) > r || Math.abs(bz - z) > r) continue;
      const kk = key(bx, by, bz);
      const prev = this.owner.get(kk);
      if (prev === k) continue;
      if (prev) this.scores.set(prev, (this.scores.get(prev) ?? 1) - 1);
      this.owner.set(kk, k);
      this.scores.set(k, (this.scores.get(k) ?? 0) + 1);
      this.pendingPaint.set(kk, c[0]);
    }
  }
  onRound() {
    if (!this.pendingPaint.size) return;
    const out = [...this.pendingPaint].map(([k, b]) => [...unkey(k), b]);
    this.pendingPaint.clear();
    this.setBlocks(out).catch(() => {});
  }
  hudLines(s) {
    const c = this.colorOf?.get(this.k(s));
    return c ? ['', `&7Sua cor: ${COLORS.find((x) => x === c)?.[2] ?? '&f'}${c[1]}`] : [];
  }
}

// ---------------------------------------------------------------------------
// Dança das cadeiras: quando a música para, aparecem cadeiras (blocos dourados) para quase todos.
// ---------------------------------------------------------------------------
export class MusicalChairs extends ArenaGame {
  static info = { label: 'Dança das cadeiras', icon: '♪', color: '#ffbb33', desc: 'Ande em volta enquanto a música toca. Quando ela para, surgem cadeiras douradas: uma a menos que os jogadores.', goal: 'Quando a música parar, pise numa cadeira dourada!', mode: 0, kind: 'elimination' };
  static defaults = { radius: 10, minWalk: 5, maxWalk: 12, claimSeconds: 4, roundSeconds: 900 };
  static options = {
    radius: { label: 'Raio da pista', type: 'number', min: 6, max: 25 },
    minWalk: { label: 'Música toca no mínimo (s)', type: 'number', min: 2, max: 60 },
    maxWalk: { label: 'Música toca no máximo (s)', type: 'number', min: 3, max: 90 },
    claimSeconds: { label: 'Tempo para achar uma cadeira (s)', type: 'number', min: 2, max: 15 },
  };
  static blocks = ['smooth_stone', 'quartz_block', 'gold_block', 'glass'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const r = this.cfg.radius;
    const out = disc([], x, z, y, r, (dx, dz) => (Math.abs(Math.hypot(dx, dz) - r * 0.65) < 1.2 ? 'quartz_block' : 'smooth_stone'));
    disc(out, x, z, y + 1, r + 1, 'glass', r);
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const r = this.cfg.radius * 0.65;
    return Array.from({ length: n }, (_, i) => [x + 0.5 + Math.cos((i / n) * 6.283) * r, y + 1, z + 0.5 + Math.sin((i / n) * 6.283) * r]);
  }
  onStart() {
    this.round = 0;
    this._walk();
  }
  _walk() {
    this.round++;
    this.phase = 'walk';
    this.phaseT = this.cfg.minWalk + Math.random() * Math.max(0, this.cfg.maxWalk - this.cfg.minWalk);
    this.server.music?.resume(this.world);
    this.titleAll('♪ Dance! ♪', `Rodada ${this.round} · ande em volta`, 2);
  }
  onRound(dt) {
    if (!this.phase) return;
    this.phaseT -= dt;
    if (this.phaseT > 0) return;
    if (this.phase === 'walk') {
      this.phase = 'claim';
      this.phaseT = this.cfg.claimSeconds;
      this.server.music?.pause(this.world);
      const [x, y, z] = this.A;
      const n = Math.max(1, this.alive.size - 1);
      const r = this.cfg.radius;
      this.chairs = new Map();
      const out = [];
      const spots = shuffle(disc([], x, z, y, r - 1, 'x').filter(([bx, , bz]) => Math.hypot(bx - x, bz - z) > 2));
      for (const [bx, , bz] of spots.slice(0, n)) {
        this.chairs.set(key(bx, y, bz), null);
        out.push([bx, y, bz, 'gold_block']);
      }
      this.setBlocks(out).catch(() => {});
      this.titleAll('A música parou!', 'Pise numa cadeira dourada!', 2);
    } else if (this.phase === 'claim') {
      const sat = new Set(this.chairs.values());
      for (const k of [...this.alive]) if (!sat.has(k)) this.eliminate(this.session(k) ?? { name: k, teleport() {}, title() {} }, 'ficou sem cadeira');
      const reset = [...this.chairs.keys()].map((kk) => [...unkey(kk), 'smooth_stone']);
      this.setBlocks(reset).catch(() => {});
      this.chairs = null;
      if (this.state === 'playing') this._walk();
    }
  }
  onPlayerMove(s) {
    if (this.phase !== 'claim' || !this.chairs) return;
    const k = this.k(s);
    if ([...this.chairs.values()].includes(k)) return;
    for (const [x, y, z] of underFeet(s.pos)) {
      const kk = key(x, y, z);
      if (this.chairs.has(kk) && this.chairs.get(kk) === null) {
        this.chairs.set(kk, k);
        s.title('Sentou!', '', 1);
        return;
      }
    }
  }
  onEnd() {
    this.server.music?.resume(this.world);
  }
}

// ---------------------------------------------------------------------------
// Ponte de vidro: pares de painéis; um de cada par quebra quando alguém pisa.
// ---------------------------------------------------------------------------
export class GlassBridge extends ArenaGame {
  static info = { label: 'Ponte de vidro', icon: '◇', color: '#aaeeff', desc: 'Atravesse pulando de painel em painel. Em cada par, um deles quebra quando alguém pisa.', goal: 'Atravesse: em cada par, só um vidro aguenta!', mode: 0, kind: 'race', solo: true };
  static defaults = { steps: 12, roundSeconds: 240, minPlayers: 1 };
  static options = { steps: { label: 'Pares de painéis', type: 'number', min: 3, max: 40 } };
  static blocks = ['quartz_block', 'gold_block', 'light_blue_stained_glass', 'glowstone'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const out = rect([], x - 3, x + 3, z - 4, z, y, 'quartz_block');
    this.fragile = new Map(); // bloco -> painel (lista de blocos)
    for (let i = 0; i < this.cfg.steps; i++) {
      const pz = z + 3 + i * 4;
      const bad = rnd(2);
      for (const side of [0, 1]) {
        const px = side ? x + 1 : x - 2;
        const panel = rect([], px, px + 1, pz, pz + 1, y, 'light_blue_stained_glass');
        out.push(...panel);
        if (side === bad) for (const b of panel) this.fragile.set(key(b[0], b[1], b[2]), panel);
      }
    }
    const gz = z + 3 + this.cfg.steps * 4;
    this.goal = new Set();
    for (const b of rect([], x - 3, x + 3, gz, gz + 4, y, 'gold_block')) {
      out.push(b);
      this.goal.add(key(b[0], b[1], b[2]));
    }
    out.push([x - 3, y + 1, gz + 4, 'glowstone'], [x + 3, y + 1, gz + 4, 'glowstone']);
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    return Array.from({ length: n }, (_, i) => [x - 2.5 + (i % 6), y + 1, z - 3.5 + Math.floor(i / 6) % 3]);
  }
  fallY() {
    return this.A[1] - 5;
  }
  onPlayerMove(s) {
    for (const [x, y, z] of underFeet(s.pos)) {
      const k = key(x, y, z);
      if (this.goal.has(k)) return this.finish(s);
      const panel = this.fragile.get(k);
      if (panel) {
        for (const b of panel) this.fragile.delete(key(b[0], b[1], b[2]));
        this.setBlocks(panel.map(([bx, by, bz]) => [bx, by, bz, 'air'])).catch(() => {});
        this.say(`${s.name} pisou no vidro errado!`);
        return;
      }
    }
  }
  progress(k) {
    return this.session(k)?.pos?.[2] ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Batatinha frita 1, 2, 3: ande no verde, congele no vermelho. Mexeu, volta ao começo.
// ---------------------------------------------------------------------------
export class RedLight extends ArenaGame {
  static info = { label: 'Batatinha frita 1, 2, 3', icon: '◉', color: '#44dd44', desc: 'Corra enquanto os olhos estão verdes. Quando ficam vermelhos, congele: quem se mexer volta ao começo.', goal: 'Ande no verde, PARE no vermelho!', mode: 0, kind: 'race', solo: true };
  static defaults = { length: 60, width: 7, minGreen: 2, maxGreen: 6, redSeconds: 3, tolerance: 0.3, roundSeconds: 240, minPlayers: 1 };
  static options = {
    length: { label: 'Comprimento da pista', type: 'number', min: 20, max: 200 },
    width: { label: 'Metade da largura da pista', type: 'number', min: 3, max: 20 },
    minGreen: { label: 'Verde dura no mínimo (s)', type: 'number', min: 1, max: 20 },
    maxGreen: { label: 'Verde dura no máximo (s)', type: 'number', min: 1, max: 30 },
    redSeconds: { label: 'Vermelho dura (s)', type: 'number', min: 1, max: 15 },
    tolerance: { label: 'Quanto pode se mexer no vermelho (blocos)', type: 'number', min: 0.05, max: 2 },
  };
  static blocks = ['grass', 'gold_block', 'white_concrete', 'glass', 'quartz_block', 'lime_concrete', 'red_concrete', 'black_concrete'];

  _eyes(color) {
    const [x, y, z] = this.A;
    const ez = z + this.cfg.length + 6;
    return [[x - 1, y + 7, ez, color], [x + 1, y + 7, ez, color]];
  }
  arenaBlocks() {
    const [x, y, z] = this.A;
    const { length: L, width: W } = this.cfg;
    const out = rect([], x - W, x + W, z - 3, z + L + 4, y, 'grass');
    rect(out, x - W, x + W, z, z, y, 'white_concrete');
    this.goal = new Set();
    for (const b of rect([], x - W, x + W, z + L, z + L + 4, y, 'gold_block')) {
      out.push(b);
      this.goal.add(key(b[0], b[1], b[2]));
    }
    fence(out, x - W, x + W, z - 3, z + L + 4, y, 2);
    // a "boneca" no fim da pista: torre com dois olhos
    const ez = z + L + 6;
    for (let h = 1; h <= 8; h++) for (let dx = -2; dx <= 2; dx++) out.push([x + dx, y + h, ez + 1, 'quartz_block']);
    out.push(...this._eyes('lime_concrete'), [x, y + 5, ez, 'black_concrete']);
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const W = this.cfg.width - 1;
    return Array.from({ length: n }, (_, i) => [x + 0.5 - W + ((i * 3) % (2 * W + 1)), y + 1, z - 1.5]);
  }
  respawnFor(s) {
    return this.startPoints(this.participants.length)[Math.max(0, this.participants.indexOf(this.k(s)))];
  }
  onStart() {
    this._green();
  }
  _green() {
    this.phase = 'green';
    this.phaseT = this.cfg.minGreen + Math.random() * Math.max(0, this.cfg.maxGreen - this.cfg.minGreen);
    this.setBlocks(this._eyes('lime_concrete')).catch(() => {});
    this.titleAll('Batatinha frita...', '1, 2, 3!', 1.2);
  }
  onRound(dt) {
    if (!this.phase) return;
    this.phaseT -= dt;
    if (this.phase === 'red' && this.phaseT < this.cfg.redSeconds - 0.4) this.watching = true;
    if (this.phaseT > 0) return;
    if (this.phase === 'green') {
      this.phase = 'red';
      this.phaseT = this.cfg.redSeconds;
      this.watching = false;
      this.frozen = new Map();
      for (const k of this.alive) {
        const s = this.session(k);
        if (s?.pos) this.frozen.set(k, [...s.pos]);
      }
      this.setBlocks(this._eyes('red_concrete')).catch(() => {});
      this.titleAll('PARE!', '', 1);
    } else this._green();
  }
  onPlayerMove(s) {
    const k = this.k(s);
    for (const [x, y, z] of underFeet(s.pos)) if (this.goal.has(key(x, y, z))) return this.finish(s);
    if (this.phase !== 'red' || !this.watching || this.finished.includes(k)) return;
    const f = this.frozen.get(k);
    if (!f) return this.frozen.set(k, [...s.pos]);
    if (Math.hypot(s.pos[0] - f[0], s.pos[2] - f[2]) > this.cfg.tolerance) {
      s.title('Mexeu!', 'De volta ao começo', 1.5);
      const back = this.respawnFor(s);
      this.frozen.set(k, [...back]);
      s.teleport(back);
    }
  }
  progress(k) {
    return this.session(k)?.pos?.[2] ?? 0;
  }
  hudLines() {
    return this.phase ? ['', this.phase === 'green' ? '&aVERDE: corra!' : '&cVERMELHO: parado!'] : [];
  }
}

// ---------------------------------------------------------------------------
// Campo minado: minas escondidas no chão. Pisou numa, volta ao começo (e a mina fica à vista).
// ---------------------------------------------------------------------------
export class Minefield extends ArenaGame {
  static info = { label: 'Campo minado', icon: '✸', color: '#aa3333', desc: 'Atravesse o campo: há minas escondidas. Pisou numa, BUM, volta ao começo e a mina fica à vista para todos.', goal: 'Atravesse sem pisar nas minas!', mode: 0, kind: 'race', solo: true };
  static defaults = { length: 36, width: 10, density: 18, roundSeconds: 240, minPlayers: 1 };
  static options = {
    length: { label: 'Comprimento do campo', type: 'number', min: 10, max: 120 },
    width: { label: 'Metade da largura', type: 'number', min: 3, max: 30 },
    density: { label: 'Minas (% do chão)', type: 'number', min: 1, max: 45 },
  };
  static blocks = ['grass', 'podzol', 'coarse_dirt', 'gold_block', 'white_concrete', 'glass', 'tnt'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const { length: L, width: W } = this.cfg;
    const out = [];
    this.mines = new Set();
    const ground = ['grass', 'grass', 'podzol', 'coarse_dirt'];
    for (let dx = -W; dx <= W; dx++) for (let dz = 0; dz <= L; dz++) {
      out.push([x + dx, y, z + dz, pickOne(ground)]);
      if (dz > 1 && dz < L - 1 && rnd(100) < this.cfg.density) this.mines.add(key(x + dx, y, z + dz));
    }
    rect(out, x - W, x + W, z - 3, z - 1, y, 'white_concrete');
    this.goal = new Set();
    for (const b of rect([], x - W, x + W, z + L + 1, z + L + 4, y, 'gold_block')) {
      out.push(b);
      this.goal.add(key(b[0], b[1], b[2]));
    }
    fence(out, x - W, x + W, z - 3, z + L + 4, y, 2);
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const W = this.cfg.width - 1;
    return Array.from({ length: n }, (_, i) => [x + 0.5 - W + ((i * 3) % (2 * W + 1)), y + 1, z - 1.5]);
  }
  respawnFor(s) {
    return this.startPoints(this.participants.length)[Math.max(0, this.participants.indexOf(this.k(s)))];
  }
  onPlayerMove(s) {
    for (const [x, y, z] of underFeet(s.pos)) {
      const k = key(x, y, z);
      if (this.goal.has(k)) return this.finish(s);
      if (!this.mines.has(k)) continue;
      this.mines.delete(k);
      this.setBlocks([[x, y, z, 'tnt']]).catch(() => {});
      s.title('BUM!', 'De volta ao começo', 1.5);
      s.teleport(this.respawnFor(s));
      return;
    }
  }
  progress(k) {
    return this.session(k)?.pos?.[2] ?? 0;
  }
}
