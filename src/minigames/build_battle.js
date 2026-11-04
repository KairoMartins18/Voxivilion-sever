// Build Battle: cada jogador recebe um lote e o mesmo tema; quando o tempo acaba, todos visitam os
// lotes um a um e dão nota de 1 a 5 no chat. Vence a maior média.
//
// Estados: waiting -> countdown -> building -> voting -> results -> (limpa os lotes) -> waiting

import { Minigame } from './base.js';

export const THEMES = [
  'Casa na árvore', 'Castelo', 'Navio pirata', 'Foguete', 'Dragão', 'Comida favorita', 'Farol', 'Robô',
  'Vulcão', 'Cidade submarina', 'Instrumento musical', 'Carro', 'Bolo de aniversário', 'Montanha-russa',
  'Tartaruga', 'Templo antigo', 'Disco voador', 'Floresta encantada', 'Cogumelo gigante', 'Relógio',
  'Ilha tropical', 'Trem', 'Moinho de vento', 'Biblioteca', 'Aquário',
];

const DEFAULTS = {
  minPlayers: 2,
  countdownSeconds: 20,
  buildSeconds: 300,
  voteSeconds: 20,
  resultsSeconds: 12,
  themes: THEMES,
  plots: [],
  plotSize: 15,
  floorY: 64,
  plotHeight: 30,
  floorBlock: 'grass',
};

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class BuildBattle extends Minigame {
  static hidden = ['plots'];

  constructor(server, world) {
    super(server, world, DEFAULTS);
    this.state = 'waiting';
    this.timer = 0;
    this.theme = '';
    this.assign = new Map(); // nome minúsculo -> índice do lote
    this.order = []; // lotes com dono, na ordem de visita
    this.voteIndex = -1;
    this.votes = new Map(); // índice do lote -> Map(eleitor -> nota)
    this.hudT = 0;
    this.busy = false; // limpando lotes
    // um reinício no meio da partida deixa construções para trás
    this.busy = true;
    this.ready = this._clean()
      .catch((e) => server.log.error(`Build Battle "${world.id}": limpeza falhou: ${e.message}`))
      .finally(() => (this.busy = false));
  }

  get plots() {
    return this.cfg.plots ?? [];
  }

  _box(i) {
    const p = this.plots[i];
    const n = this.cfg.plotSize;
    return { x0: p.x0, z0: p.z0, x1: p.x0 + n - 1, z1: p.z0 + n - 1, y0: this.cfg.floorY, y1: this.cfg.floorY + this.cfg.plotHeight };
  }

  _plotCenter(i) {
    const b = this._box(i);
    return [(b.x0 + b.x1 + 1) / 2, this.cfg.floorY + 1, (b.z0 + b.z1 + 1) / 2];
  }

  /** De onde os visitantes olham o lote na votação: na beira, um pouco acima. */
  _viewPoint(i) {
    const b = this._box(i);
    return [(b.x0 + b.x1 + 1) / 2, this.cfg.floorY + 6, b.z1 + 4];
  }

  plotOf(s) {
    return this.assign.get(s.name.toLowerCase()) ?? -1;
  }

  // ---------------------------------------------------------------------------
  // Eventos
  // ---------------------------------------------------------------------------

  onJoin(s) {
    if (this.state === 'building' || this.state === 'voting') {
      s.system(`Build Battle em andamento (tema: ${this.theme}). Você assiste e pode votar; a próxima rodada começa logo.`);
    } else {
      s.system(`Bem-vindo ao Build Battle! Precisamos de ${this.cfg.minPlayers} jogadores para começar.`);
    }
    this._hud(s);
  }

  onLeave(s) {
    // o lote fica com o que foi construído (ainda entra na votação)
    s.hud(null);
  }

  canEdit(s, x, y, z) {
    if (this.state !== 'building') return s.isOp && this.state === 'waiting' ? undefined : 'A construção só vale durante a rodada.';
    const i = this.plotOf(s);
    if (i < 0) return 'Você não tem lote nesta rodada.';
    const b = this._box(i);
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1 || y < b.y0 || y > b.y1) return 'Construa só dentro do seu lote.';
    return null;
  }

  onMove(s) {
    if (this.state !== 'building') return;
    const i = this.plotOf(s);
    if (i < 0) return;
    const b = this._box(i);
    const m = 4;
    const [x, , z] = s.pos;
    if (x < b.x0 - m || x > b.x1 + 1 + m || z < b.z0 - m || z > b.z1 + 1 + m) s.teleport(this._plotCenter(i));
  }

  respawnPoint(s) {
    const i = this.plotOf(s);
    if (this.state === 'building' && i >= 0) return this._plotCenter(i);
    if (this.state === 'voting' && this.order[this.voteIndex] !== undefined) return this._viewPoint(this.order[this.voteIndex]);
    return null; // spawn do mundo
  }

  onChat(s, text) {
    if (this.state !== 'voting' || !/^[1-5]$/.test(text.trim())) return false;
    this._vote(s, Number(text.trim()));
    return true;
  }

  onCommand(s, name, args) {
    if (name !== 'vote' && name !== 'nota' && name !== 'votar') return false;
    if (this.state !== 'voting') s.system('Não há votação agora.');
    else if (!/^[1-5]$/.test(args[0] ?? '')) s.system('Use /nota 1 a 5.');
    else this._vote(s, Number(args[0]));
    return true;
  }

  _vote(s, n) {
    const plot = this.order[this.voteIndex];
    if (this.plotOf(s) === plot) return s.system('Você não pode votar no próprio lote.');
    if (!this.votes.has(plot)) this.votes.set(plot, new Map());
    this.votes.get(plot).set(s.name.toLowerCase(), n);
    s.system(`Nota ${n} registrada.`);
  }

  // ---------------------------------------------------------------------------
  // Rodada
  // ---------------------------------------------------------------------------

  tick(dt) {
    if (this.stopped || this.busy) return;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 1;
      for (const s of this.players) this._hud(s);
    }
    const n = this.players.length;
    if (this.state === 'waiting') {
      if (n >= this.cfg.minPlayers && this.plots.length >= 2) this._go('countdown', this.cfg.countdownSeconds);
      return;
    }
    if (this.state === 'countdown' && n < this.cfg.minPlayers) {
      this.say('Faltam jogadores: a contagem parou.');
      this._go('waiting', 0);
      return;
    }
    this.timer -= dt;
    if (this.timer > 0) return;
    if (this.state === 'countdown') this._startBuilding();
    else if (this.state === 'building') this._startVoting();
    else if (this.state === 'voting') this._nextVote();
    else if (this.state === 'results') this._reset();
  }

  _go(state, seconds) {
    this.state = state;
    this.timer = seconds;
  }

  /** Começa já (painel/comando). */
  forceStart() {
    if (this.state === 'waiting' || this.state === 'countdown') this._startBuilding();
  }

  _startBuilding() {
    const builders = this.players.slice(0, this.plots.length);
    if (builders.length < 1) return this._go('waiting', 0);
    this.assign.clear();
    this.votes.clear();
    const themes = this.cfg.themes?.length ? this.cfg.themes : THEMES;
    this.theme = themes[Math.floor(Math.random() * themes.length)];
    builders.forEach((s, i) => {
      this.assign.set(s.name.toLowerCase(), i);
      s.teleport(this._plotCenter(i));
      s.title(this.theme, `Você tem ${fmt(this.cfg.buildSeconds)} para construir`, 4);
    });
    for (const s of this.players.slice(this.plots.length)) s.system('Lotes esgotados: você assiste esta rodada.');
    this.say(`Tema: ${this.theme}! Construam no seu lote.`);
    this._go('building', this.cfg.buildSeconds);
    this.server.log.info(`Build Battle "${this.world.id}": rodada com ${builders.length} jogador(es), tema "${this.theme}"`);
  }

  _startVoting() {
    this.order = [...new Set(this.assign.values())].sort((a, b) => a - b);
    this.voteIndex = -1;
    this.say('Tempo esgotado! Hora de votar: digite de 1 a 5 no chat para cada lote.');
    this.state = 'voting';
    this._nextVote();
  }

  _nextVote() {
    this.voteIndex++;
    if (this.voteIndex >= this.order.length) return this._results();
    const plot = this.order[this.voteIndex];
    for (const s of this.players) {
      s.teleport(this._viewPoint(plot), [0, -0.35]);
      s.title(`Lote ${this.voteIndex + 1} de ${this.order.length}`, 'Dê sua nota: 1 a 5 no chat', 3);
    }
    this._go('voting', this.cfg.voteSeconds);
  }

  _results() {
    const names = new Map([...this.assign].map(([n, i]) => [i, this.server.find(n)?.name ?? n]));
    const scores = this.order.map((plot) => {
      const v = [...(this.votes.get(plot)?.values() ?? [])];
      return { plot, name: names.get(plot), avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0, n: v.length };
    });
    scores.sort((a, b) => b.avg - a.avg || b.n - a.n);
    this.lastResults = { theme: this.theme, scores: scores.map(({ name, avg, n }) => ({ name, avg: +avg.toFixed(2), votes: n })) };
    this.say(`Resultado - tema "${this.theme}":`);
    scores.slice(0, 3).forEach((r, i) => this.say(`${i + 1}º ${r.name}: ${r.avg.toFixed(2)} (${r.n} voto${r.n === 1 ? '' : 's'})`));
    if (scores[0]) {
      this.titleAll(`${scores[0].name} venceu!`, `Média ${scores[0].avg.toFixed(2)}`, 5);
      for (const s of this.players) s.teleport(this._viewPoint(scores[0].plot));
    }
    this.server.log.info(`Build Battle "${this.world.id}": venceu ${scores[0]?.name ?? '-'}`);
    this._go('results', this.cfg.resultsSeconds);
  }

  async _reset() {
    this.busy = true;
    try {
      const spawn = this.world.spawnPoint();
      for (const s of this.players) if (spawn) s.teleport(spawn);
      await this._clean();
      this.assign.clear();
      this.order = [];
      this.theme = '';
      this._go('waiting', 0);
      this.say('Lotes limpos. Próxima rodada assim que houver jogadores suficientes.');
    } finally {
      this.busy = false;
    }
  }

  /** Volta todos os lotes ao chão liso. */
  async _clean() {
    const changes = [];
    for (let i = 0; i < this.plots.length; i++) {
      const b = this._box(i);
      for (const [x, y, z, name] of await this.world.modsInBox(b.x0, b.y0, b.z0, b.x1, b.y1, b.z1)) {
        const want = y === b.y0 ? this.cfg.floorBlock : 'air';
        if (name !== want) changes.push([x, y, z, want]);
      }
      // chão que nunca foi gravado (lote criado à mão no painel)
      if (!(await this.world.getMod(b.x0, b.y0, b.z0))) {
        for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) changes.push([x, b.y0, z, this.cfg.floorBlock]);
      }
    }
    if (changes.length) await this.setBlocks(changes);
  }

  _hud(s) {
    const lines = [];
    const plot = this.plotOf(s);
    switch (this.state) {
      case 'waiting':
        lines.push(`&7Jogadores: &f${this.players.length}&7/${this.cfg.minPlayers}`, '&eAguardando jogadores...');
        break;
      case 'countdown':
        lines.push(`&7Começa em &e${Math.ceil(this.timer)} s`, `&7Jogadores: &f${this.players.length}`);
        break;
      case 'building':
        lines.push('&7Tema', `&d${this.theme}`, '', `&7Tempo: &e${fmt(Math.max(0, this.timer))}`, plot >= 0 ? `&7Seu lote: &a${plot + 1}` : '&7Assistindo');
        break;
      case 'voting':
        lines.push('&7Tema', `&d${this.theme}`, '', `&7Lote &f${this.voteIndex + 1}&7/${this.order.length}`, `&eVote 1-5 &7(${Math.ceil(this.timer)} s)`);
        break;
      case 'results':
        lines.push('&6Resultado!', ...(this.lastResults?.scores.slice(0, 3).map((r, i) => `&f${i + 1}º &a${r.name} &7${r.avg}`) ?? []));
        break;
    }
    s.hud('&bBuild Battle', lines);
  }

  status() {
    return {
      state: this.state,
      theme: this.theme,
      timeLeft: Math.max(0, Math.round(this.timer)),
      plots: this.plots.length,
      builders: [...this.assign.keys()],
      lastResults: this.lastResults ?? null,
    };
  }
}
