// Minigames de eliminação: o último de pé vence.

import { ArenaGame, COLORS, disc, key, pickOne, rect, rnd, shuffle, underFeet } from './arena.js';

// ---------------------------------------------------------------------------
// Spleef: quebre o chão debaixo dos outros. Quem cai sai.
// ---------------------------------------------------------------------------
export class Spleef extends ArenaGame {
  static info = { label: 'Spleef', icon: '❄', color: '#bfe9ff', desc: 'Quebre o chão de neve debaixo dos outros.', goal: 'Quebre a neve e derrube os outros!', mode: 0, kind: 'elimination' };
  static defaults = { radius: 12, layers: 2, layerGap: 8, floorBlock: 'snow', graceSeconds: 3 };
  static options = {
    radius: { label: 'Raio da arena', type: 'number', min: 5, max: 30 },
    layers: { label: 'Andares', type: 'number', min: 1, max: 4, help: 'Quem cai de um andar ainda tem o de baixo.' },
    layerGap: { label: 'Distância entre andares', type: 'number', min: 4, max: 20 },
    floorBlock: { label: 'Bloco do chão', type: 'block', help: 'Algo que quebra rápido: neve, areia, lã...' },
    graceSeconds: { label: 'Segundos sem poder quebrar no início', type: 'number', min: 0, max: 30 },
  };
  static blocks = ['snow', 'glass', 'light_blue_stained_glass'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const c = this.cfg;
    const out = [];
    this.floor = new Set();
    for (let l = 0; l < c.layers; l++) {
      const fy = y - l * c.layerGap;
      for (const b of disc([], x, z, fy, c.radius, c.floorBlock)) {
        out.push(b);
        this.floor.add(key(b[0], b[1], b[2]));
      }
      disc(out, x, z, fy + 1, c.radius + 1, 'light_blue_stained_glass', c.radius);
    }
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const r = Math.max(2, this.cfg.radius * 0.6);
    return Array.from({ length: n }, (_, i) => [x + 0.5 + Math.cos((i / n) * 6.283) * r, y + 1, z + 0.5 + Math.sin((i / n) * 6.283) * r]);
  }
  fallY() {
    return this.A[1] - (this.cfg.layers - 1) * this.cfg.layerGap - 4;
  }
  canPlay(s, x, y, z, name) {
    if (this.elapsed < this.cfg.graceSeconds) return 'Espere o sinal!';
    if (name === 'air' && this.floor.has(key(x, y, z))) return null;
    return 'Só dá para quebrar o chão da arena.';
  }
  afterPlay(s, x, y, z, name) {
    if (name === 'air') this.floor.delete(key(x, y, z));
  }
  onStart() {
    if (this.cfg.graceSeconds > 0) this.say(`Preparar... em ${this.cfg.graceSeconds} s pode quebrar!`);
  }
}

// ---------------------------------------------------------------------------
// Chão que some: cada bloco pisado desaparece logo depois. Não pare de correr.
// ---------------------------------------------------------------------------
export class TntRun extends ArenaGame {
  static info = { label: 'Chão que some', icon: '⇣', color: '#ffcc66', desc: 'Cada bloco que você pisa some logo depois.', goal: 'Não pare de correr: o chão some atrás de você!', mode: 0, kind: 'elimination' };
  static defaults = { size: 13, layers: 3, layerGap: 7, delayMs: 400, graceSeconds: 2 };
  static options = {
    size: { label: 'Metade do lado da arena', type: 'number', min: 5, max: 25, help: 'A arena tem (2 × este valor + 1) blocos de lado.' },
    layers: { label: 'Andares', type: 'number', min: 1, max: 5 },
    layerGap: { label: 'Distância entre andares', type: 'number', min: 4, max: 15 },
    delayMs: { label: 'Tempo até o bloco sumir (ms)', type: 'number', min: 100, max: 3000 },
    graceSeconds: { label: 'Segundos antes de o chão começar a sumir', type: 'number', min: 0, max: 15 },
  };
  static blocks = ['sand', 'gravel', 'red_sand', 'yellow_concrete', 'glass'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const c = this.cfg;
    const mats = ['sand', 'gravel', 'red_sand', 'yellow_concrete'];
    const out = [];
    this.floor = new Set();
    this.pending = new Map();
    for (let l = 0; l < c.layers; l++) {
      const fy = y - l * c.layerGap;
      for (const b of rect([], x - c.size, x + c.size, z - c.size, z + c.size, fy, mats[l % mats.length])) {
        out.push(b);
        this.floor.add(key(b[0], b[1], b[2]));
      }
    }
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const r = this.cfg.size * 0.6;
    return Array.from({ length: n }, (_, i) => [x + 0.5 + Math.cos((i / n) * 6.283) * r, y + 1, z + 0.5 + Math.sin((i / n) * 6.283) * r]);
  }
  fallY() {
    return this.A[1] - (this.cfg.layers - 1) * this.cfg.layerGap - 4;
  }
  _mark(s) {
    if (this.elapsed < this.cfg.graceSeconds || !s.pos) return;
    const at = Date.now() + this.cfg.delayMs;
    for (const [x, y, z] of underFeet(s.pos)) {
      const k = key(x, y, z);
      if (this.floor.has(k) && !this.pending.has(k)) this.pending.set(k, at);
    }
  }
  onPlayerMove(s) {
    this._mark(s);
  }
  onRound() {
    // quem fica parado também perde o chão
    for (const k of this.alive) {
      const s = this.session(k);
      if (s) this._mark(s);
    }
    const now = Date.now();
    const gone = [];
    for (const [k, t] of this.pending) {
      if (t > now) continue;
      this.pending.delete(k);
      this.floor.delete(k);
      gone.push([...k.split(',').map(Number), 'air']);
    }
    if (gone.length) this.setBlocks(gone).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Dança das cores: uma cor é anunciada; quando o tempo acaba, só ela fica no chão.
// ---------------------------------------------------------------------------
export class BlockParty extends ArenaGame {
  static info = { label: 'Dança das cores', icon: '♫', color: '#ff66cc', desc: 'Corra para a cor anunciada antes de o resto do chão sumir.', goal: 'Fique em cima da cor anunciada!', mode: 0, kind: 'elimination' };
  static defaults = { size: 12, cell: 3, colors: 8, startSeconds: 6, minSeconds: 2, speedUp: 0.4, roundSeconds: 900 };
  static options = {
    size: { label: 'Metade do lado da pista', type: 'number', min: 6, max: 24 },
    cell: { label: 'Tamanho de cada quadrado de cor', type: 'number', min: 1, max: 6 },
    colors: { label: 'Quantidade de cores', type: 'number', min: 2, max: 10 },
    startSeconds: { label: 'Tempo para achar a cor na 1ª rodada (s)', type: 'number', min: 2, max: 20 },
    minSeconds: { label: 'Tempo mínimo (s)', type: 'number', min: 1, max: 10 },
    speedUp: { label: 'Quanto o tempo diminui a cada rodada (s)', type: 'number', min: 0, max: 3 },
  };
  static blocks = COLORS.map((c) => c[0]);

  _floor() {
    const [x, y, z] = this.A;
    const { size, cell } = this.cfg;
    const pal = COLORS.slice(0, Math.max(2, Math.min(COLORS.length, this.cfg.colors)));
    const cells = new Map();
    const out = [];
    for (let dx = -size; dx <= size; dx++) {
      for (let dz = -size; dz <= size; dz++) {
        const ck = `${Math.floor((dx + size) / cell)},${Math.floor((dz + size) / cell)}`;
        if (!cells.has(ck)) cells.set(ck, pickOne(pal)[0]);
        out.push([x + dx, y, z + dz, cells.get(ck)]);
      }
    }
    // a cor da vez sempre aparece em pelo menos alguns quadrados
    return { out, pal };
  }
  arenaBlocks() {
    return this._floor().out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    return Array.from({ length: n }, (_, i) => [x + 0.5 + Math.cos((i / n) * 6.283) * 3, y + 1, z + 0.5 + Math.sin((i / n) * 6.283) * 3]);
  }
  fallY() {
    return this.A[1] - 4;
  }
  onStart() {
    this.round = 0;
    return this._newRound();
  }
  async _newRound(redraw = true) {
    this.round++;
    const { out, pal } = this._floor();
    this.target = pickOne(pal.filter((c) => out.some((b) => b[3] === c[0])));
    this.current = out;
    if (redraw) await this.setBlocks(out);
    this.phase = 'dance';
    this.phaseT = Math.max(this.cfg.minSeconds, this.cfg.startSeconds - (this.round - 1) * this.cfg.speedUp);
    this.titleAll(this.target[1], `Rodada ${this.round} · ${this.phaseT.toFixed(1)} s`, Math.min(3, this.phaseT));
    this.say(`Rodada ${this.round}: ${this.target[1]}!`);
  }
  onRound(dt) {
    if (!this.phase || this.redrawing) return;
    this.phaseT -= dt;
    if (this.phaseT > 0) return;
    if (this.phase === 'dance') {
      this.phase = 'drop';
      this.phaseT = 3;
      this.setBlocks(this.current.filter((b) => b[3] !== this.target[0]).map(([x, y, z]) => [x, y, z, 'air'])).catch(() => {});
    } else if (this.phase === 'drop') {
      this.redrawing = true;
      this._newRound().finally(() => (this.redrawing = false));
    }
  }
  hudLines() {
    return this.target ? ['', `&7Cor: ${this.target[2]}${this.target[1]}`, `&7Rodada: &f${this.round}`] : [];
  }
}

// ---------------------------------------------------------------------------
// Plataforma que encolhe: a borda some de tempos em tempos e aparecem buracos.
// ---------------------------------------------------------------------------
export class Shrinking extends ArenaGame {
  static info = { label: 'Plataforma que encolhe', icon: '◎', color: '#66ffcc', desc: 'A borda da plataforma some de tempos em tempos.', goal: 'Fique no meio: a plataforma está encolhendo!', mode: 0, kind: 'elimination' };
  static defaults = { radius: 14, shrinkEvery: 5, minRadius: 2, holes: 3 };
  static options = {
    radius: { label: 'Raio inicial', type: 'number', min: 5, max: 30 },
    shrinkEvery: { label: 'Segundos entre cada encolhida', type: 'number', min: 1, max: 30 },
    minRadius: { label: 'Raio mínimo', type: 'number', min: 1, max: 10 },
    holes: { label: 'Buracos novos a cada encolhida', type: 'number', min: 0, max: 20 },
  };
  static blocks = COLORS.map((c) => c[0]);

  arenaBlocks() {
    const [x, y, z] = this.A;
    this.floor = new Map();
    const out = disc([], x, z, y, this.cfg.radius, (dx, dz) => COLORS[Math.floor(Math.sqrt(dx * dx + dz * dz)) % 8][0]);
    for (const b of out) this.floor.set(key(b[0], b[1], b[2]), b);
    return out;
  }
  fallY() {
    return this.A[1] - 4;
  }
  onStart() {
    this.r = this.cfg.radius;
    this.shrinkT = this.cfg.shrinkEvery;
  }
  onRound(dt) {
    this.shrinkT -= dt;
    if (this.shrinkT > 0) return;
    this.shrinkT = this.cfg.shrinkEvery;
    const [x, , z] = this.A;
    const gone = [];
    if (this.r > this.cfg.minRadius) {
      this.r--;
      for (const [k, b] of this.floor) {
        const d = (b[0] - x) ** 2 + (b[2] - z) ** 2;
        if (d > this.r * this.r + this.r) {
          this.floor.delete(k);
          gone.push([b[0], b[1], b[2], 'air']);
        }
      }
    }
    const left = shuffle([...this.floor.keys()]);
    for (const k of left.slice(0, Math.min(this.cfg.holes, Math.max(0, left.length - 4)))) {
      const b = this.floor.get(k);
      this.floor.delete(k);
      gone.push([b[0], b[1], b[2], 'air']);
    }
    if (gone.length) this.setBlocks(gone).catch(() => {});
  }
  hudLines() {
    return [`&7Raio: &f${this.r ?? this.cfg.radius}`];
  }
}

// ---------------------------------------------------------------------------
// Pega-pega: o pegador passa a vez encostando em alguém. Quando o tempo acaba, o pegador sai.
// ---------------------------------------------------------------------------
export class Tag extends ArenaGame {
  static info = { label: 'Pega-pega', icon: '☛', color: '#ff7755', desc: 'Encoste em alguém para passar o "pega". Quem estiver com ele quando o tempo acaba sai.', goal: 'Fuja do pegador! Se for o pegador, encoste em alguém.', mode: 0, kind: 'elimination', minPlayers: 3 };
  static defaults = { size: 14, tagSeconds: 30, touchDistance: 1.8, pillars: 14, roundSeconds: 900, minPlayers: 3 };
  static options = {
    size: { label: 'Metade do lado da arena', type: 'number', min: 6, max: 30 },
    tagSeconds: { label: 'Segundos até o pegador sair', type: 'number', min: 10, max: 120 },
    touchDistance: { label: 'Distância do toque (blocos)', type: 'number', min: 1, max: 4 },
    pillars: { label: 'Obstáculos', type: 'number', min: 0, max: 60 },
  };
  static blocks = ['smooth_stone', 'stone_bricks', 'glass', 'oak_planks', 'hay_bale'];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const s = this.cfg.size;
    const out = rect([], x - s, x + s, z - s, z + s, y, 'smooth_stone');
    for (let h = 1; h <= 3; h++) {
      for (let i = -s - 1; i <= s + 1; i++) out.push([x + i, y + h, z - s - 1, 'glass'], [x + i, y + h, z + s + 1, 'glass'], [x - s - 1, y + h, z + i, 'glass'], [x + s + 1, y + h, z + i, 'glass']);
    }
    for (let i = 0; i < this.cfg.pillars; i++) {
      const px = x - s + 2 + rnd(2 * s - 3);
      const pz = z - s + 2 + rnd(2 * s - 3);
      if (Math.abs(px - x) < 3 && Math.abs(pz - z) < 3) continue;
      const h = 1 + rnd(3);
      const mat = pickOne(['stone_bricks', 'oak_planks', 'hay_bale']);
      for (let k = 1; k <= h; k++) out.push([px, y + k, pz, mat]);
      if (h === 1 && rnd(2)) out.push([px + 1, y + 1, pz, mat]);
    }
    return out;
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    const r = this.cfg.size * 0.7;
    return Array.from({ length: n }, (_, i) => [x + 0.5 + Math.cos((i / n) * 6.283) * r, y + 1, z + 0.5 + Math.sin((i / n) * 6.283) * r]);
  }
  respawnFor() {
    const [x, y, z] = this.A;
    return [x + 0.5, y + 1, z + 0.5];
  }
  onStart() {
    this.its = new Set();
    this.immune = new Map();
    this._pickIts();
  }
  _pickIts() {
    this.its = new Set();
    const n = Math.max(1, Math.floor(this.alive.size / 6));
    for (const k of shuffle([...this.alive]).slice(0, n)) {
      this.its.add(k);
      this.session(k)?.title('Você é o pegador!', 'Encoste em alguém para passar', 3);
    }
    this.tagT = this.cfg.tagSeconds;
    this.say(`Pegador: ${[...this.its].map((k) => this.names.get(k)).join(', ')}! ${this.cfg.tagSeconds} s.`);
  }
  onRound(dt) {
    if (!this.its) return;
    this.tagT -= dt;
    const now = Date.now();
    for (const it of [...this.its]) {
      const a = this.session(it);
      if (!a?.pos || !this.alive.has(it)) {
        this.its.delete(it);
        continue;
      }
      for (const k of this.alive) {
        if (this.its.has(k) || (this.immune.get(k) ?? 0) > now) continue;
        const b = this.session(k);
        if (!b?.pos) continue;
        if (Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) > this.cfg.touchDistance) continue;
        this.its.delete(it);
        this.its.add(k);
        this.immune.set(it, now + 2000);
        b.title('Você é o pegador!', 'Encoste em alguém para passar', 2);
        a.title('Passou!', 'Agora fuja', 1);
        this.say(`${a.name} pegou ${b.name}!`);
        break;
      }
    }
    if (!this.its.size && this.alive.size > 1) this._pickIts();
    if (this.tagT <= 0) {
      for (const k of [...this.its]) {
        const s = this.session(k);
        if (s) this.eliminate(s, 'estava com o pega quando o tempo acabou');
      }
      if (this.state === 'playing' && this.alive.size > 1) this._pickIts();
    }
  }
  hudLines(s) {
    if (!this.its) return [];
    const me = this.its.has(this.k(s));
    return ['', `&7Pegador: &c${[...this.its].map((k) => this.names.get(k)).join(', ')}`, `&7Explode em: &e${Math.max(0, Math.ceil(this.tagT))} s`, me ? '&cVOCÊ É O PEGADOR!' : ''];
  }
}
