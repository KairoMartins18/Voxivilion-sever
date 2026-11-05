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

import { COMMON_OPTIONS } from './arena.js';
import { BuildBattle } from './build_battle.js';
import { BlockParty, Shrinking, Spleef, Tag, TntRun } from './elimination.js';
import { Lobby } from './lobby.js';
import { OneBlock } from './oneblock.js';
import { BridgeRace, GlassBridge, HideSeek, LavaRise, Minefield, MusicalChairs, PaintFloor, RedLight, Simon, WhackAMole } from './party.js';
import { Plots } from './plots.js';
import { Dropper, Maze, ParkourRace } from './race.js';
import { GoldRush, KingOfTheHill, MiningRush, Quiz, SpeedBuild } from './score.js';
import { Skyblock } from './skyblock.js';

export const MINIGAMES = {
  build_battle: BuildBattle,
  oneblock: OneBlock,
  skyblock: Skyblock,
  plots: Plots,
  lobby: Lobby,
  // partidas rápidas (arena.js): cada uma vira um preset de mundo sozinha
  spleef: Spleef,
  tnt_run: TntRun,
  block_party: BlockParty,
  shrinking: Shrinking,
  tag: Tag,
  parkour_race: ParkourRace,
  maze: Maze,
  dropper: Dropper,
  king_hill: KingOfTheHill,
  gold_rush: GoldRush,
  mining_rush: MiningRush,
  speed_build: SpeedBuild,
  quiz: Quiz,
  lava_rise: LavaRise,
  bridge_race: BridgeRace,
  whack_a_mole: WhackAMole,
  simon: Simon,
  hide_seek: HideSeek,
  paint_floor: PaintFloor,
  musical_chairs: MusicalChairs,
  glass_bridge: GlassBridge,
  red_light: RedLight,
  minefield: Minefield,
};

const KIND = { elimination: 'Eliminação', race: 'Corrida', score: 'Pontos' };

/** É um jogo de partida (arena)? Esses viram preset de mundo sozinhos. */
export const isArena = (Game) => !!Game?.defaults && 'kind' in (Game.info ?? {});

/** Nome do jogo para mostrar (painel, menus, portais). */
export const gameLabel = (type) => MINIGAMES[type]?.info?.label ?? null;

/** Opções que o painel mostra, com rótulo e explicação. */
export function gameOptions(type) {
  const G = MINIGAMES[type];
  if (!G) return {};
  return isArena(G) ? { ...COMMON_OPTIONS, ...G.options } : { ...(G.options ?? {}) };
}

/** Catálogo (painel e menu do jogo). */
export function catalog() {
  return Object.entries(MINIGAMES).map(([type, G]) => {
    const i = G.info ?? {};
    return {
      type,
      label: i.label ?? type,
      icon: i.icon ?? '◆',
      color: i.color ?? '#55ccff',
      desc: i.desc ?? '',
      category: i.category ?? KIND[i.kind] ?? 'Outros',
      mode: i.mode ?? 0,
      solo: !!i.solo,
      arena: isArena(G),
      minPlayers: G.defaults?.minPlayers ?? 2,
    };
  });
}

/** Todos os blocos dos jogos de partida (o teste confere contra o jogo). */
export const ARENA_BLOCKS = [...new Set(Object.values(MINIGAMES).flatMap((G) => G.blocks ?? []))];

/** Chaves do estado interno que o painel não mostra como opção. */
export function hiddenConfig(type) {
  return new Set(['type', ...(MINIGAMES[type]?.hidden ?? [])]);
}

export function createMinigame(type, server, world) {
  const Game = MINIGAMES[type];
  return Game ? new Game(server, world) : null;
}
