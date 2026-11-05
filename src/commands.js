// Comandos do servidor. Valem no console (sender = null, sempre admin) e no chat com "/" (só ops,
// exceto os marcados como públicos).

import { validPassword } from './accounts.js';
import { PLAYER_NAME_RE } from './constants.js';

const COMMANDS = {
  help: {
    public: true,
    usage: 'help',
    desc: 'lista os comandos',
    run(ctx) {
      const lines = Object.entries(COMMANDS)
        .filter(([, c]) => c.public || ctx.admin)
        .map(([, c]) => `/${c.usage} - ${c.desc}`);
      lines.forEach((l) => ctx.reply(l));
    },
  },
  list: {
    public: true,
    usage: 'list',
    desc: 'jogadores online',
    run(ctx) {
      const names = [...ctx.server.byName.values()].map((s) => s.name);
      ctx.reply(`${names.length}/${ctx.server.cfg.maxPlayers} online: ${names.join(', ') || '(ninguém)'}`);
    },
  },
  msg: {
    public: true,
    usage: 'msg <jogador> <mensagem>',
    desc: 'mensagem privada',
    run(ctx, [to, ...rest]) {
      const target = ctx.server.find(to ?? '');
      if (!target || !rest.length) return ctx.reply('Uso: /msg <jogador> <mensagem>');
      const from = ctx.sender?.name ?? 'Servidor';
      target.send({ t: 'chat', from, m: rest.join(' '), private: true });
      ctx.reply(`[você -> ${target.name}] ${rest.join(' ')}`);
    },
  },
  say: {
    usage: 'say <mensagem>',
    desc: 'aviso para todos',
    run(ctx, args) {
      if (!args.length) return ctx.reply('Uso: /say <mensagem>');
      ctx.server.broadcast({ t: 'chat', sys: true, m: `[Servidor] ${args.join(' ')}` });
      ctx.server.log.chat(`[Servidor] ${args.join(' ')}`);
    },
  },
  kick: {
    usage: 'kick <jogador> [motivo]',
    desc: 'desconecta um jogador',
    run(ctx, [name, ...reason]) {
      const target = ctx.server.find(name ?? '');
      if (!target) return ctx.reply('Jogador não está online.');
      target.kick(reason.join(' ') || 'Expulso por um administrador.');
      ctx.reply(`${target.name} foi expulso.`);
    },
  },
  ban: {
    usage: 'ban <jogador> [motivo]',
    desc: 'bane pelo nome',
    async run(ctx, [name, ...reasonParts]) {
      if (!name || !PLAYER_NAME_RE.test(name)) return ctx.reply('Uso: /ban <jogador> [motivo]');
      const reason = reasonParts.join(' ');
      await ctx.server.lists.bans.add(name, { name, reason, by: ctx.sender?.name ?? 'console' });
      ctx.server.find(name)?.kick(`Você foi banido${reason ? `: ${reason}` : '.'}`);
      ctx.reply(`${name} foi banido.`);
    },
  },
  'ban-ip': {
    usage: 'ban-ip <jogador|ip> [motivo]',
    desc: 'bane um IP',
    async run(ctx, [who, ...reasonParts]) {
      if (!who) return ctx.reply('Uso: /ban-ip <jogador|ip> [motivo]');
      const online = ctx.server.find(who);
      const ip = online?.ip ?? who;
      const reason = reasonParts.join(' ');
      await ctx.server.lists.ipBans.add(ip, { reason, by: ctx.sender?.name ?? 'console' });
      for (const s of [...ctx.server.sessions]) if (s.ip === ip) s.kick('Seu IP foi banido deste servidor.');
      ctx.reply(`IP ${ip} banido.`);
    },
  },
  unban: {
    usage: 'unban <jogador|ip>',
    desc: 'remove um ban',
    async run(ctx, [who]) {
      if (!who) return ctx.reply('Uso: /unban <jogador|ip>');
      const a = await ctx.server.lists.bans.remove(who);
      const b = await ctx.server.lists.ipBans.remove(who);
      ctx.reply(a || b ? `${who} desbanido.` : `${who} não estava banido.`);
    },
  },
  op: {
    usage: 'op <jogador>',
    desc: 'dá permissão de admin',
    async run(ctx, [name]) {
      if (!name || !PLAYER_NAME_RE.test(name)) return ctx.reply('Uso: /op <jogador>');
      await ctx.server.lists.ops.add(name, { name });
      const t = ctx.server.find(name);
      t?.send({ t: 'op', v: true });
      t?.system('Agora você é administrador.');
      ctx.reply(`${name} agora é op.`);
    },
  },
  deop: {
    usage: 'deop <jogador>',
    desc: 'tira a permissão de admin',
    async run(ctx, [name]) {
      if (!name) return ctx.reply('Uso: /deop <jogador>');
      await ctx.server.lists.ops.remove(name);
      const t = ctx.server.find(name);
      t?.send({ t: 'op', v: false });
      t?.system('Você não é mais administrador.');
      ctx.reply(`${name} não é mais op.`);
    },
  },
  whitelist: {
    usage: 'whitelist <on|off|add|remove|list> [jogador]',
    desc: 'controla quem pode entrar',
    async run(ctx, [sub, name]) {
      const { server } = ctx;
      const wl = server.lists.whitelist;
      switch (sub) {
        case 'on':
        case 'off':
          server.whitelistOn = sub === 'on';
          return ctx.reply(`Whitelist ${sub === 'on' ? 'ligada' : 'desligada'} (para manter após reiniciar, ajuste "whitelist" no config.json).`);
        case 'add':
          if (!name || !PLAYER_NAME_RE.test(name)) break;
          await wl.add(name, { name });
          return ctx.reply(`${name} adicionado à whitelist.`);
        case 'remove':
          if (!name) break;
          await wl.remove(name);
          return ctx.reply(`${name} removido da whitelist.`);
        case 'list':
          return ctx.reply(`Whitelist (${server.whitelistOn ? 'ligada' : 'desligada'}): ${wl.keys().join(', ') || '(vazia)'}`);
      }
      ctx.reply('Uso: /whitelist <on|off|add|remove|list> [jogador]');
    },
  },
  tp: {
    usage: 'tp <jogador> <destino|x y z>',
    desc: 'teleporta um jogador',
    async run(ctx, args) {
      const { server } = ctx;
      // "/tp destino" no chat: teleporta quem digitou
      if (args.length === 1 || args.length === 3) {
        if (!ctx.sender) return ctx.reply('Uso no console: /tp <jogador> <destino|x y z>');
        args = [ctx.sender.name, ...args];
      }
      const who = server.find(args[0]);
      if (!who) return ctx.reply('Jogador não está online.');
      let p;
      if (args.length === 2) {
        const dest = server.find(args[1]);
        if (!dest?.pos) return ctx.reply('Destino não está online (ou sem posição ainda).');
        if (dest.world !== who.world) {
          await server.sendToWorld(who, dest.world, [...dest.pos]);
          return ctx.reply(`${who.name} levado até ${dest.name} no mundo "${dest.world.id}".`);
        }
        p = [...dest.pos];
      } else if (args.length === 4) {
        const base = who.pos ?? [0, 0, 0];
        p = args.slice(1).map((v, i) => (v.startsWith('~') ? base[i] + Number(v.slice(1) || 0) : Number(v)));
        if (!p.every(Number.isFinite)) return ctx.reply('Coordenadas inválidas.');
      } else {
        return ctx.reply('Uso: /tp <jogador> <destino|x y z>');
      }
      who.teleport(p);
      ctx.reply(`${who.name} teleportado para ${p.map((v) => v.toFixed(1)).join(' ')}.`);
    },
  },
  setworldspawn: {
    usage: 'setworldspawn [x y z] [mundo]',
    desc: 'define onde se nasce no mundo (sem coordenadas: onde você está)',
    run(ctx, args) {
      const { server } = ctx;
      let w = ctx.sender?.world ?? server.worlds.default();
      if (args.length === 1 || args.length === 4) {
        w = server.worlds.get(args.pop());
        if (!w) return ctx.reply('Mundo não existe. Veja /world list.');
      }
      let p;
      if (args.length === 3) {
        const base = ctx.sender?.pos ?? [0, 0, 0];
        p = args.map((v, i) => (v.startsWith('~') ? base[i] + Number(v.slice(1) || 0) : Number(v)));
      } else if (ctx.sender?.pos && ctx.sender.world === w) {
        // centro do bloco, como no Minecraft
        p = [Math.floor(ctx.sender.pos[0]) + 0.5, Math.floor(ctx.sender.pos[1] + 0.001), Math.floor(ctx.sender.pos[2]) + 0.5];
      }
      if (!p || !p.every(Number.isFinite)) return ctx.reply('Uso: /setworldspawn [x y z] [mundo] (sem coordenadas, em jogo: onde você está)');
      w.setSpawn(p);
      server.broadcastWorld(w, { t: 'spawn', p });
      ctx.reply(`Spawn do mundo "${w.id}" definido em ${p.map((v) => v.toFixed(1)).join(' ')}.`);
    },
  },
  time: {
    usage: 'time <set|add> <valor|day|noon|night|midnight>',
    desc: 'muda a hora (0..1) no seu mundo',
    run(ctx, [sub, val]) {
      const named = { day: 0.05, noon: 0.25, night: 0.55, midnight: 0.75 };
      const w = ctx.sender?.world ?? ctx.server.worlds.default();
      const v = named[val] ?? Number(val);
      if (!['set', 'add'].includes(sub) || !Number.isFinite(v)) {
        return ctx.reply(`Hora atual em "${w.id}": ${w.time.toFixed(3)}. Uso: /time <set|add> <valor|day|noon|night|midnight>`);
      }
      w.time = (((sub === 'set' ? v : w.time + v) % 1) + 1) % 1;
      ctx.server.broadcastWorld(w, { t: 'time', v: w.time });
      ctx.reply(`Hora de "${w.id}" definida para ${w.time.toFixed(3)}.`);
    },
  },
  world: {
    public: true,
    usage: 'world [list | <id> | create <id> <preset> | delete <id>]',
    desc: 'lista os mundos ou vai para um',
    async run(ctx, [sub, a, b]) {
      const { server, sender } = ctx;
      if (!sub || sub === 'list') {
        for (const w of server.worlds.list()) {
          const n = server.playersIn(w).length;
          const tags = [w === server.worlds.default() ? 'entrada' : '', w.settings.minigame?.type ?? '', w.settings.protected ? 'protegido' : ''].filter(Boolean);
          ctx.reply(`${w.id} - ${w.meta.name} (${n} online)${tags.length ? ` [${tags.join(', ')}]` : ''}`);
        }
        return;
      }
      if (sub === 'create' || sub === 'delete') {
        if (!ctx.admin) return ctx.reply('Você não tem permissão para esse comando.');
        try {
          if (sub === 'create') {
            const w = await server.createWorld(a, { preset: b ?? 'normal' });
            ctx.reply(`Mundo "${w.id}" criado. Entre com /world ${w.id}.`);
          } else {
            await server.deleteWorld(a);
            ctx.reply(`Mundo "${a}" apagado (cópia em worlds/.lixeira).`);
          }
        } catch (err) {
          ctx.reply(err.message);
        }
        return;
      }
      if (!sender) return ctx.reply('No console use: /send <jogador> <mundo>');
      const w = server.worlds.get(sub);
      if (!w) return ctx.reply(`Mundo "${sub}" não existe. Veja /world list.`);
      if (w === sender.world) return ctx.reply('Você já está nesse mundo.');
      await server.sendToWorld(sender, w);
    },
  },
  musica: {
    public: true,
    usage: 'musica [on|off]',
    desc: 'liga ou desliga a música do servidor para você',
    run(ctx, [arg]) {
      const s = ctx.sender;
      if (!s) return ctx.reply('Só jogadores.');
      const music = ctx.server.music;
      const a = String(arg ?? '').toLowerCase();
      if (['on', 'ligar', 'liga', 'sim'].includes(a)) {
        music.toggle(s, true);
        return ctx.reply('Música ligada.');
      }
      if (['off', 'desligar', 'desliga', 'nao', 'não'].includes(a)) {
        music.toggle(s, false);
        return ctx.reply('Música desligada para você. /musica on liga de novo.');
      }
      if (!music.enabled) return ctx.reply('A música está desligada neste servidor.');
      if (s.record.musicOff) return ctx.reply('Sua música está desligada. /musica on liga.');
      const m = music.worldMusic(s.world);
      if (m.off) return ctx.reply('Este mundo está sem música.');
      ctx.reply(`Tocando aqui: ${m.playlist.map((id) => music.tracks.get(id)?.title ?? id).join(', ')}. /musica off desliga para você.`);
    },
  },
  lobby: {
    public: true,
    usage: 'lobby',
    desc: 'volta para o mundo de entrada',
    async run(ctx) {
      if (!ctx.sender) return;
      const w = ctx.server.worlds.default();
      if (w === ctx.sender.world) return ctx.sender.teleport(w.spawnPoint() ?? ctx.sender.pos);
      await ctx.server.sendToWorld(ctx.sender, w);
    },
  },
  menu: {
    public: true,
    usage: 'menu',
    desc: 'abre o menu do servidor (também a tecla N)',
    run(ctx) {
      if (ctx.sender) ctx.server.economy.open(ctx.sender, 'main');
    },
  },
  loja: {
    public: true,
    usage: 'loja',
    desc: 'abre a loja',
    run(ctx) {
      if (ctx.sender) ctx.server.economy.open(ctx.sender, 'shop');
    },
  },
  perfil: {
    public: true,
    usage: 'perfil [jogador]',
    desc: 'o seu perfil ou o de outro jogador',
    run(ctx) {
      if (ctx.sender) ctx.server.economy.open(ctx.sender, ctx.args[0] ? `profile:${ctx.args[0]}` : 'profile');
    },
  },
  moedas: {
    public: true,
    usage: 'moedas',
    desc: 'quantas moedas você tem',
    run(ctx) {
      if (ctx.sender) ctx.reply(`Você tem ${ctx.server.economy.coins(ctx.sender)} moedas.`);
    },
  },
  diario: {
    public: true,
    usage: 'diario',
    desc: 'pega o bônus diário de moedas',
    run(ctx) {
      if (ctx.sender) ctx.server.economy.daily(ctx.sender);
    },
  },
  pagar: {
    public: true,
    usage: 'pagar <jogador> <quantidade>',
    desc: 'passa moedas suas para outro jogador',
    async run(ctx) {
      const s = ctx.sender;
      const eco = ctx.server.economy;
      const n = Math.floor(Number(ctx.args[1]));
      const o = ctx.server.byName.get(String(ctx.args[0] ?? '').toLowerCase());
      if (!s) return;
      if (!o || !(n > 0)) return ctx.reply('Uso: /pagar <jogador online> <quantidade>');
      if (o === s) return ctx.reply('Não dá para pagar a si mesmo.');
      if (eco.coins(s) < n) return ctx.reply(`Você só tem ${eco.coins(s)} moedas.`);
      eco.add(s, -n);
      eco.add(o, n, `de ${s.name}`);
      ctx.reply(`Você mandou ${n} moedas para ${o.name}.`);
      ctx.server.log.info(`${s.name} pagou ${n} moedas a ${o.name}`);
    },
  },
  moedas_dar: {
    usage: 'moedas_dar <jogador> <quantidade>',
    desc: 'dá (ou tira, com número negativo) moedas de um jogador',
    async run(ctx) {
      const n = Math.floor(Number(ctx.args[1]));
      const name = String(ctx.args[0] ?? '');
      if (!name || !Number.isFinite(n)) return ctx.reply('Uso: moedas_dar <jogador> <quantidade>');
      const o = ctx.server.byName.get(name.toLowerCase());
      if (o) ctx.server.economy.add(o, n, n > 0 ? 'presente da administração' : '');
      else {
        const rec = await ctx.server.players.load(name);
        if (!rec) return ctx.reply(`${name} nunca entrou aqui.`);
        ctx.server.economy.addOffline(rec, n);
        await ctx.server.players.save(rec);
      }
      ctx.reply(`${name}: ${n > 0 ? '+' : ''}${n} moedas.`);
    },
  },
  conta: {
    public: true,
    usage: 'conta [criar <senha> <senha> | senha <atual> <nova>]',
    desc: 'cria uma conta com senha (para entrar de qualquer computador) ou troca a senha',
    run(ctx) {
      const s = ctx.sender;
      const acc = ctx.server.accounts;
      if (!s) return ctx.reply('Use no jogo.');
      if (!acc.enabled) return ctx.reply('O banco de dados do servidor está desligado: contas indisponíveis.');
      const [sub, a, b] = ctx.args;
      const row = acc.get(s.name);
      if (!sub) {
        return ctx.reply(row?.hasPassword
          ? `Sua conta ${s.name} tem senha: entre de qualquer computador digitando-a na lista de servidores. Trocar: /conta senha <atual> <nova>`
          : 'Você ainda não tem senha. /conta criar <senha> <senha> protege seu nome, moedas e itens e deixa você entrar de qualquer computador.');
      }
      if (sub === 'criar') {
        if (row?.hasPassword) return ctx.reply('Sua conta já tem senha. Para trocar: /conta senha <atual> <nova>');
        const bad = validPassword(a);
        if (bad) return ctx.reply(bad);
        if (a !== b) return ctx.reply('As duas senhas não são iguais. Uso: /conta criar <senha> <senha>');
        acc.setPassword(s.name, a);
        s.hasAccount = true;
        ctx.server.log.info(`${s.name} criou uma conta com senha`);
        s.title('Conta criada!', 'Suas moedas e seu nome estão guardados', 3);
        return ctx.reply('Conta criada. Em outro computador, digite esta senha no campo "Senha da conta" da lista de servidores.');
      }
      if (sub === 'senha') {
        if (!row?.hasPassword) return ctx.reply('Você ainda não tem senha: /conta criar <senha> <senha>');
        if (!acc.verify(s.name, a)) return ctx.reply('Senha atual incorreta.');
        const bad = validPassword(b);
        if (bad) return ctx.reply(bad);
        acc.setPassword(s.name, b);
        ctx.server.log.info(`${s.name} trocou a senha da conta`);
        return ctx.reply('Senha trocada.');
      }
      return ctx.reply('Uso: /conta, /conta criar <senha> <senha> ou /conta senha <atual> <nova>');
    },
  },
  conta_resetar: {
    usage: 'conta_resetar <jogador>',
    desc: 'tira a senha da conta (o jogador cria outra) e o token do nome',
    async run(ctx) {
      const name = String(ctx.args[0] ?? '');
      if (!name) return ctx.reply('Uso: conta_resetar <jogador>');
      const a = ctx.server.accounts.setPassword(name, null);
      const b = await ctx.server.players.resetAuth(name);
      ctx.reply(a || b ? `Conta de ${name} sem senha e sem token: o próximo login com esse nome fica com ele.` : `${name} não tem conta.`);
    },
  },
  send: {
    usage: 'send <jogador> <mundo>',
    desc: 'leva um jogador para outro mundo',
    async run(ctx, [name, id]) {
      const who = ctx.server.find(name ?? '');
      const w = ctx.server.worlds.get(id ?? '');
      if (!who || !w) return ctx.reply('Uso: /send <jogador online> <mundo existente>');
      await ctx.server.sendToWorld(who, w);
      ctx.reply(`${who.name} levado para "${w.id}".`);
    },
  },
  resetauth: {
    usage: 'resetauth <jogador>',
    desc: 'libera o nome para um novo token',
    async run(ctx, [name]) {
      if (!name) return ctx.reply('Uso: /resetauth <jogador>');
      const ok = await ctx.server.players.resetAuth(name);
      ctx.reply(ok ? `Token de ${name} apagado: o próximo login com esse nome recebe um novo.` : `${name} nunca entrou neste servidor.`);
    },
  },
  save: {
    usage: 'save',
    desc: 'salva o mundo agora',
    async run(ctx) {
      const n = await ctx.server.saveAll();
      ctx.reply(`Mundo salvo (${n} região(ões) gravada(s)).`);
    },
  },
  stop: {
    usage: 'stop',
    desc: 'salva e desliga o servidor',
    async run(ctx) {
      ctx.reply('Desligando o servidor...');
      await ctx.server.stop();
      process.exit(0);
    },
  },
};

const ALIASES = { music: 'musica', som: 'musica', setspawn: 'setworldspawn', hub: 'lobby', mundo: 'world', mundos: 'world', tell: 'msg', w: 'msg' };

/**
 * Executa uma linha de comando (sem a "/"). sender = sessão do jogador ou null para o console/painel.
 * replyTo: para onde vão as respostas (o painel captura); padrão = o jogador ou o log.
 */
export async function runCommand(server, sender, line, replyTo = null) {
  const [raw, ...args] = line.trim().split(/\s+/);
  const name = ALIASES[raw?.toLowerCase()] ?? raw?.toLowerCase();
  const reply = replyTo ?? (sender ? (m) => sender.system(m) : (m) => server.log.info(m));
  // comandos do minigame do mundo do jogador (/ilha, /nota...)
  const game = sender?.world ? server.games.get(sender.world.id) : null;
  if (!COMMANDS[name] && game?.onCommand?.(sender, name, args)) return;
  const cmd = COMMANDS[name];
  const admin = !sender || sender.isOp;
  if (!cmd || (!cmd.public && !admin)) {
    return reply(cmd ? 'Você não tem permissão para esse comando.' : `Comando desconhecido: ${name}. Use /help.`);
  }
  try {
    await cmd.run({ server, sender, reply, admin, args }, args);
  } catch (err) {
    server.log.error(`Comando /${name}: ${err.stack ?? err}`);
    reply('Erro ao executar o comando.');
  }
}
