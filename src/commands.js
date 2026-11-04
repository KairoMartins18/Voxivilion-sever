// Comandos do servidor. Valem no console (sender = null, sempre admin) e no chat com "/" (só ops,
// exceto os marcados como públicos).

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
    run(ctx, args) {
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
  setspawn: {
    usage: 'setspawn [x y z]',
    desc: 'define o ponto de nascimento',
    run(ctx, args) {
      let p;
      if (args.length === 3) p = args.map(Number);
      else if (ctx.sender?.pos) p = [...ctx.sender.pos];
      if (!p || !p.every(Number.isFinite)) return ctx.reply('Uso: /setspawn x y z (ou em jogo, sem argumentos)');
      ctx.server.world.setSpawn(p);
      ctx.reply(`Spawn definido em ${p.map((v) => v.toFixed(1)).join(' ')}.`);
    },
  },
  time: {
    usage: 'time <set|add> <valor|day|noon|night|midnight>',
    desc: 'muda a hora (0..1)',
    run(ctx, [sub, val]) {
      const named = { day: 0.05, noon: 0.25, night: 0.55, midnight: 0.75 };
      const w = ctx.server.world;
      const v = named[val] ?? Number(val);
      if (!['set', 'add'].includes(sub) || !Number.isFinite(v)) {
        return ctx.reply(`Hora atual: ${w.time.toFixed(3)}. Uso: /time <set|add> <valor|day|noon|night|midnight>`);
      }
      w.time = (((sub === 'set' ? v : w.time + v) % 1) + 1) % 1;
      ctx.server.broadcast({ t: 'time', v: w.time });
      ctx.reply(`Hora definida para ${w.time.toFixed(3)}.`);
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

/** Executa uma linha de comando (sem a "/"). sender = sessão do jogador ou null para o console. */
export async function runCommand(server, sender, line) {
  const [name, ...args] = line.trim().split(/\s+/);
  const reply = sender ? (m) => sender.system(m) : (m) => server.log.info(m);
  const cmd = COMMANDS[name?.toLowerCase()];
  const admin = !sender || sender.isOp;
  if (!cmd || (!cmd.public && !admin)) {
    return reply(cmd ? 'Você não tem permissão para esse comando.' : `Comando desconhecido: ${name}. Use /help.`);
  }
  try {
    await cmd.run({ server, sender, reply, admin }, args);
  } catch (err) {
    server.log.error(`Comando /${name}: ${err.stack ?? err}`);
    reply('Erro ao executar o comando.');
  }
}
