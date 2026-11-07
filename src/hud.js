// Placar lateral com o logo do Voxelion. Cada jogador vê um só placar:
//  - num minigame, as linhas do jogo (s.hud(título, linhas));
//  - fora dele, o placar geral do servidor (modelo editável no painel, com {variáveis}).
// O rodapé e o logo valem para os dois. Só é enviado quando muda.
//
// Cores nas linhas: &b ciano, &d rosa, &5 roxo, &e amarelo, &6 dourado, &a verde, &c vermelho,
// &9 azul, &7 cinza, &f branco, &r volta ao normal (o jogo desenha; outros clientes podem ignorar).

export const HUD_DEFAULTS = {
  enabled: true,
  logo: true,
  welcomeTitle: true, // título com o logo ao entrar no servidor
  title: '&b{server}',
  lines: ['&7Jogador', '&f{player}', '&7Patente: &b{rank}', '&7Moedas: &6{coins} ⛃', '', '&7Mundo', '&d{world}', '', '&7Online: &a{online}&7/{max}', '', '&7Tecla &eN&7: menu e loja'],
  footer: '&5voxelion',
};

const HOURS = (t) => {
  const m = Math.floor((((t % 1) + 1) % 1) * 24 * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export class HudManager {
  constructor(server) {
    this.server = server;
    this.t = 0;
  }

  get cfg() {
    return { ...HUD_DEFAULTS, ...this.server.cfg.hud };
  }

  vars(s) {
    const srv = this.server;
    const w = s.world;
    const p = s.pos ?? [0, 0, 0];
    return {
      server: srv.cfg.serverName,
      motd: srv.cfg.motd,
      player: s.name,
      world: w?.meta.name ?? '',
      worldId: w?.id ?? '',
      online: srv.byName.size,
      max: srv.cfg.maxPlayers,
      here: w ? srv.playersIn(w).length : 0,
      mode: w?.meta.mode === 1 ? 'Criativo' : 'Sobrevivência',
      time: HOURS(w?.time ?? 0),
      x: Math.floor(p[0]),
      y: Math.floor(p[1]),
      z: Math.floor(p[2]),
      op: s.isOp ? 'admin' : '',
      coins: srv.economy?.coins(s) ?? 0,
      rank: srv.economy?.rank(s.record)?.name ?? 'Membro',
      ping: typeof s.ping === 'number' ? Math.round(s.ping) : typeof s.latency === 'number' ? Math.round(s.latency) : 0,
    };
  }

  fill(text, vars) {
    return String(text ?? '').replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all));
  }

  /** O que este jogador deve ver agora (null = nada). */
  compose(s) {
    const c = this.cfg;
    const game = s.gameHud;
    if (!c.enabled) return game ? { title: game.title, lines: game.lines } : null;
    const v = this.vars(s);
    const base = game ?? { title: c.title, lines: c.lines };
    return {
      title: this.fill(base.title, v),
      lines: (base.lines ?? []).map((l) => this.fill(l, v)),
      footer: this.fill(c.footer, v),
      logo: !!c.logo,
    };
  }

  refresh(s) {
    if (!s.playing || !s.world) return;
    const out = this.compose(s);
    const key = JSON.stringify(out);
    if (key === s.hudSent) return;
    s.hudSent = key;
    s.send(out ? { t: 'hud', ...out } : { t: 'hud', clear: true });
  }

  /** Chamado ao entrar num mundo: o cliente limpa o placar quando troca de cena. */
  reset(s) {
    s.hudSent = null;
    this.refresh(s);
  }

  welcome(s) {
    const c = this.cfg;
    if (!c.enabled || !c.welcomeTitle) return;
    s.send({ t: 'title', text: this.server.cfg.serverName, sub: this.server.cfg.motd, time: 4, logo: !!c.logo });
  }

  refreshAll() {
    for (const s of this.server.byName.values()) this.refresh(s);
  }

  tick(dt) {
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 1;
    this.refreshAll();
  }
}

/** Valida o que vem do painel. */
export function cleanHud(b, cur = {}) {
  const out = { ...HUD_DEFAULTS, ...cur };
  const str = (v, n) => String(v ?? '').slice(0, n);
  if (b.enabled !== undefined) out.enabled = !!b.enabled;
  if (b.logo !== undefined) out.logo = !!b.logo;
  if (b.welcomeTitle !== undefined) out.welcomeTitle = !!b.welcomeTitle;
  if (b.title !== undefined) out.title = str(b.title, 64);
  if (b.footer !== undefined) out.footer = str(b.footer, 64);
  if (b.lines !== undefined) {
    const l = Array.isArray(b.lines) ? b.lines : String(b.lines).split('\n');
    out.lines = l.slice(0, 15).map((x) => str(x, 64));
  }
  return out;
}
