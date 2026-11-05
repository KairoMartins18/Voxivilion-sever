// Minigames: cada um roda num mundo (meta.json -> server.minigame.type) e recebe os eventos dos
// jogadores daquele mundo. Ganchos opcionais (o servidor chama se existirem):
//   onJoin(s) / onLeave(s)          entrou ou saiu do mundo
//   onMove(s)                       depois de cada movimento aceito
//   canEdit(s, x, y, z, nome)       undefined = regras normais; null = pode; texto = motivo da recusa
//   afterEdit(s, x, y, z, nome)     edição aceita e gravada
//   onChat(s, texto) -> bool        true = a mensagem foi usada pelo jogo (não vai para o chat)
//   onCommand(s, nome, args) -> bool
//   respawnPoint(s) / onVoid(s)     onde renascer / caiu no vazio
//   tick(dt), status(), stop()

import { BuildBattle } from './build_battle.js';
import { Lobby } from './lobby.js';
import { OneBlock } from './oneblock.js';
import { Plots } from './plots.js';
import { Skyblock } from './skyblock.js';

export const MINIGAMES = {
  build_battle: BuildBattle,
  oneblock: OneBlock,
  skyblock: Skyblock,
  plots: Plots,
  lobby: Lobby,
};

/** Chaves do estado interno que o painel não mostra como opção. */
export function hiddenConfig(type) {
  return new Set(['type', ...(MINIGAMES[type]?.hidden ?? [])]);
}

export function createMinigame(type, server, world) {
  const Game = MINIGAMES[type];
  return Game ? new Game(server, world) : null;
}
