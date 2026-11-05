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
//
// Os jogos de partida (arena.js) também viram presets de mundo sozinhos: basta pôr a classe em
// MINIGAMES. O painel monta o formulário de opções a partir de static options.

import { COMMON_OPTIONS } from './arena.js';
import { BuildBattle } from './build_battle.js';
import { BlockParty, Shrinking, Spleef, Tag, TntRun } from './elimination.js';
import { Lobby } from './lobby.js';
import { OneBlock } from './oneblock.js';
import { Plots } from './plots.js';
import { Dropper, Maze, ParkourRace } from './race.js';
import { GoldRush, KingOfTheHill, MiningRush, Quiz, SpeedBuild } from './score.js';
import { Skyblock } from './skyblock.js';

// Os jogos que já existiam: descrição e opções para o painel
BuildBattle.info = { label: 'Build Battle', icon: '✎', color: '#ff66ff', desc: 'Todos constroem o mesmo tema, cada um na sua câmara de vidro; no fim todos visitam e votam.', category: 'Construção', mode: 1 };
BuildBattle.options = {
  minPlayers: { label: 'Jogadores para começar', type: 'number', min: 1, max: 50 },
  countdownSeconds: { label: 'Contagem (s)', type: 'number', min: 3, max: 300 },
  buildSeconds: { label: 'Tempo para construir (s)', type: 'number', min: 30, max: 3600 },
  voteSeconds: { label: 'Tempo de voto por lote (s)', type: 'number', min: 5, max: 120 },
  resultsSeconds: { label: 'Tempo mostrando o resultado (s)', type: 'number', min: 3, max: 60 },
  floorBlock: { label: 'Piso das câmaras', type: 'block' },
  themes: { label: 'Temas', type: 'list', help: 'Um por linha; a rodada sorteia um.' },
};
BuildBattle.hidden = [...(BuildBattle.hidden ?? []), 'plotSize', 'floorY', 'plotHeight'];
OneBlock.info = { label: 'OneBlock', icon: '▣', color: '#55cc55', desc: 'Cada jogador começa sobre um único bloco que volta sempre que é quebrado, cada vez de um tipo.', category: 'Sobrevivência' };
OneBlock.options = { regenDelayMs: { label: 'Tempo até o bloco voltar (ms)', type: 'number', min: 0, max: 5000 } };
Skyblock.info = { label: 'Skyblock', icon: '☁', color: '#88ccff', desc: 'Cada jogador ganha a ilha clássica no vazio: terra, uma árvore, água e lava.', category: 'Sobrevivência' };
Skyblock.options = { blocksPerLevel: { label: 'Blocos colocados por nível da ilha', type: 'number', min: 1, max: 10000 } };
Plots.info = { label: 'Plots', icon: '⌂', color: '#ffaa55', desc: 'Terrenos com dono: /plot auto pega um, /plot add libera para um amigo.', category: 'Sobrevivência' };
Plots.options = {
  maxPlots: { label: 'Terrenos por jogador', type: 'number', min: 1, max: 50 },
  spawnProtection: { label: 'Proteção em volta do spawn (blocos)', type: 'number', min: 0, max: 500 },
  prebuild: { label: 'Ruas já desenhadas em volta do spawn', type: 'number', min: 0, max: 20 },
  starterTree: { label: 'Árvore em cada terreno novo', type: 'bool' },
  roadBlock: { label: 'Bloco das ruas', type: 'block' },
  borderBlock: { label: 'Borda dos terrenos livres', type: 'block' },
  claimedBorderBlock: { label: 'Borda dos terrenos com dono', type: 'block' },
};
Lobby.info = { label: 'Lobby', icon: '★', color: '#ffd700', desc: 'Praça com lojinhas, quiosques e parkour.', category: 'Lobby', mode: 1 };
Lobby.options = {
  parkourReward: { label: 'Moedas no 1º parkour completo', type: 'number', min: 0, max: 100000 },
  parkourRepeat: { label: 'Moedas nas vezes seguintes', type: 'number', min: 0, max: 100000 },
};

export const MINIGAMES = {
  build_battle: BuildBattle,
  oneblock: OneBlock,
  skyblock: Skyblock,
  plots: Plots,
  lobby: Lobby,
  // partidas rápidas (arena.js)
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
};

const KIND = { elimination: 'Eliminação', race: 'Corrida', score: 'Pontos' };

/** É um jogo de partida (arena)? Esses viram preset de mundo sozinhos. */
export const isArena = (Game) => !!Game?.defaults && 'kind' in (Game.info ?? {});

/** Opções que o painel mostra, com rótulo e explicação. */
export function gameOptions(type) {
  const G = MINIGAMES[type];
  if (!G) return {};
  return isArena(G) ? { ...COMMON_OPTIONS, ...G.options } : { ...(G.options ?? {}) };
}

/** Catálogo para o painel e o menu do jogo. */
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

/** Chaves do estado interno que o painel não mostra como opção. */
export function hiddenConfig(type) {
  return new Set(['type', ...(MINIGAMES[type]?.hidden ?? [])]);
}

/** Todos os blocos dos jogos de partida (o teste confere contra o jogo). */
export const ARENA_BLOCKS = [...new Set(Object.values(MINIGAMES).flatMap((G) => G.blocks ?? []))];

export function createMinigame(type, server, world) {
  const Game = MINIGAMES[type];
  return Game ? new Game(server, world) : null;
}
