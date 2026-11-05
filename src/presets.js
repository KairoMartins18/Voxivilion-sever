// Presets de mundo: o que o painel oferece em "Novo mundo".
// Mundos vazios (terrain_enabled: false) não geram terreno no cliente: tudo o que existe foi
// colocado aqui pelo servidor (e é ele quem guarda). Os nomes de bloco são os do jogo
// (test/fixtures/game-blocks.txt confere).

import { LOBBY_BLOCKS, LOBBY_SPAWN, buildLobby } from './lobby_build.js';
import { ARENA_BLOCKS, MINIGAMES, isArena } from './minigames/index.js';

const FLOOR = 64;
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

/**
 * Moldura de portal virada para o centro, com a abertura (3 x 4) livre para passar.
 * Devolve a zona que o servidor confere em cada movimento.
 */
async function portalFrame(w, cx, cz, axis, target, label) {
  // axis "x": a moldura se estende em x (portal na frente/atrás, z fixo); "z": o contrário
  const along = (i) => (axis === 'x' ? [cx + i, cz] : [cx, cz + i]);
  for (let i = -2; i <= 2; i++) {
    for (let y = FLOOR + 1; y <= FLOOR + 6; y++) {
      const edge = Math.abs(i) === 2 || y === FLOOR + 6;
      const [x, z] = along(i);
      if (edge) await w.setBlock(x, y, z, 'obsidian');
    }
    const [x, z] = along(i);
    await w.setBlock(x, FLOOR, z, Math.abs(i) < 2 ? 'amethyst_block' : 'obsidian');
  }
  const [gx, gz] = along(0);
  await w.setBlock(gx, FLOOR + 7, gz, 'glowstone');
  const [ax, az] = along(-1);
  const [bx, bz] = along(1);
  return {
    label,
    target,
    // a abertura, com 1 bloco de folga para cada lado (quem passa rápido não pula a zona)
    min: [Math.min(ax, bx) - (axis === 'z' ? 1 : 0), FLOOR + 1, Math.min(az, bz) - (axis === 'x' ? 1 : 0)],
    max: [Math.max(ax, bx) + (axis === 'z' ? 1 : 0), FLOOR + 4, Math.max(az, bz) + (axis === 'x' ? 1 : 0)],
  };
}

/**
 * Câmara do Build Battle: piso (x0..x0+size-1, z0..z0+size-1) em FLOOR, moldura de quartzo,
 * paredes e teto de vidro, colunas nos cantos e luzes no alto. O jogador constrói só no miolo.
 */
async function buildChamber(w, x0, z0, size, height, floor) {
  const x1 = x0 + size - 1;
  const z1 = z0 + size - 1;
  const top = FLOOR + height + 1;
  await w.fill(x0 - 1, FLOOR - 1, z0 - 1, x1 + 1, FLOOR - 1, z1 + 1, 'stone');
  await w.fill(x0 - 1, FLOOR, z0 - 1, x1 + 1, FLOOR, z1 + 1, 'quartz_block');
  await w.fill(x0, FLOOR, z0, x1, FLOOR, z1, floor);
  for (let y = FLOOR + 1; y < top; y++) {
    const stripe = (y - FLOOR) % 6 === 0 ? 'light_blue_stained_glass' : 'glass';
    for (let x = x0 - 1; x <= x1 + 1; x++) {
      await w.setBlock(x, y, z0 - 1, stripe);
      await w.setBlock(x, y, z1 + 1, stripe);
    }
    for (let z = z0; z <= z1; z++) {
      await w.setBlock(x0 - 1, y, z, stripe);
      await w.setBlock(x1 + 1, y, z, stripe);
    }
    for (const [x, z] of [[x0 - 1, z0 - 1], [x1 + 1, z0 - 1], [x0 - 1, z1 + 1], [x1 + 1, z1 + 1]]) await w.setBlock(x, y, z, 'quartz_block');
  }
  await w.fill(x0 - 1, top, z0 - 1, x1 + 1, top, z1 + 1, 'glass');
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (const z of [z0 - 1, z1 + 1]) await w.setBlock(x, top, z, (x - x0) % 5 === 0 ? 'sea_lantern' : 'quartz_block');
  }
  for (let z = z0; z <= z1; z++) {
    for (const x of [x0 - 1, x1 + 1]) await w.setBlock(x, top, z, (z - z0) % 5 === 0 ? 'sea_lantern' : 'quartz_block');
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
  city: {
    label: 'Cidade',
    description: 'A cidade do jogo: ruas, prédios e quarteirões gerados pela seed. Sobrevivência.',
    mode: 0,
    type: 2,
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
    label: 'Lobby grande',
    description: 'Praça com o logo do Voxelion, lojinhas (emblemas, títulos, cores, skins, patentes), quiosques, jardins, parkour e portais. Só ops constroem.',
    mode: 1,
    type: 1,
    meta: { ...VOID_META({ protected: true, voidY: 40, portals: [], minigame: { type: 'lobby' } }), server_spawn: LOBBY_SPAWN },
    async build(w, { worlds }) {
      const { zones, parkour, portals } = await buildLobby(w, { worlds });
      Object.assign(w.settings.minigame, { zones, parkour });
      w.settings.portals = portals;
    },
  },
  lobby_simple: {
    label: 'Lobby simples',
    description: 'Praça pequena e protegida com 3 portais para os outros mundos. Só ops constroem.',
    mode: 1,
    type: 1,
    meta: VOID_META({ protected: true, voidY: 30, portals: [] }),
    async build(w, { worlds }) {
      await disc(w, 0, FLOOR, 0, 18, 'smooth_stone');
      await ring(w, 0, FLOOR, 0, 15, 18, 'quartz_block');
      await ring(w, 0, FLOOR, 0, 3, 4, 'quartz_block');
      await disc(w, 0, FLOOR, 0, 1, 'sea_lantern');
      for (let a = 0; a < 8; a++) {
        const x = Math.round(Math.cos((a * Math.PI) / 4) * 17);
        const z = Math.round(Math.sin((a * Math.PI) / 4) * 17);
        await w.fill(x, FLOOR + 1, z, x, FLOOR + 3, z, 'stone_bricks');
        await w.setBlock(x, FLOOR + 4, z, 'glowstone');
      }
      // até 3 portais: norte, leste, oeste; ligados aos mundos que já existiam ao criar
      const spots = [
        [0, -14, 'x'],
        [14, 0, 'z'],
        [-14, 0, 'z'],
      ];
      const portals = [];
      for (let i = 0; i < spots.length; i++) {
        const target = worlds[i] ?? '';
        portals.push(await portalFrame(w, spots[i][0], spots[i][1], spots[i][2], target, target || `Portal ${i + 1}`));
      }
      w.settings.portals = portals;
    },
  },
  build_battle: {
    label: 'Build Battle',
    description: 'Câmaras de vidro de 21×21 flutuando no vazio (como no Hypixel): cada jogador constrói na sua com o mesmo tema; no fim todos visitam e votam.',
    mode: 1,
    type: 1,
    meta: VOID_META({ protected: true, voidY: 30, minigame: { type: 'build_battle' } }),
    async build(w) {
      // sala de espera
      await disc(w, 0, FLOOR, 0, 12, 'white_concrete');
      await ring(w, 0, FLOOR, 0, 10, 12, 'light_blue_concrete');
      await ring(w, 0, FLOOR + 1, 0, 11, 12, 'light_blue_stained_glass');
      await w.setBlock(0, FLOOR, 0, 'sea_lantern');
      for (const [x, z] of [[9, 0], [-9, 0], [0, 9], [0, -9]]) {
        await w.fill(x, FLOOR + 1, z, x, FLOOR + 3, z, 'quartz_block');
        await w.setBlock(x, FLOOR + 4, z, 'sea_lantern');
      }
      // câmaras: 12, em 3 fileiras de 4, a leste da sala de espera
      const size = 21;
      const height = 24;
      const plots = [];
      for (let i = 0; i < 12; i++) {
        const x0 = 40 + (i % 4) * (size + 11);
        const z0 = Math.floor(i / 4) * (size + 11) - 48;
        await buildChamber(w, x0, z0, size, height, 'grass');
        plots.push({ x0, z0 });
      }
      Object.assign(w.settings.minigame, { plots, plotSize: size, floorY: FLOOR, plotHeight: height, chambers: true });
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
  skyblock: {
    label: 'Skyblock',
    description: 'Cada jogador ganha a ilha clássica no vazio: terra, uma árvore, água e lava. Sobrevivência.',
    mode: 0,
    type: 1,
    meta: VOID_META({ voidY: 0, minigame: { type: 'skyblock' } }),
    async build(w) {
      await w.fill(-3, FLOOR, -3, 3, FLOOR, 3, 'oak_planks');
      for (const [x, z] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) await w.setBlock(x, FLOOR + 1, z, 'glowstone');
      Object.assign(w.settings.minigame, { origin: [0, FLOOR, 200], spacing: 120, islands: {} });
    },
  },
  plots: {
    label: 'Sobrevivência com plots',
    description: 'O mundo normal do jogo (árvores, vilas, cavernas, minérios) com terrenos de 64×64 para cada jogador. /plot auto pega um; a natureza em volta é livre.',
    mode: 0,
    type: 0,
    meta: { server: { minigame: { type: 'plots', terrain: true, plotSize: 64, road: 0, maxPlots: 2, spawnProtection: 24 } } },
  },
  plots_flat: {
    label: 'Plots no superplano',
    description: 'Superplano com ruas e terrenos de 32×32 (só construção, sem recursos naturais).',
    mode: 0,
    type: 1,
    // o superplano do jogo tem a grama em y = 54; o spawn fica no cruzamento de ruas perto de 0, 0
    meta: { start_time: 0.25, server_spawn: [-2.5, 55, -2.5], server: { minigame: { type: 'plots' } } },
  },
};

/**
 * Sala de espera dos jogos de partida, em volta do spawn (0, 65, 0): piso com a cor do jogo, cerca
 * de vidro baixa e postes de luz. A arena o próprio jogo monta (e remonta a cada partida).
 */
async function waitingRoom(w, accent) {
  await disc(w, 0, FLOOR, 0, 9, 'white_concrete');
  await ring(w, 0, FLOOR, 0, 7, 9, accent);
  await ring(w, 0, FLOOR + 1, 0, 8, 9, 'glass');
  await w.setBlock(0, FLOOR, 0, 'sea_lantern');
  for (const [x, z] of [[6, 0], [-6, 0], [0, 6], [0, -6]]) {
    await w.fill(x, FLOOR + 1, z, x, FLOOR + 2, z, 'quartz_block');
    await w.setBlock(x, FLOOR + 3, z, 'sea_lantern');
  }
  // passarela até a arena (em z = 60): quem espera já vê o jogo
  await w.fill(-1, FLOOR, 10, 1, FLOOR, 30, 'smooth_stone');
}

const ACCENTS = ['light_blue_concrete', 'lime_concrete', 'pink_concrete', 'orange_concrete', 'yellow_concrete', 'purple_concrete', 'cyan_concrete', 'red_concrete'];

// cada jogo de partida vira um preset (mundo vazio, protegido, com a sala de espera)
Object.entries(MINIGAMES).forEach(([type, G], i) => {
  if (!isArena(G) || PRESETS[type]) return;
  PRESETS[type] = {
    label: G.info.label,
    description: G.info.desc,
    mode: G.info.mode ?? 0,
    type: 1,
    meta: VOID_META({ protected: true, voidY: 10, minigame: { type } }),
    arena: true,
    async build(w) {
      await waitingRoom(w, ACCENTS[i % ACCENTS.length]);
    },
  };
});

/** Lista para o painel. */
export function presetList() {
  return Object.entries(PRESETS).map(([id, p]) => ({
    id,
    label: p.label,
    description: p.description,
    minigame: p.meta?.server?.minigame?.type ?? null,
    arena: !!p.arena,
  }));
}

/** Todos os nomes de bloco que os presets e minigames usam (o teste confere contra o jogo). */
export const PRESET_BLOCKS = [
  ...ARENA_BLOCKS, 'cyan_concrete', 'orange_concrete', 'yellow_concrete', 'purple_concrete', 'red_concrete', 'pink_concrete', 'lime_concrete',
  'stone', 'smooth_stone', 'quartz_block', 'sea_lantern', 'stone_bricks', 'glowstone', 'obsidian',
  'amethyst_block', 'white_concrete', 'light_blue_concrete', 'light_gray_concrete', 'grass', 'oak_planks', 'air',
  // skyblock e plots
  'dirt', 'sand', 'water', 'lava', 'bedrock', 'oak_log', 'oak_leaves',
  'polished_andesite', 'smooth_stone_slab', 'bricks_slab',
  ...LOBBY_BLOCKS,
  // câmaras do Build Battle e os pisos que o jogador pode escolher
  'glass', 'light_blue_stained_glass', 'white_concrete', 'light_blue_concrete',
  'moss_block', 'podzol', 'sand', 'red_sand', 'snow', 'packed_ice', 'netherrack', 'end_stone', 'oak_planks', 'dark_oak_planks',
  'stone_bricks', 'quartz_block', 'black_concrete', 'blue_concrete', 'pink_concrete', 'lime_concrete', 'terracotta', 'purpur', 'clay', 'mud',
];
