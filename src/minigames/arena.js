// Base dos minigames de partida (arena): sala de espera, contagem, partida, resultado, de novo.
//
// Cada jogo só descreve o que é dele:
//   static info     { label, icon, color, desc, mode (0 sobrevivência, 1 criativo), kind, solo }
//                   kind: 'elimination' (último de pé), 'score' (mais pontos no tempo) ou 'race' (chega primeiro)
//   static defaults opções com o valor padrão;  static options: como o painel mostra cada uma
//   static blocks   blocos que o jogo usa (o teste confere contra o jogo)
//   arenaBlocks()   a arena inteira [[x, y, z, nome], ...]; a base apaga o resto da rodada anterior
//   startPoints(n), onStart(), onRound(dt), onPlayerMove(s), canPlay(s, x, y, z, nome),
//   afterPlay(s, x, y, z, nome), onFall(s), respawnFor(s), hudLines(s), progress(key)
//
// O mundo é vazio (preset criado sozinho a partir do catálogo): sala de espera em 0, 64, 0 e a arena
// em cfg.arena (padrão 0, 64, 60). Quem é eliminado assiste de uma plataforma de vidro no alto.

import { Minigame } from './base.js';

export const ARENA_DEFAULTS = {
  minPlayers: 2,
  maxPlayers: 16,
  countdownSeconds: 15,
  roundSeconds: 180,
  resultsSeconds: 8,
  rewardWin: 100,
  rewardPlay: 15,
  arena: [0, 64, 60],
};

/** Opções comuns, do jeito que o painel mostra. */
export const COMMON_OPTIONS = {
  minPlayers: { label: 'Jogadores para começar', type: 'number', min: 1, max: 50, help: 'A contagem começa quando houver esse número de jogadores no mundo.' },
  maxPlayers: { label: 'Máximo por partida', type: 'number', min: 1, max: 50, help: 'Quem chegar depois assiste a partida.' },
  countdownSeconds: { label: 'Contagem (s)', type: 'number', min: 3, max: 300 },
  roundSeconds: { label: 'Duração máxima da partida (s)', type: 'number', min: 20, max: 3600 },
  resultsSeconds: { label: 'Tempo mostrando o resultado (s)', type: 'number', min: 3, max: 60 },
  rewardWin: { label: 'Moedas para o vencedor', type: 'number', min: 0, max: 100000, help: 'O 2º ganha metade e o 3º um quarto.' },
  rewardPlay: { label: 'Moedas por participar', type: 'number', min: 0, max: 100000 },
};

export const COLORS = [
  ['red_concrete', 'VERMELHO', '&c'], ['orange_concrete', 'LARANJA', '&6'], ['yellow_concrete', 'AMARELO', '&e'], ['lime_concrete', 'VERDE', '&a'],
  ['light_blue_concrete', 'AZUL-CLARO', '&b'], ['blue_concrete', 'AZUL', '&9'], ['purple_concrete', 'ROXO', '&5'], ['pink_concrete', 'ROSA', '&d'],
  ['white_concrete', 'BRANCO', '&f'], ['black_concrete', 'PRETO', '&8'],
];

export const key = (x, y, z) => `${x},${y},${z}`;
export const unkey = (k) => k.split(',').map(Number);
export const rnd = (n) => Math.floor(Math.random() * n);
export const pickOne = (a) => a[rnd(a.length)];
export function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export function rect(out, x0, x1, z0, z1, y, name) {
  for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) out.push([x, y, z, name]);
  return out;
}
export function disc(out, cx, cz, y, r, name, r0 = -1) {
  for (let x = -r; x <= r; x++) {
    for (let z = -r; z <= r; z++) {
      const d = x * x + z * z;
      if (d <= r * r + r && d > r0 * r0 + r0) out.push([cx + x, y, cz + z, typeof name === 'function' ? name(x, z) : name]);
    }
  }
  return out;
}
/** Blocos sob os pés (os 4 cantos da caixa do jogador). */
export function underFeet(p) {
  const y = Math.floor(p[1] - 0.05) - (p[1] - Math.floor(p[1]) < 0.05 ? 0 : 0);
  const out = new Map();
  for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) {
    const x = Math.floor(p[0] + dx);
    const z = Math.floor(p[2] + dz);
    out.set(key(x, y, z), [x, y, z]);
  }
  return [...out.values()];
}
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class ArenaGame extends Minigame {
  static info = { label: 'Arena', icon: '◆', color: '#55ccff', desc: '', mode: 0, kind: 'elimination', solo: false };
  static defaults = {};
  static options = {};
  static blocks = [];
  static hidden = ['arena', 'lastBox'];

  constructor(server, world) {
    super(server, world, { ...ARENA_DEFAULTS, ...new.target.defaults });
    this.info = new.target.info;
    this.state = 'waiting';
    this.timer = 0;
    this.elapsed = 0;
    this.participants = []; // nomes minúsculos
    this.alive = new Set();
    this.out = []; // eliminados, em ordem
    this.finished = []; // corrida: quem chegou, em ordem
    this.scores = new Map();
    this.names = new Map(); // minúsculo -> nome
    this.lastResults = null;
    this.hudT = 0;
    this.busy = true;
    this.ready = this.prepare()
      .catch((e) => server.log.error(`${this.info.label} "${world.id}": não montou a arena: ${e.stack ?? e}`))
      .finally(() => (this.busy = false));
  }

  // ---------------------------------------------------------------- geometria
  get A() {
    return this.cfg.arena ?? [0, 64, 60];
  }
  arenaBlocks() {
    return [];
  }
  spectatorPoint() {
    return [this.A[0] + 0.5, this.A[1] + 26, this.A[2] + 0.5];
  }
  startPoints(n) {
    const [x, y, z] = this.A;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / Math.max(1, n)) * Math.PI * 2;
      return [x + 0.5 + Math.cos(a) * 4, y + 1, z + 0.5 + Math.sin(a) * 4];
    });
  }
  /** Abaixo disso, durante a partida, conta como queda (null = só o vazio do mundo). */
  fallY() {
    return null;
  }

  /** Monta a arena: manda só o que mudou e apaga o que sobrou da rodada anterior. */
  async prepare() {
    const list = await this.arenaBlocks();
    const [sx, sy, sz] = this.spectatorPoint().map(Math.floor);
    rect(list, sx - 2, sx + 2, sz - 2, sz + 2, sy - 1, 'glass');
    const want = new Map();
    for (const [x, y, z, n] of list) want.set(key(x, y, z), n);
    let box = null;
    for (const k of want.keys()) {
      const [x, y, z] = unkey(k);
      box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.min(box[2], z), Math.max(box[3], x), Math.max(box[4], y), Math.max(box[5], z)] : [x, y, z, x, y, z];
    }
    const last = this.cfg.lastBox;
    const scan = box && last ? [0, 1, 2].map((i) => Math.min(box[i], last[i])).concat([3, 4, 5].map((i) => Math.max(box[i], last[i]))) : box ?? last;
    const cur = new Map();
    // folga de 3 blocos: o que os jogadores puseram em volta também sai
    if (scan) for (const [x, y, z, n] of await this.world.modsInBox(scan[0] - 3, scan[1] - 3, scan[2] - 3, scan[3] + 3, scan[4] + 6, scan[5] + 3)) cur.set(key(x, y, z), n);
    const out = [];
    for (const [k, n] of want) if ((cur.get(k) ?? 'air') !== n) out.push([...unkey(k), n]);
    for (const [k, n] of cur) if (!want.has(k) && n !== 'air') out.push([...unkey(k), 'air']);
    if (out.length) await this.setBlocks(out);
    if (box) this.cfg.lastBox = box;
  }

  // ---------------------------------------------------------------- jogadores
  k(s) {
    return s.name.toLowerCase();
  }
  isAlive(s) {
    return this.state === 'playing' && this.alive.has(this.k(s));
  }
  playing(s) {
    return this.state === 'playing' && this.participants.includes(this.k(s));
  }
  session(k) {
    const s = this.server.byName.get(k);
    return s && s.world === this.world ? s : null;
  }
  addScore(s, n) {
    const k = this.k(s);
    this.scores.set(k, (this.scores.get(k) ?? 0) + n);
  }

  onJoin(s) {
    if (this.state === 'playing') {
      s.system(`${this.info.label}: partida em andamento. Você assiste do alto; a próxima começa logo.`);
      setTimeout(() => s.world === this.world && this.state === 'playing' && s.teleport(this.spectatorPoint()), 300);
    } else {
      s.system(`${this.info.label}: ${this.info.desc} Precisa de ${this.cfg.minPlayers} jogador(es) para começar.`);
    }
    this._hud(s);
  }

  onLeave(s) {
    const k = this.k(s);
    if (this.alive.delete(k)) {
      this.out.push(k);
      this.say(`${s.name} saiu da partida.`);
      this.checkEnd();
    }
    s.hud(null);
  }

  onMove(s) {
    if (!this.isAlive(s)) return;
    // jogos de criativo onde voar estragaria (ex.: corrida da ponte): bit 0 de "f" = voando
    if (this.info.noFly && s.flags & 1) {
      s.system('Sem voar nesta partida!');
      return s.teleport(this.respawnFor(s) ?? this.spectatorPoint());
    }
    const fy = this.fallY();
    if (fy !== null && s.pos[1] < fy) return this.onFall(s);
    this.onPlayerMove?.(s);
  }

  respawnPoint(s) {
    if (this.state !== 'playing' || !this.participants.includes(this.k(s))) return null;
    if (this.alive.has(this.k(s))) return this.respawnFor(s) ?? this.spectatorPoint();
    return this.spectatorPoint();
  }

  /** Para onde vai quem cai/morre ainda vivo (null = eliminado: plataforma de quem assiste). */
  respawnFor() {
    return null;
  }

  onVoid(s) {
    if (this.isAlive(s)) this.onFall(s);
  }

  /** Caiu: por padrão, eliminado. Jogos de corrida/pontos devolvem a um ponto seguro. */
  onFall(s) {
    const back = this.respawnFor(s);
    if (back) return s.teleport(back);
    this.eliminate(s, 'caiu');
  }

  eliminate(s, why = 'foi eliminado') {
    const k = this.k(s);
    if (!this.alive.delete(k)) return;
    this.out.push(k);
    s.teleport(this.spectatorPoint());
    s.title('Fora!', `Você ${why}. Assista do alto.`, 3);
    this.say(`${s.name} ${why}. Restam ${this.alive.size}.`);
    this.checkEnd();
  }

  /** Corrida: chegou. */
  finish(s) {
    const k = this.k(s);
    if (this.finished.includes(k) || !this.alive.has(k)) return;
    this.finished.push(k);
    const t = this.elapsed;
    this.scores.set(k, t);
    s.title(`${this.finished.length}º lugar!`, `Tempo: ${fmt(t)}`, 3);
    this.say(`${s.name} chegou em ${this.finished.length}º (${fmt(t)})!`);
    this.checkEnd();
  }

  canEdit(s, x, y, z, name) {
    if (this.state !== 'playing') return s.isOp && this.state === 'waiting' ? undefined : 'Espere a partida começar.';
    if (!this.isAlive(s)) return 'Você está assistindo.';
    return this.canPlay(s, x, y, z, name);
  }
  canPlay() {
    return 'Aqui não dá para construir.';
  }
  afterEdit(s, x, y, z, name) {
    if (this.isAlive(s)) this.afterPlay?.(s, x, y, z, name);
  }

  onCommand(s, name) {
    if (['iniciar', 'comecar', 'começar', 'start'].includes(name) && s.isOp) {
      this.forceStart();
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- partida
  tick(dt) {
    if (this.stopped || this.busy) return;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 1;
      for (const s of this.players) this._hud(s);
    }
    const n = this.players.length;
    if (this.state === 'waiting') {
      if (n >= this.cfg.minPlayers) this._go('countdown', this.cfg.countdownSeconds);
      return;
    }
    if (this.state === 'countdown') {
      if (n < this.cfg.minPlayers) {
        this.say('Faltam jogadores: a contagem parou.');
        return this._go('waiting', 0);
      }
      const before = Math.ceil(this.timer);
      this.timer -= dt;
      const now = Math.ceil(this.timer);
      if (now !== before && now <= 5 && now > 0) this.titleAll(String(now), this.info.label, 1);
      if (this.timer <= 0) this.start();
      return;
    }
    if (this.state === 'playing') {
      this.timer -= dt;
      this.elapsed += dt;
      try {
        this.onRound?.(dt);
      } catch (e) {
        this.server.log.error(`${this.info.label} "${this.world.id}": ${e.stack ?? e}`);
      }
      if (this.state === 'playing' && this.timer <= 0) this.end();
      return;
    }
    if (this.state === 'ended') {
      this.timer -= dt;
      if (this.timer <= 0) this.reset();
    }
  }

  _go(state, seconds) {
    this.state = state;
    this.timer = seconds;
  }

  forceStart() {
    if (this.state === 'waiting' || this.state === 'countdown') this.start();
  }

  async start() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.prepare();
      const players = this.players.slice(0, this.cfg.maxPlayers);
      if (!players.length) return this._go('waiting', 0);
      this.participants = players.map((s) => this.k(s));
      this.names = new Map(players.map((s) => [this.k(s), s.name]));
      this.alive = new Set(this.participants);
      this.out = [];
      this.finished = [];
      this.scores = new Map(this.participants.map((k) => [k, 0]));
      this.elapsed = 0;
      const pts = this.startPoints(players.length);
      players.forEach((s, i) => s.teleport(pts[i % pts.length]));
      for (const s of this.players.slice(this.cfg.maxPlayers)) {
        s.teleport(this.spectatorPoint());
        s.system('Partida cheia: você assiste esta.');
      }
      this._go('playing', this.cfg.roundSeconds);
      this.titleAll(this.info.label, this.info.goal ?? this.info.desc, 4);
      await this.onStart?.(players);
      this.server.log.info(`${this.info.label} "${this.world.id}": partida com ${players.length} jogador(es)`);
    } finally {
      this.busy = false;
    }
  }

  /** Confere se a partida acabou (chamado depois de eliminar/chegar/sair). */
  checkEnd() {
    if (this.state !== 'playing') return;
    const kind = this.info.kind;
    const solo = this.participants.length <= 1;
    if (kind === 'elimination' && this.alive.size <= (solo ? 0 : 1)) return this.end();
    if (kind === 'race' && [...this.alive].every((k) => this.finished.includes(k))) return this.end();
    if (kind === 'score' && this.alive.size === 0) return this.end();
  }

  /** Classificação final: [{ key, name, score }]. */
  ranking() {
    const kind = this.info.kind;
    let order;
    if (kind === 'elimination') order = [...this.alive, ...[...this.out].reverse()];
    else if (kind === 'race') {
      const rest = this.participants.filter((k) => !this.finished.includes(k)).sort((a, b) => (this.progress?.(b) ?? 0) - (this.progress?.(a) ?? 0));
      order = [...this.finished, ...rest];
    } else order = [...this.participants].sort((a, b) => (this.scores.get(b) ?? 0) - (this.scores.get(a) ?? 0));
    return order.map((k) => ({ key: k, name: this.names.get(k) ?? k, score: this.scores.get(k) ?? 0 }));
  }

  scoreText(r) {
    if (this.info.kind === 'race') return this.finished.includes(r.key) ? fmt(r.score) : 'não chegou';
    if (this.info.kind === 'score') return `${Math.floor(r.score)} pts`;
    return '';
  }

  end() {
    if (this.state !== 'playing') return;
    this.onEnd?.();
    const rank = this.ranking();
    this.lastResults = { at: new Date().toISOString(), ranking: rank.map((r) => ({ name: r.name, score: Math.floor(r.score * 100) / 100, text: this.scoreText(r) })) };
    this.say(`Fim de ${this.info.label}!`);
    rank.slice(0, 3).forEach((r, i) => this.say(`${i + 1}º ${r.name} ${this.scoreText(r)}`.trim()));
    const win = rank[0];
    const hasWinner = win && (this.info.kind !== 'score' || win.score > 0) && (this.info.kind !== 'race' || this.finished.length > 0);
    this.titleAll(hasWinner ? `${win.name} venceu!` : 'Ninguém venceu', this.info.label, 5);
    const eco = this.server.economy;
    rank.forEach((r, i) => {
      const s = this.session(r.key);
      if (!s) return;
      const prize = hasWinner && i < 3 ? Math.round(this.cfg.rewardWin / 2 ** i) : 0;
      const total = prize + (this.cfg.rewardPlay | 0);
      if (total > 0) eco?.add(s, total, i < 3 && prize ? `${i + 1}º lugar em ${this.info.label}` : this.info.label);
      if (i === 0 && hasWinner && eco) {
        const st = eco.profile(s.record).stats;
        st.wins = (st.wins ?? 0) + 1;
      }
    });
    this.server.log.info(`${this.info.label} "${this.world.id}": venceu ${hasWinner ? win.name : '-'}`);
    this.server.music?.jingle(this.world, hasWinner ? 'vitoria' : 'fim');
    this._go('ended', this.cfg.resultsSeconds);
  }

  async reset() {
    this.busy = true;
    try {
      const spawn = this.world.spawnPoint();
      for (const s of this.players) if (spawn) s.teleport(spawn);
      this.participants = [];
      this.alive = new Set();
      this._go('waiting', 0);
      await this.prepare();
      this.say('Arena pronta: a próxima partida começa quando houver jogadores suficientes.');
    } finally {
      this.busy = false;
    }
  }

  // ---------------------------------------------------------------- placar
  _hud(s) {
    const lines = [];
    switch (this.state) {
      case 'waiting':
        lines.push(`&7Jogadores: &f${this.players.length}&7/${this.cfg.minPlayers}`, '&eAguardando jogadores...', '', `&7${this.info.goal ?? ''}`);
        break;
      case 'countdown':
        lines.push(`&7Começa em &e${Math.ceil(this.timer)} s`, `&7Jogadores: &f${this.players.length}`);
        break;
      case 'playing':
        lines.push(`&7Tempo: &e${fmt(Math.max(0, this.timer))}`);
        if (this.info.kind === 'elimination') lines.push(`&7Vivos: &a${this.alive.size}&7/${this.participants.length}`);
        if (this.info.kind === 'score') {
          lines.push(`&7Seus pontos: &6${Math.floor(this.scores.get(this.k(s)) ?? 0)}`, '');
          for (const r of this.ranking().slice(0, 3)) lines.push(`&f${r.name} &7${Math.floor(r.score)}`);
        }
        if (this.info.kind === 'race') lines.push(`&7Chegaram: &a${this.finished.length}&7/${this.participants.length}`);
        if (!this.playing(s)) lines.push('', '&7Assistindo');
        lines.push(...(this.hudLines?.(s) ?? []));
        break;
      case 'ended':
        lines.push('&6Resultado!', ...(this.lastResults?.ranking.slice(0, 3).map((r, i) => `&f${i + 1}º &a${r.name} &7${r.text}`) ?? []));
        break;
    }
    s.hud(`&b${this.info.label}`, lines);
  }

  status() {
    return {
      state: this.state,
      timeLeft: Math.max(0, Math.round(this.timer)),
      players: this.players.map((s) => s.name),
      alive: [...this.alive].map((k) => this.names.get(k) ?? k),
      ranking: this.state === 'playing' ? this.ranking().slice(0, 10).map((r) => ({ name: r.name, text: this.scoreText(r) })) : [],
      lastResults: this.lastResults,
    };
  }
}
