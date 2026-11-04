// Presets de mundo: o que o painel oferece em "Novo mundo".
// Mundos vazios (terrain_enabled: false) não geram terreno no cliente: tudo o que existe foi
// colocado aqui pelo servidor (e é ele quem guarda). Os nomes de bloco são os do jogo
// (test/fixtures/game-blocks.txt confere).

import { FLOOR, LOBBY_BLOCKS, LOBBY_SPAWN, buildLobby } from './lobby.js';

const SPAWN = [0.5, FLOOR + 1, 0.5];

/** Disco (preenchido) de raio r no plano y. */
async function disc(w, cx, y, cz, r, name) {
  for (let x = -r; x <= r; x++) {
    for (let z = -r; z <= r; z++) {
      if (x * x + z * z <= r * r + r) await w.setBlock(cx + x, y, cz + z, name);
    }
  }
}

async function ring(w, cx, y, cz, r0, r1, name) {
  for (let x = -r1; x <= r1; x++) {
    for (let z = -r1; z <= r1; z++) {
      const d = x * x + z * z;
      if (d <= r1 * r1 + r1 && d > r0 * r0 + r0) await w.setBlock(cx + x, y, cz + z, name);
    }
  }
}

const VOID_META = (server) => ({ terrain_enabled: false, start_time: 0.25, rain_cycle: false, snow_cycle: false, server_spawn: SPAWN, server });

export const PRESETS = {
  normal: {
    label: 'Mundo normal',
    description: 'Terreno gerado pela seed, como no singleplayer.',
    mode: 0,
    type: 0,
  },
  flat: {
    label: 'Superplano',
    description: 'Terreno plano gerado pelo jogo, bom para construir.',
    mode: 1,
    type: 1,
  },
  void: {
    label: 'Vazio',
    description: 'Nada além de uma plataforma de pedra. Para construir do zero (um lobby, por exemplo).',
    mode: 1,
    type: 1,
    meta: VOID_META({ voidY: 0 }),
    async build(w) {
      await w.fill(-4, FLOOR, -4, 4, FLOOR, 4, 'stone');
    },
  },
  lobby: {
    label: 'Lobby',
    description: 'Praça decorada e protegida com 6 portais de entrada para os minigames. Só ops constroem.',
    mode: 1,
    type: 1,
    meta: { ...VOID_META({ protected: true, voidY: 30, portals: [] }), server_spawn: LOBBY_SPAWN },
    async build(w, { worlds }) {
      // portais: um por minigame que já existe (os criados depois ganham um portal livre sozinhos)
      await buildLobby(w, worlds);
    },
  },
  build_battle: {
    label: 'Build Battle',
    description: 'Cada jogador ganha um lote e um tema; no fim do tempo todos visitam e votam.',
    mode: 1,
    type: 1,
    meta: VOID_META({ protected: true, voidY: 30, minigame: { type: 'build_battle' } }),
    async build(w) {
      // área de espera
      await disc(w, 0, FLOOR, 0, 10, 'white_concrete');
      await ring(w, 0, FLOOR, 0, 8, 10, 'light_blue_concrete');
      await w.setBlock(0, FLOOR, 0, 'sea_lantern');
      // lotes: 8 de 15 x 15, em duas fileiras
      const size = 15;
      const plots = [];
      for (let i = 0; i < 8; i++) {
        const x0 = 40 + (i % 4) * (size + 9);
        const z0 = Math.floor(i / 4) * (size + 9) - size;
        await w.fill(x0 - 1, FLOOR, z0 - 1, x0 + size, FLOOR, z0 + size, 'light_gray_concrete');
        await w.fill(x0, FLOOR, z0, x0 + size - 1, FLOOR, z0 + size - 1, 'grass');
        plots.push({ x0, z0 });
      }
      Object.assign(w.settings.minigame, { plots, plotSize: size, floorY: FLOOR, plotHeight: 30 });
    },
  },
  oneblock: {
    label: 'OneBlock',
    description: 'Cada jogador começa sobre um único bloco que volta sempre que é quebrado, cada vez de um tipo.',
    mode: 0,
    type: 1,
    meta: VOID_META({ voidY: 0, minigame: { type: 'oneblock' } }),
    async build(w) {
      await w.fill(-3, FLOOR, -3, 3, FLOOR, 3, 'oak_planks');
      for (const [x, z] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) await w.setBlock(x, FLOOR + 1, z, 'glowstone');
      Object.assign(w.settings.minigame, { origin: [200, FLOOR, 0], spacing: 100, islands: {} });
    },
  },
};

/** Lista para o painel. */
export function presetList() {
  return Object.entries(PRESETS).map(([id, p]) => ({
    id,
    label: p.label,
    description: p.description,
    minigame: p.meta?.server?.minigame?.type ?? null,
  }));
}

/** Todos os nomes de bloco que os presets e minigames usam (o teste confere contra o jogo). */
export const PRESET_BLOCKS = [
  ...LOBBY_BLOCKS,
  'stone', 'smooth_stone', 'quartz_block', 'sea_lantern', 'stone_bricks', 'glowstone', 'obsidian',
  'amethyst_block', 'white_concrete', 'light_blue_concrete', 'light_gray_concrete', 'grass', 'oak_planks', 'air',
];
