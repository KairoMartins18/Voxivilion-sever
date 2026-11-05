// Minigames de pontos: quem faz mais pontos até o tempo acabar vence.

import { ArenaGame, COLORS, key, pickOne, rect, rnd, shuffle } from './arena.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Chão quadrado com cerca de vidro e alguns obstáculos. */
function court(out, [x, y, z], s, floor, wall = 'glass', h = 2) {
  rect(out, x - s, x + s, z - s, z + s, y, floor);
  for (let k = 1; k <= h; k++) {
    for (let i = -s - 1; i <= s + 1; i++) out.push([x + i, y + k, z - s - 1, wall], [x + i, y + k, z + s + 1, wall], [x - s - 1, y + k, z + i, wall], [x + s + 1, y + k, z + i, wall]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rei da colina: fique na zona dourada (que muda de lugar). Sozinho nela, você pontua.
// ---------------------------------------------------------------------------
export class KingOfTheHill extends ArenaGame {
  static info = { label: 'Rei da colina', icon: '♛', color: '#ffd700', desc: 'Fique na zona dourada, que muda de lugar. Só pontua quem está sozinho nela.', goal: 'Fique sozinho na zona dourada!', mode: 0, kind: 'score' };
  static defaults = { size: 14, zone: 2, moveSeconds: 20, obstacles: 12, roundSeconds: 150 };
  static options = {
    size: { label: 'Metade do lado da arena', type: 'number', min: 6, max: 30 },
    zone: { label: 'Metade do lado da zona', type: 'number', min: 1, max: 6, help: '2 = zona de 5 × 5.' },
    moveSeconds: { label: 'A zona muda a cada (s)', type: 'number', min: 5, max: 120 },
    obstacles: { label: 'Obstáculos', type: 'number', min: 0, max: 50 },
  };
  static blocks = ['smooth_stone', 'gold_block', 'stone_bricks', 'glass', 'sea_lantern'];

  arenaBlocks() {
    const out = court([], this.A, this.cfg.size, 'smooth_stone');
    const [x, y, z] = this.A;
    const s = this.cfg.size;
    this.blocked = new Set();
    for (let i = 0; i < this.cfg.obstacles; i++) {
      const px = x - s + 1 + rnd(2 * s - 1);
      const pz = z - s + 1 + rnd(2 * s - 1);
      const h = 1 + rnd(2);
      for (let k = 1; k <= h; k++) out.push([px, y + k, pz, 'stone_bricks']);
      this.blocked.add(`${px},${pz}`);
    }
    return out;
  }
  onStart() {
    this.moveT = 0;
    this.zoneAt = null;
  }
  async _moveZone() {
    const [x, y, z] = this.A;
    const { size: s, zone: r } = this.cfg;
    const out = [];
    if (this.zoneAt) rect(out, this.zoneAt[0] - r, this.zoneAt[0] + r, this.zoneAt[1] - r, this.zoneAt[1] + r, y, 'smooth_stone');
    let zx;
    let zz;
    for (let tries = 0; tries < 30; tries++) {
      zx = x - s + r + rnd(2 * (s - r) + 1);
      zz = z - s + r + rnd(2 * (s - r) + 1);
      if (!this.zoneAt || Math.hypot(zx - this.zoneAt[0], zz - this.zoneAt[1]) > s / 2) break;
    }
    this.zoneAt = [zx, zz];
    rect(out, zx - r, zx + r, zz - r, zz + r, y, 'gold_block');
    out.push([zx - r, y, zz - r, 'sea_lantern'], [zx + r, y, zz + r, 'sea_lantern']);
    await this.setBlocks(out);
    this.say('A zona mudou de lugar!');
  }
  onRound(dt) {
    this.moveT -= dt;
    if (this.moveT <= 0) {
      this.moveT = this.cfg.moveSeconds;
      this._moveZone().catch(() => {});
    }
    if (!this.zoneAt) return;
    const r = this.cfg.zone;
    const inside = [...this.alive].map((k) => this.session(k)).filter((s) => s?.pos && Math.abs(s.pos[0] - (this.zoneAt[0] + 0.5)) <= r + 0.5 && Math.abs(s.pos[2] - (this.zoneAt[1] + 0.5)) <= r + 0.5 && s.pos[1] < this.A[1] + 3);
    if (inside.length === 1) this.addScore(inside[0], dt);
    this.contested = inside.length > 1;
  }
  hudLines() {
    return this.contested ? ['', '&cZona disputada!'] : [];
  }
}

// ---------------------------------------------------------------------------
// Caça ao ouro: blocos de ouro, diamante e esmeralda aparecem pela arena. Quebre para pontuar.
// ---------------------------------------------------------------------------
const TREASURE = [['gold_block', 1, 70], ['diamond_block', 3, 22], ['emerald_block', 5, 8]];

export class GoldRush extends ArenaGame {
  static info = { label: 'Caça ao ouro', icon: '✦', color: '#ffcc00', desc: 'Tesouros aparecem pela arena: ouro vale 1, diamante 3, esmeralda 5.', goal: 'Quebre os tesouros que aparecem!', mode: 0, kind: 'score', solo: true };
  static defaults = { size: 15, spawnEvery: 1.5, maxTreasures: 14, trees: 8, roundSeconds: 120, minPlayers: 1 };
  static options = {
    size: { label: 'Metade do lado da arena', type: 'number', min: 6, max: 30 },
    spawnEvery: { label: 'Um tesouro novo a cada (s)', type: 'number', min: 0.2, max: 20 },
    maxTreasures: { label: 'Máximo de tesouros ao mesmo tempo', type: 'number', min: 1, max: 100 },
    trees: { label: 'Árvores (obstáculos)', type: 'number', min: 0, max: 40 },
  };
  static blocks = ['grass', 'glass', 'oak_log', 'oak_leaves', 'gold_block', 'diamond_block', 'emerald_block'];

  arenaBlocks() {
    const out = court([], this.A, this.cfg.size, 'grass');
    const [x, y, z] = this.A;
    const s = this.cfg.size;
    this.blocked = new Set();
    for (let i = 0; i < this.cfg.trees; i++) {
      const tx = x - s + 2 + rnd(2 * s - 3);
      const tz = z - s + 2 + rnd(2 * s - 3);
      for (let k = 1; k <= 3; k++) out.push([tx, y + k, tz, 'oak_log']);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const k of [3, 4]) if (dx || dz || k === 4) out.push([tx + dx, y + k, tz + dz, 'oak_leaves']);
      this.blocked.add(`${tx},${tz}`);
    }
    this.treasure = new Map();
    return out;
  }
  onStart() {
    this.spawnT = 0;
  }
  onRound(dt) {
    this.spawnT -= dt;
    if (this.spawnT > 0 || this.treasure.size >= this.cfg.maxTreasures) return;
    this.spawnT = this.cfg.spawnEvery;
    const [x, y, z] = this.A;
    const s = this.cfg.size;
    for (let tries = 0; tries < 10; tries++) {
      const tx = x - s + rnd(2 * s + 1);
      const tz = z - s + rnd(2 * s + 1);
      const k = key(tx, y + 1, tz);
      if (this.blocked.has(`${tx},${tz}`) || this.treasure.has(k)) continue;
      let r = rnd(100);
      const t = TREASURE.find(([, , w]) => (r -= w) < 0) ?? TREASURE[0];
      this.treasure.set(k, t);
      this.setBlocks([[tx, y + 1, tz, t[0]]]).catch(() => {});
      return;
    }
  }
  canPlay(s, x, y, z, name) {
    return name === 'air' && this.treasure.has(key(x, y, z)) ? null : 'Só os tesouros podem ser quebrados.';
  }
  afterPlay(s, x, y, z, name) {
    const k = key(x, y, z);
    const t = this.treasure.get(k);
    if (name !== 'air' || !t) return;
    this.treasure.delete(k);
    this.addScore(s, t[1]);
    s.title(`+${t[1]}`, '', 0.8);
  }
}

// ---------------------------------------------------------------------------
// Mineração relâmpago: um cubo de pedra cheio de minérios. Cada minério vale pontos.
// ---------------------------------------------------------------------------
const ORES = [['stone', 0, 640], ['coal_ore', 1, 100], ['copper_ore', 1, 60], ['iron_ore', 2, 70], ['redstone_ore', 2, 40], ['lapis_ore', 3, 30], ['gold_ore', 3, 30], ['diamond_ore', 6, 15], ['emerald_ore', 8, 8]];

export class MiningRush extends ArenaGame {
  static info = { label: 'Mineração relâmpago', icon: '⛏', color: '#88ccff', desc: 'Um cubo de pedra cheio de minérios: carvão 1, ferro 2, ouro 3, diamante 6, esmeralda 8 pontos.', goal: 'Cave e junte os minérios mais valiosos!', mode: 1, kind: 'score', solo: true };
  static defaults = { size: 8, depth: 6, roundSeconds: 120, minPlayers: 1 };
  static options = {
    size: { label: 'Metade do lado do cubo', type: 'number', min: 3, max: 20 },
    depth: { label: 'Profundidade do cubo', type: 'number', min: 2, max: 20 },
  };
  static blocks = ['bedrock', 'glass', ...ORES.map((o) => o[0])];

  arenaBlocks() {
    const [x, y, z] = this.A;
    const { size: s, depth: d } = this.cfg;
    const total = ORES.reduce((a, o) => a + o[2], 0);
    const out = [];
    this.ore = new Map();
    for (let dy = 0; dy < d; dy++) for (let dx = -s; dx <= s; dx++) for (let dz = -s; dz <= s; dz++) {
      let r = rnd(total);
      const o = ORES.find(([, , w]) => (r -= w) < 0) ?? ORES[0];
      out.push([x + dx, y - dy, z + dz, o[0]]);
      this.ore.set(key(x + dx, y - dy, z + dz), o);
    }
    rect(out, x - s - 1, x + s + 1, z - s - 1, z + s + 1, y - d, 'bedrock');
    for (let dy = 1 - d; dy <= 1; dy++) {
      for (let i = -s - 1; i <= s + 1; i++) out.push([x + i, y + dy, z - s - 1, 'glass'], [x + i, y + dy, z + s + 1, 'glass'], [x - s - 1, y + dy, z + i, 'glass'], [x + s + 1, y + dy, z + i, 'glass']);
    }
    return out;
  }
  canPlay(s, x, y, z, name) {
    return name === 'air' && this.ore.has(key(x, y, z)) ? null : 'Só dá para cavar o cubo.';
  }
  afterPlay(s, x, y, z, name) {
    const k = key(x, y, z);
    const o = this.ore.get(k);
    if (name !== 'air' || !o) return;
    this.ore.delete(k);
    if (o[1] > 0) {
      this.addScore(s, o[1]);
      if (o[1] >= 6) s.title(`+${o[1]}`, o[0] === 'emerald_ore' ? 'Esmeralda!' : 'Diamante!', 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Construção rápida: copie o modelo no seu lote. Quem termina primeiro pontua mais.
// ---------------------------------------------------------------------------
const BUILD_PALETTE = ['red_concrete', 'yellow_concrete', 'lime_concrete', 'blue_concrete', 'white_concrete', 'black_concrete'];

export class SpeedBuild extends ArenaGame {
  static info = { label: 'Construção rápida', icon: '⚒', color: '#ff9944', desc: 'Copie o modelo colorido no seu lote. Quem acerta primeiro faz mais pontos; várias rodadas.', goal: 'Copie o modelo no seu lote o mais rápido possível!', mode: 1, kind: 'score', solo: true };
  static defaults = { rounds: 5, buildSeconds: 45, blocksPerModel: 9, roundSeconds: 1200, minPlayers: 1 };
  static options = {
    rounds: { label: 'Rodadas', type: 'number', min: 1, max: 20 },
    buildSeconds: { label: 'Tempo por rodada (s)', type: 'number', min: 10, max: 300 },
    blocksPerModel: { label: 'Blocos no modelo', type: 'number', min: 2, max: 25, help: 'O lote é 5 × 5.' },
  };
  static blocks = ['smooth_stone', 'gray_concrete', 'quartz_block', ...BUILD_PALETTE];

  _plot(i) {
    const [x, , z] = this.A;
    const n = this.cfg.maxPlayers;
    return { x0: x - Math.floor((n * 8) / 2) + i * 8, z0: z };
  }
  arenaBlocks() {
    const y = this.A[1];
    const out = [];
    for (let i = 0; i < this.cfg.maxPlayers; i++) {
      const { x0, z0 } = this._plot(i);
      rect(out, x0 - 1, x0 + 5, z0 - 1, z0 + 5, y, 'gray_concrete');
      rect(out, x0, x0 + 4, z0, z0 + 4, y, 'quartz_block');
      rect(out, x0 - 1, x0 + 5, z0 + 6, z0 + 7, y, 'smooth_stone');
      rect(out, x0 - 1, x0 + 5, z0 + 8, z0 + 14, y, 'gray_concrete');
    }
    return out;
  }
  startPoints(n) {
    return Array.from({ length: n }, (_, i) => {
      const { x0, z0 } = this._plot(i);
      return [x0 + 2.5, this.A[1] + 1, z0 + 7];
    });
  }
  onStart() {
    this.round = 0;
    this.plotOf = new Map(this.participants.map((k, i) => [k, i]));
    return this._nextRound();
  }
  async _nextRound() {
    if (this.state !== 'playing') return;
    this.round++;
    if (this.round > this.cfg.rounds) return this.end();
    const cells = shuffle([...Array(25).keys()]).slice(0, clamp(this.cfg.blocksPerModel | 0, 1, 25));
    this.model = new Map(cells.map((c) => [c, pickOne(BUILD_PALETTE)]));
    this.built = new Map(this.participants.map((k) => [k, new Map()]));
    this.done = [];
    const y = this.A[1];
    const out = [];
    for (let i = 0; i < this.cfg.maxPlayers; i++) {
      const { x0, z0 } = this._plot(i);
      for (let c = 0; c < 25; c++) {
        out.push([x0 + (c % 5), y + 1, z0 + Math.floor(c / 5), 'air']);
        out.push([x0 + (c % 5), y + 1, z0 + 9 + Math.floor(c / 5), this.model.get(c) ?? 'air']);
      }
    }
    await this.setBlocks(out);
    this.buildT = this.cfg.buildSeconds;
    this.titleAll(`Rodada ${this.round}`, 'Copie o modelo no seu lote', 3);
  }
  _cell(s, x, y, z) {
    const i = this.plotOf?.get(this.k(s));
    if (i === undefined || y !== this.A[1] + 1) return -1;
    const { x0, z0 } = this._plot(i);
    if (x < x0 || x > x0 + 4 || z < z0 || z > z0 + 4) return -1;
    return (x - x0) + (z - z0) * 5;
  }
  canPlay(s, x, y, z) {
    if (this.buildT <= 0 || this.done?.includes(this.k(s))) return 'Espere a próxima rodada.';
    return this._cell(s, x, y, z) >= 0 ? null : 'Construa só no seu lote (a camada logo acima do piso).';
  }
  afterPlay(s, x, y, z, name) {
    const c = this._cell(s, x, y, z);
    const mine = this.built?.get(this.k(s));
    if (c < 0 || !mine) return;
    if (name === 'air') mine.delete(c);
    else mine.set(c, name);
    if (mine.size !== this.model.size || [...this.model].some(([cc, b]) => mine.get(cc) !== b)) return;
    this.done.push(this.k(s));
    const pts = Math.max(1, 6 - this.done.length);
    this.addScore(s, pts);
    s.title('Perfeito!', `+${pts} pontos`, 2);
    this.say(`${s.name} copiou o modelo (${this.done.length}º, +${pts})!`);
    if (this.done.length >= this.alive.size) this.buildT = 0;
  }
  onRound(dt) {
    if (this.buildT === undefined || this.busyRound) return;
    this.buildT -= dt;
    if (this.buildT > 0) return;
    this.busyRound = true;
    setTimeout(() => {
      this._nextRound().finally(() => (this.busyRound = false));
    }, 2000);
    this.buildT = Infinity;
  }
  hudLines() {
    return this.round ? ['', `&7Rodada: &f${this.round}&7/${this.cfg.rounds}`, Number.isFinite(this.buildT) ? `&7Tempo: &e${Math.max(0, Math.ceil(this.buildT))} s` : ''] : [];
  }
}

// ---------------------------------------------------------------------------
// Quiz: pergunta no chat; corra para a plataforma da cor da resposta certa.
// ---------------------------------------------------------------------------
export const QUESTIONS = [
  'Qual é o maior planeta do Sistema Solar? | Júpiter | Saturno | Terra | Netuno',
  'Quantos lados tem um hexágono? | 6 | 5 | 8 | 7',
  'Qual é a capital do Brasil? | Brasília | Rio de Janeiro | São Paulo | Salvador',
  'Quanto é 7 × 8? | 56 | 54 | 64 | 48',
  'Qual animal é conhecido como o rei da selva? | Leão | Tigre | Elefante | Girafa',
  'Qual é o oceano mais extenso? | Pacífico | Atlântico | Índico | Ártico',
  'Quantos minutos tem uma hora? | 60 | 100 | 30 | 90',
  'Qual cor surge da mistura de azul e amarelo? | Verde | Roxo | Laranja | Marrom',
  'Quantas patas tem uma aranha? | 8 | 6 | 10 | 4',
  'Qual é o estado físico da água no gelo? | Sólido | Líquido | Gasoso | Plasma',
  'Em que continente fica o Egito? | África | Ásia | Europa | Oceania',
  'Quantos dias tem um ano bissexto? | 366 | 365 | 364 | 360',
  'Qual é o menor número primo? | 2 | 1 | 3 | 0',
  'Qual planeta é conhecido como planeta vermelho? | Marte | Vênus | Mercúrio | Júpiter',
  'Qual é o maior mamífero do mundo? | Baleia-azul | Elefante | Girafa | Tubarão-baleia',
  'Quantos jogadores um time de futebol tem em campo? | 11 | 10 | 9 | 12',
  'Qual gás as plantas absorvem do ar? | Gás carbônico | Oxigênio | Hidrogênio | Hélio',
  'Qual é a raiz quadrada de 81? | 9 | 8 | 7 | 18',
  'Quem pintou a Mona Lisa? | Leonardo da Vinci | Michelangelo | Van Gogh | Picasso',
  'Qual é o idioma oficial do Brasil? | Português | Espanhol | Inglês | Tupi',
  'Quantas cores tem o arco-íris? | 7 | 6 | 5 | 8',
  'Qual é o metal que fica líquido em temperatura ambiente? | Mercúrio | Ferro | Ouro | Prata',
  'Qual é o maior deserto quente do mundo? | Saara | Atacama | Gobi | Kalahari',
  'Quanto é 15 + 27? | 42 | 32 | 41 | 52',
  'Qual o símbolo químico do ouro? | Au | Ag | Ou | Go',
];
const QUIZ_PADS = [['red_concrete', 'Vermelho', '&c', -1, -1], ['blue_concrete', 'Azul', '&9', 1, -1], ['lime_concrete', 'Verde', '&a', -1, 1], ['yellow_concrete', 'Amarelo', '&e', 1, 1]];

export class Quiz extends ArenaGame {
  static info = { label: 'Quiz', icon: '?', color: '#cc88ff', desc: 'A pergunta aparece no chat: corra para a plataforma da cor da resposta certa.', goal: 'Corra para a cor da resposta certa!', mode: 0, kind: 'score', solo: true };
  static defaults = { questions: 8, answerSeconds: 12, list: QUESTIONS, roundSeconds: 900, minPlayers: 1 };
  static options = {
    questions: { label: 'Perguntas por partida', type: 'number', min: 1, max: 50 },
    answerSeconds: { label: 'Tempo para responder (s)', type: 'number', min: 4, max: 60 },
    list: { label: 'Perguntas', type: 'list', help: 'Uma por linha: pergunta | resposta certa | errada | errada | errada' },
  };
  static blocks = ['quartz_block', 'glowstone', ...QUIZ_PADS.map((p) => p[0])];

  _pad(p) {
    const [x, , z] = this.A;
    return { x0: x + (p[3] < 0 ? -8 : 2), z0: z + (p[4] < 0 ? -8 : 2) };
  }
  _pads(blank = null) {
    const y = this.A[1];
    const out = [];
    for (const p of QUIZ_PADS) {
      const { x0, z0 } = this._pad(p);
      rect(out, x0, x0 + 6, z0, z0 + 6, y, blank && blank !== p[0] ? 'air' : p[0]);
    }
    return out;
  }
  arenaBlocks() {
    const [x, y, z] = this.A;
    const out = rect([], x - 1, x + 1, z - 8, z + 8, y, 'quartz_block');
    rect(out, x - 8, x + 8, z - 1, z + 1, y, 'quartz_block');
    out.push([x, y, z, 'glowstone']);
    return out.concat(this._pads());
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    return Array.from({ length: n }, (_, i) => [x + 0.5 + ((i % 3) - 1), y + 1, z + 0.5 + (Math.floor(i / 3) % 3) - 1]);
  }
  fallY() {
    return this.A[1] - 6;
  }
  respawnFor() {
    const [x, y, z] = this.A;
    return [x + 0.5, y + 1, z + 0.5];
  }
  onStart() {
    const all = (this.cfg.list?.length ? this.cfg.list : QUESTIONS).map((l) => String(l).split('|').map((t) => t.trim())).filter((q) => q.length >= 3 && q.every(Boolean));
    this.deck = shuffle(all).slice(0, this.cfg.questions);
    this.qi = -1;
    this._ask();
  }
  _ask() {
    this.qi++;
    if (this.qi >= this.deck.length) return this.end();
    const [q, right, ...wrong] = this.deck[this.qi];
    const answers = shuffle([right, ...wrong.slice(0, 3)]);
    this.right = QUIZ_PADS[answers.indexOf(right)];
    this.answers = answers.map((a, i) => [QUIZ_PADS[i], a]);
    this.phase = 'ask';
    this.phaseT = this.cfg.answerSeconds;
    this.titleAll(`Pergunta ${this.qi + 1}`, q, 3);
    this.say(`Pergunta ${this.qi + 1}: ${q}`);
    for (const [p, a] of this.answers) this.say(`  ${p[1]}: ${a}`);
  }
  _padAt(pos) {
    for (const p of QUIZ_PADS) {
      const { x0, z0 } = this._pad(p);
      if (pos[0] >= x0 && pos[0] < x0 + 7 && pos[2] >= z0 && pos[2] < z0 + 7) return p;
    }
    return null;
  }
  onRound(dt) {
    if (!this.phase || this.waiting) return;
    this.phaseT -= dt;
    if (this.phaseT > 0) return;
    if (this.phase === 'ask') {
      const hits = [];
      for (const k of this.alive) {
        const s = this.session(k);
        if (s?.pos && this._padAt(s.pos) === this.right) {
          this.addScore(s, 1);
          hits.push(s.name);
        }
      }
      this.say(`Resposta: ${this.right[1]} (${this.answers.find(([p]) => p === this.right)[1]}). Acertaram: ${hits.join(', ') || 'ninguém'}.`);
      this.titleAll(this.right[1], this.answers.find(([p]) => p === this.right)[1], 2);
      this.phase = 'reveal';
      this.phaseT = 3;
      this.setBlocks(this._pads(this.right[0])).catch(() => {});
    } else {
      this.waiting = true;
      this.setBlocks(this._pads())
        .catch(() => {})
        .finally(() => {
          this.waiting = false;
          if (this.state === 'playing') this._ask();
        });
    }
  }
  hudLines() {
    if (!this.answers || this.phase !== 'ask') return [];
    return ['', `&7Pergunta &f${this.qi + 1}&7/${this.deck.length} &e${Math.max(0, Math.ceil(this.phaseT))} s`, ...this.answers.map(([p, a]) => `${p[2]}■ &f${String(a).slice(0, 22)}`)];
  }
}
