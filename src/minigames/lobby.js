// Lobby grande: as zonas das lojinhas/quiosques abrem os menus do servidor, o parkour tem tempo,
// checkpoints e recorde, e o placar mostra moedas e patente. O mundo é protegido (só ops editam).

import { Minigame } from './base.js';

const DEFAULTS = {
  zones: [], // [{ min, max, menu, label }]
  parkour: null, // { start: [x,y,z], checkpoints: [[x,y,z]...], end: [x,y,z] }
  parkourReward: 200, // primeira vez
  parkourRepeat: 10, // depois (no máximo uma vez por minuto)
};

const inBox = (p, b) => p[0] >= b.min[0] && p[0] <= b.max[0] + 1 && p[1] >= b.min[1] && p[1] <= b.max[1] + 1 && p[2] >= b.min[2] && p[2] <= b.max[2] + 1;
/** Em pé em cima do bloco (ou da placa 3x3 com r = 1). */
const onPad = (p, b, r = 0) => Math.abs(p[0] - (b[0] + 0.5)) <= r + 0.8 && Math.abs(p[2] - (b[2] + 0.5)) <= r + 0.8 && p[1] >= b[1] + 0.5 && p[1] <= b[1] + 2.2;
const fmt = (ms) => `${(ms / 1000).toFixed(2)} s`;

export class Lobby extends Minigame {
  static hidden = ['zones', 'parkour'];

  constructor(server, world) {
    super(server, world, DEFAULTS);
    this.runs = new Map(); // nome -> { t0, cp, lastStep }
    this.zoneOf = new Map(); // nome -> índice da zona onde está
    this.hudT = 0;
  }

  onJoin(s) {
    const eco = this.server.economy;
    if (eco.profile(s.record).daily !== new Date().toISOString().slice(0, 10)) {
      s.system('Seu bônus diário está esperando: quiosque verde perto do spawn, ou /diario.');
    }
    this.drawHud(s);
  }

  onLeave(s) {
    const k = s.name.toLowerCase();
    this.runs.delete(k);
    this.zoneOf.delete(k);
    s.hud(null);
  }

  onMove(s) {
    const k = s.name.toLowerCase();
    // lojinhas e quiosques: abre ao entrar na zona (de novo só depois de sair)
    const zi = this.cfg.zones.findIndex((z) => inBox(s.pos, z));
    if (zi !== (this.zoneOf.get(k) ?? -1)) {
      this.zoneOf.set(k, zi);
      if (zi >= 0) {
        const z = this.cfg.zones[zi];
        if (z.menu === 'daily') {
          this.server.economy.daily(s);
        } else this.server.economy.open(s, z.menu);
      }
    }
    this._parkour(s, k);
  }

  _parkour(s, k) {
    const pk = this.cfg.parkour;
    if (!pk) return;
    const p = s.pos;
    const run = this.runs.get(k);
    if (onPad(p, pk.start, 1)) {
      // em cima da largada o tempo fica zerado; começa a contar quando sair dela
      if (!run) s.title('Parkour', 'Chegue no diamante! Caiu? Volta ao checkpoint', 2.5);
      this.runs.set(k, { t0: Date.now(), cp: 0 });
      return;
    }
    if (!run) return;
    pk.checkpoints.forEach((c, i) => {
      if (run.cp < i + 1 && onPad(p, c)) {
        run.cp = i + 1;
        s.title('', `Checkpoint ${i + 1} · ${fmt(Date.now() - run.t0)}`, 1.5);
      }
    });
    if (onPad(p, pk.end, 1)) {
      const ms = Date.now() - run.t0;
      this.runs.delete(k);
      this._finish(s, ms);
      return;
    }
    // caiu: abaixo do último ponto seguro
    const safe = run.cp ? pk.checkpoints[run.cp - 1] : pk.start;
    if (p[1] < safe[1] - 2.5 && p[1] < pk.start[1] + 0.5) this._back(s, run);
  }

  _back(s, run) {
    const pk = this.cfg.parkour;
    const c = run.cp ? pk.checkpoints[run.cp - 1] : pk.start;
    s.teleport([c[0] + 0.5, c[1] + 1, c[2] + 0.5]);
  }

  _finish(s, ms) {
    const eco = this.server.economy;
    const st = eco.profile(s.record).stats;
    const first = !st.parkour;
    const record = !st.parkourBest || ms < st.parkourBest;
    st.parkour = (st.parkour ?? 0) + 1;
    if (record) st.parkourBest = ms;
    s.title('Parkour completo!', `${fmt(ms)}${record && !first ? ' · novo recorde!' : ''}`, 4);
    this.say(`${s.name} terminou o parkour em ${fmt(ms)}${record && !first ? ' (recorde pessoal)' : ''}!`);
    if (first) {
      eco.add(s, this.cfg.parkourReward, 'primeiro parkour');
      eco.unlock(s, 'parkour');
    } else if (Date.now() - (s.lastParkourPrize ?? 0) > 60_000) {
      s.lastParkourPrize = Date.now();
      eco.add(s, this.cfg.parkourRepeat, 'parkour');
    }
    const pk = this.cfg.parkour;
    setTimeout(() => {
      if (s.world === this.world && s.playing) s.teleport([pk.start[0] + 2.5, pk.start[1] + 1, pk.start[2] + 0.5]);
    }, 2500);
  }

  /** Caiu no vazio durante o parkour: volta ao checkpoint em vez do spawn. */
  respawnPoint(s) {
    const run = this.runs.get(s.name.toLowerCase());
    if (!run) return null;
    const pk = this.cfg.parkour;
    const c = run.cp ? pk.checkpoints[run.cp - 1] : pk.start;
    return [c[0] + 0.5, c[1] + 1, c[2] + 0.5];
  }

  onCommand(s, name) {
    if (name !== 'parkour') return false;
    const pk = this.cfg.parkour;
    if (!pk) return s.system('Este lobby não tem parkour.'), true;
    this.runs.delete(s.name.toLowerCase());
    s.teleport([pk.start[0] + 0.5, pk.start[1] + 1, pk.start[2] + 0.5]);
    return true;
  }

  tick(dt) {
    this.hudT -= dt;
    if (this.hudT > 0) return;
    this.hudT = 0.5;
    for (const s of this.players) this.drawHud(s);
  }

  drawHud(s) {
    const eco = this.server.economy;
    const run = this.runs.get(s.name.toLowerCase());
    const lines = [
      '&7Jogador', `&f${s.name}`,
      `&7Patente: &b${eco.rank(s.record)?.name ?? 'Membro'}`,
      `&7Moedas: &6${eco.coins(s)} ⛃`,
      '',
      `&7Online: &a${this.server.byName.size}&7/${this.server.cfg.maxPlayers}`,
      `&7Jogos: &f${this.server.worlds.list().length}`,
    ];
    if (run) lines.push('', '&eParkour', `&f${fmt(Date.now() - run.t0)} &7· checkpoint ${run.cp}/${this.cfg.parkour.checkpoints.length}`);
    lines.push('', '&7Tecla &eN&7: menu e loja');
    s.hud('&bLobby', lines);
  }

  status() {
    return { zones: this.cfg.zones.length, parkour: !!this.cfg.parkour, running: this.runs.size };
  }
}
