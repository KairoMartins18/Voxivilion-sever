// Moedas, loja, perfil e menus do servidor (no estilo dos servidores grandes de minigames).
//
// - Moedas do servidor (não é dinheiro real): ganhas por tempo online, bônus diário, minigames e
//   parkour do lobby. Ficam no registro do jogador (data/players/<nome>.json -> profile).
// - Loja: emblemas (os "patches" que aparecem antes do nome), títulos, cor do nome, cor do chat,
//   mensagem de entrada, skin e patentes. O que foi comprado fica no perfil e é equipado nos menus.
// - Os menus são desenhados pelo jogo a partir da mensagem "menu" (lista de cartões); o clique volta
//   como "menu_click". Abrem pela tecla do menu (N), por /menu, /loja, /perfil ou pisando nas
//   lojinhas do lobby.

export const COLORS = {
  '&0': '#000000', '&1': '#2222aa', '&2': '#22aa22', '&3': '#22aaaa', '&4': '#aa2222', '&5': '#aa66ff', '&6': '#ffaa22', '&7': '#aaaaaa',
  '&8': '#555555', '&9': '#5555ff', '&a': '#55ff55', '&b': '#66eeff', '&c': '#ff5555', '&d': '#ff66ff', '&e': '#ffff55', '&f': '#ffffff',
};

const item = (cat, id, name, price, extra = {}) => ({ cat, id, name, price, ...extra });

/** Patentes, em ordem: cada uma exige a anterior. Dão +1 terreno nos plots e bônus diário maior. */
export const RANKS = [
  item('patentes', 'rank_ferro', 'Ferro', 1000, { color: '&f', label: 'FERRO', icon: '⬢', desc: '+1 terreno nos plots, +50 no bônus diário' }),
  item('patentes', 'rank_ouro', 'Ouro', 3000, { color: '&6', label: 'OURO', icon: '⬢', desc: '+2 terrenos, +100 no bônus diário' }),
  item('patentes', 'rank_diamante', 'Diamante', 8000, { color: '&b', label: 'DIAMANTE', icon: '⬢', desc: '+3 terrenos, +150 no bônus diário' }),
  item('patentes', 'rank_lenda', 'Lenda', 20000, { color: '&d', label: 'LENDA', icon: '⬢', desc: '+4 terrenos, +200 no bônus diário' }),
];

export const CATALOG = [
  // emblemas: o símbolo antes do nome, no chat e em cima da cabeça
  item('emblemas', 'badge_star', 'Estrela', 150, { icon: '★', color: '&e' }),
  item('emblemas', 'badge_heart', 'Coração', 150, { icon: '♥', color: '&c' }),
  item('emblemas', 'badge_note', 'Nota musical', 150, { icon: '♪', color: '&d' }),
  item('emblemas', 'badge_flower', 'Flor', 200, { icon: '✿', color: '&d' }),
  item('emblemas', 'badge_diamond', 'Diamante', 250, { icon: '♦', color: '&b' }),
  item('emblemas', 'badge_sun', 'Sol', 250, { icon: '☀', color: '&6' }),
  item('emblemas', 'badge_moon', 'Lua', 250, { icon: '☾', color: '&9' }),
  item('emblemas', 'badge_bolt', 'Raio', 300, { icon: '⚡', color: '&e' }),
  item('emblemas', 'badge_swords', 'Espadas', 300, { icon: '⚔', color: '&7' }),
  item('emblemas', 'badge_spark', 'Cristal', 400, { icon: '✦', color: '&5' }),
  item('emblemas', 'badge_skull', 'Caveira', 500, { icon: '☠', color: '&f' }),
  item('emblemas', 'badge_crown', 'Coroa', 600, { icon: '♛', color: '&6' }),
  // títulos: [Título] antes do nome
  item('titulos', 'tag_builder', 'Construtor', 300, { color: '&a' }),
  item('titulos', 'tag_explorer', 'Explorador', 300, { color: '&2' }),
  item('titulos', 'tag_miner', 'Minerador', 300, { color: '&7' }),
  item('titulos', 'tag_artist', 'Artista', 400, { color: '&d' }),
  item('titulos', 'tag_architect', 'Arquiteto', 600, { color: '&b' }),
  item('titulos', 'tag_voxel', 'Voxeliano', 1000, { color: '&b' }),
  item('titulos', 'tag_legend', 'Lenda Viva', 2000, { color: '&6' }),
  item('titulos', 'tag_parkour', 'Mestre do Parkour', null, { color: '&e', unlock: 'parkour', desc: 'Termine o parkour do lobby para ganhar' }),
  item('titulos', 'tag_champion', 'Campeão', null, { color: '&6', unlock: 'build_win', desc: 'Vença uma rodada de Build Battle para ganhar' }),
  // cor do nome
  ...[['&b', 'Ciano'], ['&d', 'Rosa'], ['&5', 'Roxo'], ['&e', 'Amarelo'], ['&6', 'Dourado'], ['&a', 'Verde'], ['&c', 'Vermelho'], ['&9', 'Azul']].map(([c, n]) =>
    item('cores', `name_${c[1]}`, n, 200, { color: c, icon: 'Aa' })),
  // cor do chat
  ...[['&b', 'Ciano'], ['&d', 'Rosa'], ['&e', 'Amarelo'], ['&a', 'Verde'], ['&6', 'Dourado']].map(([c, n]) =>
    item('chat', `chat_${c[1]}`, `Chat ${n.toLowerCase()}`, 300, { color: c, icon: '✉' })),
  // mensagem quando entra no servidor
  item('entradas', 'join_style', 'Com estilo', 400, { text: '{name} chegou com estilo!', icon: '✧' }),
  item('entradas', 'join_way', 'Abram alas', 400, { text: 'Abram alas: {name} está no servidor!', icon: '✧' }),
  item('entradas', 'join_sky', 'Caiu do céu', 400, { text: '{name} caiu do céu!', icon: '✧' }),
  item('entradas', 'join_wild', 'Selvagem', 500, { text: 'Um {name} selvagem apareceu!', icon: '✧' }),
  item('entradas', 'join_shine', 'Brilhando', 700, { text: '{name} entrou brilhando ✦', icon: '✧' }),
  // skins (as embutidas no jogo; os outros jogadores passam a ver esta)
  item('skins', 'skin_explorer', 'Explorador', 100, { skin: 'builtin:explorer', icon: '☺' }),
  item('skins', 'skin_explorer_slim', 'Exploradora', 100, { skin: 'builtin:explorer_slim', icon: '☺' }),
  item('skins', 'skin_miner', 'Minerador', 100, { skin: 'builtin:miner', icon: '☺' }),
  ...RANKS,
];

export const BY_ID = new Map(CATALOG.map((i) => [i.id, i]));

export const CATEGORIES = [
  { id: 'emblemas', name: 'Emblemas', icon: '★', color: '&e', slot: 'badge', desc: 'Um símbolo antes do seu nome' },
  { id: 'titulos', name: 'Títulos', icon: '❖', color: '&a', slot: 'tag', desc: '[Título] antes do nome' },
  { id: 'cores', name: 'Cor do nome', icon: 'Aa', color: '&b', slot: 'nameColor', desc: 'No chat e em cima da cabeça' },
  { id: 'chat', name: 'Cor do chat', icon: '✉', color: '&d', slot: 'chatColor', desc: 'A cor das suas mensagens' },
  { id: 'entradas', name: 'Mensagem de entrada', icon: '✧', color: '&6', slot: 'joinMsg', desc: 'O aviso quando você entra' },
  { id: 'skins', name: 'Skins', icon: '☺', color: '&f', slot: 'skin', desc: 'Como os outros jogadores veem você' },
  { id: 'patentes', name: 'Patentes', icon: '⬢', color: '&b', slot: null, desc: 'Ferro, Ouro, Diamante e Lenda, com vantagens' },
];

const SLOT_OF = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.slot]));
const today = () => new Date().toISOString().slice(0, 10);
const hex = (code) => COLORS[code] ?? '#ffffff';
const strip = (t) => String(t).replace(/&[0-9a-fr]/g, '');

export const ECONOMY_DEFAULTS = {
  perMinute: 2, // moedas por minuto online
  daily: 100, // bônus diário (+50 por patente)
  startCoins: 200,
};

export class Economy {
  constructor(server) {
    this.server = server;
    this.minuteT = 0;
  }

  get cfg() {
    return { ...ECONOMY_DEFAULTS, ...this.server.cfg.economy };
  }

  /** Perfil do registro do jogador (cria na primeira vez). */
  profile(rec) {
    if (!rec.profile || typeof rec.profile !== 'object') {
      rec.profile = { coins: this.cfg.startCoins, owned: [], equipped: {}, stats: { playMinutes: 0, wins: 0, parkour: 0, parkourBest: null, joins: 0 }, daily: null, firstJoin: new Date().toISOString() };
    }
    const p = rec.profile;
    p.owned ??= [];
    p.equipped ??= {};
    p.stats ??= {};
    p.coins = Math.max(0, Math.floor(Number(p.coins) || 0));
    return p;
  }

  rankLevel(rec) {
    const owned = new Set(this.profile(rec).owned);
    let lvl = 0;
    RANKS.forEach((r, i) => {
      if (owned.has(r.id)) lvl = i + 1;
    });
    return lvl;
  }

  rank(rec) {
    const l = this.rankLevel(rec);
    return l ? RANKS[l - 1] : null;
  }

  /** Nome com patente, emblema, título e cor, em códigos &x. */
  formatName(rec, name = rec.name) {
    const p = this.profile(rec);
    const e = p.equipped;
    const parts = [];
    const rank = this.rank(rec);
    if (rank) parts.push(`${rank.color}[${rank.label}]`);
    const badge = BY_ID.get(e.badge);
    if (badge) parts.push(`${badge.color}${badge.icon}`);
    const tag = BY_ID.get(e.tag);
    if (tag) parts.push(`${tag.color}[${tag.name}]`);
    parts.push(`${BY_ID.get(e.nameColor)?.color ?? '&f'}${name}`);
    return `${parts.join(' ')}&r`;
  }

  /** O que vai em cima da cabeça: texto sem códigos e uma cor. */
  nametag(rec, name = rec.name) {
    return { text: strip(this.formatName(rec, name)), color: hex(BY_ID.get(this.profile(rec).equipped.nameColor)?.color ?? '&f') };
  }

  skin(rec) {
    return BY_ID.get(this.profile(rec).equipped.skin)?.skin ?? null;
  }

  chatColor(rec) {
    const c = BY_ID.get(this.profile(rec).equipped.chatColor)?.color;
    return c ? hex(c) : null;
  }

  joinMessage(rec, name) {
    const j = BY_ID.get(this.profile(rec).equipped.joinMsg);
    return j ? j.text.replace('{name}', name) : `${name} entrou no jogo.`;
  }

  /** Campos de aparência que vão junto em join/players/welcome. */
  look(s) {
    return { nt: this.nametag(s.record, s.name), skin: this.skin(s.record) ?? undefined };
  }

  /** Mudou a aparência: todos no mesmo mundo atualizam o boneco. */
  broadcastLook(s) {
    if (!s.world) return;
    this.server.broadcastWorld(s.world, { t: 'look', id: s.id, ...this.look(s) }, s);
  }

  // ---------------------------------------------------------------- moedas

  coins(s) {
    return this.profile(s.record).coins;
  }

  add(s, n, reason = '') {
    const p = this.profile(s.record);
    p.coins += Math.floor(n);
    if (n > 0 && reason) s.send({ t: 'chat', sys: true, m: `+${Math.floor(n)} moedas (${reason})` });
    this.server.hudManager.refresh(s);
  }

  /** Para quem não está online (painel). */
  addOffline(rec, n) {
    const p = this.profile(rec);
    p.coins = Math.max(0, p.coins + Math.floor(n));
  }

  unlock(s, kind) {
    const p = this.profile(s.record);
    const it = CATALOG.find((i) => i.unlock === kind);
    if (!it || p.owned.includes(it.id)) return;
    p.owned.push(it.id);
    s.title(`Desbloqueado: ${it.name}`, 'Equipe no menu (tecla N → Perfil)', 4);
  }

  daily(s) {
    const p = this.profile(s.record);
    if (p.daily === today()) return s.system('Você já pegou o bônus de hoje. Volte amanhã!');
    p.daily = today();
    const n = this.cfg.daily + 50 * this.rankLevel(s.record);
    this.add(s, n, 'bônus diário');
    s.title('Bônus diário', `+${n} moedas`, 3);
  }

  tick(dt) {
    this.minuteT += dt;
    if (this.minuteT < 60) return;
    this.minuteT -= 60;
    for (const s of this.server.byName.values()) {
      const p = this.profile(s.record);
      p.stats.playMinutes = (p.stats.playMinutes ?? 0) + 1;
      p.coins += this.cfg.perMinute;
    }
  }

  // ---------------------------------------------------------------- compras

  buy(s, id) {
    const it = BY_ID.get(id);
    if (!it) throw new Error('Item não existe.');
    const p = this.profile(s.record);
    if (p.owned.includes(id)) return this.equip(s, id);
    if (it.price == null) throw new Error(it.desc ?? 'Este item não está à venda.');
    if (it.cat === 'patentes') {
      const i = RANKS.indexOf(it);
      if (i > 0 && !p.owned.includes(RANKS[i - 1].id)) throw new Error(`Compre a patente ${RANKS[i - 1].name} antes.`);
    }
    if (p.coins < it.price) throw new Error(`Faltam ${it.price - p.coins} moedas.`);
    p.coins -= it.price;
    p.owned.push(id);
    this.server.log.info(`${s.name} comprou ${id} por ${it.price} moedas`);
    if (it.cat === 'patentes') {
      this.server.broadcast({ t: 'chat', sys: true, m: `${s.name} agora é ${it.name}!` });
      s.title(`Patente ${it.name}`, it.desc, 4);
      this.broadcastLook(s);
    } else this.equip(s, id);
    this.server.players.save(s.record).catch(() => {});
  }

  equip(s, id) {
    const it = BY_ID.get(id);
    const slot = SLOT_OF[it?.cat];
    const p = this.profile(s.record);
    if (!slot || !p.owned.includes(id)) return;
    p.equipped[slot] = p.equipped[slot] === id ? null : id; // clicar de novo tira
    this.broadcastLook(s);
    this.server.hudManager.refresh(s);
    this.server.players.save(s.record).catch(() => {});
  }

  // ---------------------------------------------------------------- menus

  _menu(s, id, title, items, { sub = '', back = null } = {}) {
    s.menuOpen = id;
    s.send({ t: 'menu', id, title, sub, back, coins: this.coins(s), items });
  }

  open(s, id = 'main') {
    const server = this.server;
    const rec = s.record;
    const p = this.profile(rec);
    const game = s.world ? server.games.get(s.world.id) : null;
    if (id.startsWith('game:')) {
      const m = game?.openMenu?.(s, id);
      if (m) this._menu(s, id, m.title, m.items, { sub: m.sub ?? '', back: m.back ?? 'main' });
      return;
    }
    if (id === 'main') {
      return this._menu(s, 'main', 'Menu do servidor', [
        ...(game?.menuItems?.(s) ?? []),
        { id: 'games', name: 'Jogos e mundos', icon: '⚑', color: hex('&b'), desc: 'Vá para qualquer mundo do servidor', state: 'go' },
        { id: 'shop', name: 'Loja', icon: '⛃', color: hex('&6'), desc: 'Emblemas, títulos, cores, skins e patentes', state: 'go' },
        { id: 'profile', name: 'Meu perfil', icon: '☺', color: hex('&d'), desc: 'Estatísticas e o que você equipou', state: 'go' },
        { id: 'daily', name: 'Bônus diário', icon: '✦', color: hex('&a'), desc: p.daily === today() ? 'Já pego hoje' : `+${this.cfg.daily + 50 * this.rankLevel(rec)} moedas`, state: p.daily === today() ? 'owned' : 'go', button: p.daily === today() ? 'Amanhã' : 'Pegar' },
      ], { sub: server.cfg.serverName });
    }
    if (id === 'games') {
      const items = server.worlds.list().map((w) => {
        const g = w.settings.minigame?.type;
        return {
          id: `world:${w.id}`,
          name: w.meta.name,
          icon: { build_battle: '✎', oneblock: '▣', skyblock: '☁', plots: '⌂', lobby: '★' }[g] ?? (w.meta.type === 2 ? '▥' : '◈'),
          color: hex(w === s.world ? '&a' : '&b'),
          desc: `${server.playersIn(w).length} jogando${w === s.world ? ' · você está aqui' : ''}`,
          state: w === s.world ? 'owned' : 'go',
          button: w === s.world ? 'Aqui' : 'Ir',
        };
      });
      return this._menu(s, 'games', 'Jogos e mundos', items, { back: 'main' });
    }
    if (id === 'shop') {
      return this._menu(s, 'shop', 'Loja', CATEGORIES.map((c) => ({
        id: `cat:${c.id}`, name: c.name, icon: c.icon, color: hex(c.color), desc: c.desc, state: 'go', button: 'Ver',
      })), { back: 'main', sub: 'Moedas se ganham jogando: tempo online, bônus diário, minigames e parkour' });
    }
    if (id.startsWith('cat:')) {
      const cat = CATEGORIES.find((c) => c.id === id.slice(4));
      if (!cat) return;
      const level = this.rankLevel(rec);
      const items = CATALOG.filter((i) => i.cat === cat.id).map((i) => {
        const owned = p.owned.includes(i.id);
        const equipped = cat.slot && p.equipped[cat.slot] === i.id;
        let state = owned ? (equipped ? 'equipped' : cat.slot ? 'owned' : 'equipped') : i.price == null ? 'locked' : 'buy';
        if (cat.id === 'patentes' && !owned && RANKS.indexOf(i) > level) state = 'locked';
        const preview = cat.id === 'emblemas' ? `${i.icon} ${s.name}` : cat.id === 'titulos' ? `[${i.name}] ${s.name}` : cat.id === 'cores' ? s.name : cat.id === 'entradas' ? i.text.replace('{name}', s.name) : (i.desc ?? '');
        return {
          id: `item:${i.id}`,
          name: i.name,
          icon: i.icon ?? (cat.id === 'titulos' ? '❖' : '•'),
          color: hex(i.color ?? cat.color),
          desc: cat.id === 'patentes' ? i.desc : preview,
          price: owned ? null : i.price,
          state,
          button: state === 'buy' ? `${i.price} ⛃` : state === 'equipped' ? (cat.slot ? 'Tirar' : 'Sua') : state === 'owned' ? 'Equipar' : i.price == null ? 'Desbloqueie' : 'Bloqueado',
        };
      });
      return this._menu(s, id, cat.name, items, { back: 'shop', sub: cat.desc });
    }
    if (id === 'profile' || id.startsWith('profile:')) {
      const other = id.startsWith('profile:') ? id.slice(8) : null;
      return this._profileMenu(s, other);
    }
  }

  async _profileMenu(s, otherName) {
    const server = this.server;
    let rec = s.record;
    let name = s.name;
    if (otherName && otherName.toLowerCase() !== s.name.toLowerCase()) {
      const o = server.byName.get(otherName.toLowerCase());
      rec = o?.record ?? (await server.players.load(otherName));
      if (!rec) return s.system(`${otherName} nunca entrou aqui.`);
      name = rec.name ?? otherName;
    }
    const p = this.profile(rec);
    const st = p.stats;
    const mine = rec === s.record;
    const rank = this.rank(rec);
    const info = (id, icon, label, value, color = '&b') => ({ id, name: label, icon, color: hex(color), desc: String(value), state: 'info' });
    const items = [
      info('i:name', '☺', 'Jogador', strip(this.formatName(rec, name)), BY_ID.get(p.equipped.nameColor)?.color ?? '&f'),
      info('i:rank', '⬢', 'Patente', rank ? rank.name : 'Membro', rank?.color ?? '&7'),
      info('i:coins', '⛃', 'Moedas', p.coins, '&6'),
      info('i:time', '◷', 'Tempo jogado', `${Math.floor((st.playMinutes ?? 0) / 60)} h ${(st.playMinutes ?? 0) % 60} min`),
      info('i:wins', '♛', 'Vitórias no Build Battle', st.wins ?? 0, '&6'),
      info('i:parkour', '➹', 'Parkour do lobby', st.parkourBest ? `${st.parkour} vez(es), recorde ${(st.parkourBest / 1000).toFixed(2)} s` : 'ainda não terminou', '&e'),
      info('i:items', '❖', 'Itens da loja', `${p.owned.length} de ${CATALOG.length}`, '&d'),
      info('i:since', '✦', 'No servidor desde', (p.firstJoin ?? rec.lastJoin ?? '').slice(0, 10).split('-').reverse().join('/'), '&7'),
    ];
    if (mine) {
      for (const c of CATEGORIES.filter((c) => c.slot)) {
        const eq = BY_ID.get(p.equipped[c.slot]);
        items.push({ id: `cat:${c.id}`, name: c.name, icon: c.icon, color: hex(c.color), desc: eq ? `Equipado: ${eq.name}` : 'Nada equipado', state: 'go', button: 'Trocar' });
      }
    }
    this._menu(s, mine ? 'profile' : `profile:${name}`, mine ? 'Meu perfil' : `Perfil de ${name}`, items, { back: mine ? 'main' : null });
  }

  click(s, menu, itemId) {
    const id = String(itemId ?? '');
    try {
      if (id === 'games' || id === 'shop' || id === 'profile' || id.startsWith('cat:')) return this.open(s, id);
      if (id.startsWith('game:')) {
        const game = this.server.games.get(s.world?.id);
        if (!game) return;
        // menus do minigame: abrir um submenu ou executar uma ação (que diz qual menu reabrir)
        if (game.openMenu?.(s, id)) return this.open(s, id);
        return Promise.resolve(game.menuClick?.(s, id)).then((next) => {
          if (next) this.open(s, next);
          else {
            s.send({ t: 'menu', close: true });
            s.menuOpen = null;
          }
        }).catch((e) => s.system(e.message));
      }
      if (id === 'daily') {
        this.daily(s);
        return this.open(s, 'main');
      }
      if (id.startsWith('world:')) {
        const w = this.server.worlds.get(id.slice(6));
        if (!w) throw new Error('Esse mundo não existe mais.');
        s.send({ t: 'menu', close: true });
        s.menuOpen = null;
        return this.server.sendToWorld(s, w).catch((e) => s.system(e.message));
      }
      if (id.startsWith('item:')) {
        this.buy(s, id.slice(5));
        return this.open(s, menu);
      }
    } catch (err) {
      s.send({ t: 'menu_msg', m: err.message });
      s.system(err.message);
    }
  }
}
