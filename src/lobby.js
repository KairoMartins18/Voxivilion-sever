// Lobby: praça flutuante decorada com portais que servem de entrada para os minigames.
// Cada portal guarda a posição da moldura ("frame") em meta.json; assim o servidor consegue
// redesenhá-la com o visual do destino quando o portal é ligado, trocado ou desligado.

export const FLOOR = 64;
export const LOBBY_SPAWN = [0.5, FLOOR + 1, 10.5];
const R = 24; // raio da praça

/** Vagas de portal: duas ao norte, duas a leste, duas a oeste (o sul é a chegada). */
const SLOTS = [
  [-7, -19, 'x'],
  [7, -19, 'x'],
  [19, -7, 'z'],
  [19, 7, 'z'],
  [-19, -7, 'z'],
  [-19, 7, 'z'],
];

const RAINBOW = ['red_concrete', 'orange_concrete', 'yellow_concrete', 'lime_concrete', 'light_blue_concrete', 'blue_concrete', 'purple_concrete', 'magenta_concrete'];

// Visual de cada portal. part: base (chão sob a moldura), mat (tapete na frente e atrás), post
// (colunas, y 1..5 acima do chão), lintel (verga, y 5), crown (y 6), top (y 7), side (colunas
// laterais, y 1..3). i: posição ao longo da moldura (-3..3); y: altura acima do chão.
const THEMES = {
  // sem destino: moldura escura, sem luz
  empty(part, i, y) {
    return { base: 'obsidian', mat: 'polished_deepslate', post: 'blackstone', lintel: 'polished_deepslate', crown: 'air', top: 'air', side: 'air' }[part];
  },
  // mundo comum (sem minigame): pedra com musgo
  world(part, i, y) {
    switch (part) {
      case 'base': return 'mossy_stone_bricks';
      case 'mat': return 'moss_block';
      case 'post': return y === 3 ? 'sea_lantern' : 'stone_bricks';
      case 'lintel': return 'chiseled_stone_bricks';
      case 'crown': return i === 0 ? 'mossy_stone_bricks' : 'air';
      case 'top': return 'glowstone';
      case 'side': return y === 1 ? 'moss_block' : y === 2 ? 'stone_bricks_wall' : 'glowstone';
    }
  },
  // Build Battle: moldura de arco-íris
  build_battle(part, i, y) {
    switch (part) {
      case 'base': return 'white_concrete';
      case 'mat': return RAINBOW[(i + 4) % RAINBOW.length];
      case 'post': return RAINBOW[(i < 0 ? y - 1 : RAINBOW.length - y) % RAINBOW.length];
      case 'lintel': return RAINBOW[(i + 6) % RAINBOW.length];
      case 'crown': return 'light_blue_stained_glass';
      case 'top': return 'sea_lantern';
      case 'side': return y === 3 ? 'sea_lantern' : 'white_concrete';
    }
  },
  // OneBlock: tronco e folhas, com o "bloco único" de grama flutuando em cima
  oneblock(part, i, y) {
    switch (part) {
      case 'base': return 'oak_planks';
      case 'mat': return 'grass';
      case 'post': return y === 3 ? 'glowstone' : 'oak_log';
      case 'lintel': return 'oak_log';
      case 'crown': return 'oak_leaves';
      case 'top': return 'grass';
      case 'side': return y === 1 ? 'oak_leaves' : y === 2 ? 'poppy' : 'air';
    }
  },
  // outro minigame qualquer: ametista
  game(part, i, y) {
    switch (part) {
      case 'base': return 'purpur';
      case 'mat': return 'amethyst_block';
      case 'post': return y === 3 ? 'sea_lantern' : 'purpur';
      case 'lintel': return 'amethyst_block';
      case 'crown': return i === 0 ? 'amethyst_block' : 'air';
      case 'top': return 'glowstone';
      case 'side': return y === 3 ? 'glowstone' : 'purpur';
    }
  },
};

/** Moldura válida (vinda do meta.json ou do painel)? */
export function isFrame(f) {
  const int = (v) => Number.isInteger(v) && Math.abs(v) <= 30_000_000;
  return !!f && typeof f === 'object' && int(f.x) && int(f.z) && (f.y === undefined || int(f.y)) && (f.axis === 'x' || f.axis === 'z');
}

/** Tema do portal conforme o mundo de destino (null = sem destino). */
export function themeFor(target) {
  if (!target) return 'empty';
  const mg = target.settings?.minigame?.type;
  if (!mg) return 'world';
  return THEMES[mg] ? mg : 'game';
}

/** Blocos da moldura [[x, y, z, nome], ...]; a abertura (3 x 4) fica sempre livre. */
export function portalBlocks(frame, theme) {
  const t = THEMES[theme] ?? THEMES.empty;
  const { x, z, axis } = frame;
  const fy = frame.y ?? FLOOR;
  const at = (i, d, y, name) => (axis === 'x' ? [x + i, fy + y, z + d, name] : [x + d, fy + y, z + i, name]);
  const out = [];
  for (let i = -2; i <= 2; i++) out.push(at(i, 0, 0, t('base', i, 0)));
  for (let i = -1; i <= 1; i++) for (const d of [-1, 1]) out.push(at(i, d, 0, t('mat', i, 0)));
  for (const i of [-2, 2]) for (let y = 1; y <= 4; y++) out.push(at(i, 0, y, t('post', i, y)));
  for (let i = -2; i <= 2; i++) out.push(at(i, 0, 5, Math.abs(i) === 2 ? t('post', i, 5) : t('lintel', i, 5)));
  for (let i = -1; i <= 1; i++) for (let y = 1; y <= 4; y++) out.push(at(i, 0, y, 'air'));
  for (let i = -1; i <= 1; i++) out.push(at(i, 0, 6, t('crown', i, 6)));
  out.push(at(0, 0, 7, t('top', 0, 7)));
  for (const i of [-3, 3]) for (let y = 1; y <= 3; y++) out.push(at(i, 0, y, t('side', i, y)));
  return out;
}

/** Caixa que o servidor confere: a abertura, com 1 bloco de folga para cada lado. */
// (a abertura tem 3 de largura e a folga é 1 de cada lado: dá 3 x 3 nos dois sentidos)
function portalBox({ x, z, y = FLOOR }) {
  return { min: [x - 1, y + 1, z - 1], max: [x + 1, y + 4, z + 1] };
}

/** Portal (como fica em meta.json) para a vaga, ligado ao mundo target (ou a nada). */
export function makePortal(frame, target, label) {
  return { label: label || target?.meta?.name || '', target: target?.id ?? '', ...portalBox(frame), frame: { ...frame } };
}

async function put(w, list) {
  for (const [x, y, z, b] of list) await w.setBlock(x, y, z, b);
}

function discBlocks(cx, y, cz, r0, r1, name, out) {
  for (let x = -r1; x <= r1; x++) {
    for (let z = -r1; z <= r1; z++) {
      const d = x * x + z * z;
      if (d <= r1 * r1 + r1 && (r0 < 0 || d > r0 * r0 + r0)) out.push([cx + x, y, cz + z, name]);
    }
  }
  return out;
}

/** Arvorezinha de 4 de altura com copa redonda. */
function tree(x, z, log, leaves, out) {
  for (let y = 1; y <= 4; y++) out.push([x, FLOOR + y, z, log]);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = 3; dy <= 6; dy++) {
        const r = dy === 6 ? 1 : dy === 3 ? 1.6 : 2.3;
        if (dx * dx + dz * dz > r * r) continue;
        if (dx === 0 && dz === 0 && dy <= 4) continue;
        out.push([x + dx, FLOOR + dy, z + dz, leaves]);
      }
    }
  }
}

const FLOWERS = ['poppy', 'dandelion', 'red_tulip', 'pink_tulip', 'cornflower', 'allium', 'oxeye_daisy', 'blue_orchid', 'tall_grass'];

/**
 * Monta o lobby no mundo w. worlds: os outros mundos (objetos World), na ordem de criação;
 * os minigames ganham os primeiros portais.
 */
export async function buildLobby(w, worlds) {
  const b = [];
  // ilha flutuante: cone invertido por baixo da praça
  const under = [[1, R - 1, 'stone_bricks'], [2, R - 4, 'stone'], [3, R - 8, 'stone'], [4, R - 13, 'cobblestone'], [5, R - 18, 'cobblestone']];
  for (const [dy, r, name] of under) discBlocks(0, FLOOR - dy, 0, -1, r, name, b);
  // piso: pedra lisa, borda de quartzo, anel de caminho ligando os portais
  discBlocks(0, FLOOR, 0, -1, R, 'smooth_stone', b);
  discBlocks(0, FLOOR, 0, R - 2, R, 'quartz_block', b);
  discBlocks(0, FLOOR, 0, 17, 18, 'polished_andesite', b);
  discBlocks(0, FLOOR, 0, 5, 6, 'polished_andesite', b);
  // caminhos em cruz da fonte até o anel (o sul leva ao ponto de chegada)
  for (let r = 7; r <= 17; r++) {
    for (let k = -1; k <= 1; k++) {
      b.push([k, FLOOR, -r, 'polished_diorite'], [k, FLOOR, r, 'polished_diorite'], [r, FLOOR, k, 'polished_diorite'], [-r, FLOOR, k, 'polished_diorite']);
    }
  }
  // mureta na borda
  discBlocks(0, FLOOR + 1, 0, R - 1, R, 'stone_bricks_wall', b);
  // fonte central: bacia de quartzo, água e coluna com luz
  discBlocks(0, FLOOR, 0, -1, 3, 'prismarine', b);
  discBlocks(0, FLOOR + 1, 0, 2, 3, 'quartz_block_slab', b);
  discBlocks(0, FLOOR + 1, 0, -1, 2, 'water', b);
  for (let y = 1; y <= 3; y++) b.push([0, FLOOR + y, 0, 'quartz_block_pillar']);
  b.push([0, FLOOR + 4, 0, 'sea_lantern']);
  // canteiros com árvore nas diagonais
  const diag = [[11, 11], [-11, 11], [11, -11], [-11, -11]];
  diag.forEach(([cx, cz], n) => {
    discBlocks(cx, FLOOR, cz, -1, 3, 'grass', b);
    discBlocks(cx, FLOOR, cz, 2, 3, 'polished_quartz_block', b);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (dx * dx + dz * dz > 6 || (dx === 0 && dz === 0) || (dx + dz + n) % 2) continue;
        b.push([cx + dx, FLOOR + 1, cz + dz, FLOWERS[(Math.abs(dx * 3 + dz * 5) + n) % FLOWERS.length]]);
      }
    }
    tree(cx, cz, n % 2 ? 'birch_log' : 'oak_log', n % 2 ? 'birch_leaves' : 'oak_leaves', b);
  });
  // postes de luz na borda, entre os portais
  for (const [x, z] of [[0, -21], [21, 0], [-21, 0], [15, 15], [-15, 15], [15, -15], [-15, -15], [5, 21], [-5, 21]]) {
    b.push([x, FLOOR + 1, z, 'stone_bricks'], [x, FLOOR + 2, z, 'stone_bricks_wall'], [x, FLOOR + 3, z, 'stone_bricks_wall'], [x, FLOOR + 4, z, 'glowstone']);
  }
  // chegada: um tapete dourado onde o jogador nasce
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) b.push([dx, FLOOR, 10 + dz, dx || dz ? 'polished_quartz_block' : 'gold_block']);
  await put(w, b);

  // portais: minigames primeiro, depois os outros mundos, o resto fica apagado
  const order = [...worlds.filter((o) => o.settings?.minigame), ...worlds.filter((o) => !o.settings?.minigame)];
  const portals = [];
  for (let i = 0; i < SLOTS.length; i++) {
    const [x, z, axis] = SLOTS[i];
    const frame = { x, z, axis, y: FLOOR };
    const target = order[i] ?? null;
    await put(w, portalBlocks(frame, themeFor(target)));
    portals.push(makePortal(frame, target, target ? portalLabel(target) : `Portal ${i + 1}`));
  }
  w.settings.portals = portals;
}

/** Nome mostrado ao passar: o do minigame, se houver. */
export function portalLabel(target) {
  const mg = target.settings?.minigame?.type;
  return MINIGAME_LABELS[mg] ?? target.meta?.name ?? target.id;
}

const MINIGAME_LABELS = { build_battle: 'Build Battle', oneblock: 'OneBlock' };

export const LOBBY_BLOCKS = [
  'stone', 'stone_bricks', 'cobblestone', 'smooth_stone', 'quartz_block', 'polished_quartz_block', 'quartz_block_slab', 'quartz_block_pillar',
  'polished_andesite', 'polished_diorite', 'stone_bricks_wall', 'prismarine', 'water', 'sea_lantern', 'glowstone', 'gold_block', 'grass',
  'oak_log', 'oak_leaves', 'birch_log', 'birch_leaves', ...FLOWERS,
  'obsidian', 'polished_deepslate', 'blackstone', 'mossy_stone_bricks', 'moss_block', 'chiseled_stone_bricks', 'white_concrete', ...RAINBOW,
  'light_blue_stained_glass', 'oak_planks', 'purpur', 'amethyst_block', 'air',
];
