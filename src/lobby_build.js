// Monta o lobby grande (preset "lobby"): praça redonda com fonte, o logo VOXELION em blocos
// flutuando atrás dos portais, lojinhas em volta (cada uma abre uma parte da loja ao chegar no
// balcão), quiosques de jogos/perfil/bônus diário, jardins com árvores, postes de luz e um parkour
// suspenso no vazio. Tudo é colocado pelo servidor (mundo vazio) e as zonas ficam no meta.json.

export const FLOOR = 64;
export const RADIUS = 48;
export const LOBBY_SPAWN = [0.5, FLOOR + 1, 16.5];

// fonte 5 x 7 do logo
const FONT = {
  V: ['1...1', '1...1', '1...1', '1...1', '1...1', '.1.1.', '..1..'],
  O: ['.111.', '1...1', '1...1', '1...1', '1...1', '1...1', '.111.'],
  X: ['1...1', '1...1', '.1.1.', '..1..', '.1.1.', '1...1', '1...1'],
  E: ['11111', '1....', '1....', '1111.', '1....', '1....', '11111'],
  L: ['1....', '1....', '1....', '1....', '1....', '1....', '11111'],
  I: ['11111', '..1..', '..1..', '..1..', '..1..', '..1..', '11111'],
  N: ['1...1', '11..1', '1.1.1', '1..11', '1...1', '1...1', '1...1'],
};

/** Junta os blocos numa lista e grava de uma vez (mais rápido que um por um). */
class Builder {
  constructor() {
    this.map = new Map();
  }
  set(x, y, z, b) {
    this.map.set(`${x},${y},${z}`, [x, y, z, b]);
  }
  fill(x0, y0, z0, x1, y1, z1, b) {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++)
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
        for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) this.set(x, y, z, b);
  }
  disc(cx, y, cz, r, b, r0 = -1) {
    for (let x = -r; x <= r; x++)
      for (let z = -r; z <= r; z++) {
        const d = x * x + z * z;
        if (d <= r * r + r && d > r0 * r0 + r0) this.set(cx + x, y, cz + z, b);
      }
  }
  async write(w) {
    for (const [x, y, z, b] of this.map.values()) await w.setBlock(x, y, z, b);
  }
}

function tree(B, x, z, leaves = 'oak_leaves', log = 'oak_log') {
  const y = FLOOR + 1;
  B.set(x, FLOOR, z, 'grass');
  for (let dy = 0; dy < 5; dy++) B.set(x, y + dy, z, log);
  for (let dy = 2; dy <= 5; dy++) {
    const r = dy <= 3 ? 2 : 1;
    for (let lx = -r; lx <= r; lx++)
      for (let lz = -r; lz <= r; lz++) {
        if (Math.abs(lx) === r && Math.abs(lz) === r && (r === 2 || dy === 5)) continue;
        if (lx === 0 && lz === 0 && dy < 5) continue;
        B.set(x + lx, y + dy, z + lz, leaves);
      }
  }
}

/** O logo: letras 2x, em pé no plano z, degradê ciano -> roxo, com sombra roxa atrás. */
function logo(B, zFront, yBase) {
  const word = 'VOXELION';
  const S = 2;
  const width = word.length * 6 * S - S;
  const x0 = -Math.floor(width / 2);
  const rows = 7;
  const rowBlock = (r) => (r <= 1 ? 'light_blue_concrete' : r <= 3 ? 'cyan_concrete' : r <= 4 ? 'blue_concrete' : 'purple_concrete');
  [...word].forEach((ch, i) => {
    const g = FONT[ch];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < 5; c++) {
        if (g[r][c] !== '1') continue;
        for (let sx = 0; sx < S; sx++)
          for (let sy = 0; sy < S; sy++) {
            const x = x0 + (i * 6 + c) * S + sx;
            const y = yBase + (rows - 1 - r) * S + sy;
            B.set(x, y, zFront, rowBlock(r));
            B.set(x + 1, y - 1, zFront - 1, 'magenta_concrete'); // sombra
          }
      }
    }
  });
  // cristais flutuando em volta, como no logo
  for (const [x, y] of [[x0 - 4, yBase + 10], [x0 + width + 3, yBase + 3], [x0 + 20, yBase + 17], [x0 + width - 18, yBase - 4], [x0 - 2, yBase - 3], [x0 + width + 1, yBase + 15]]) {
    B.set(x, y, zFront + 1, 'amethyst_block');
    B.set(x, y + 1, zFront + 1, 'light_blue_stained_glass');
  }
}

/**
 * Lojinha virada para o centro. (x, z) = meio da frente. Devolve a zona do balcão.
 * colors: [toldo, parede, vidro, mercadoria...]
 */
function stall(B, x, z, half, colors, goods) {
  const alongX = Math.abs(x) > Math.abs(z); // a frente olha para o centro ao longo de x
  const back = alongX ? Math.sign(x) : Math.sign(z);
  const at = (u, v) => (alongX ? [x + back * v, z + u] : [x + u, z + back * v]);
  const [awning, wall, glass] = colors;
  for (let u = -half; u <= half; u++) {
    for (let v = 0; v <= 4; v++) {
      const [wx, wz] = at(u, v);
      B.set(wx, FLOOR, wz, 'spruce_planks');
      if (v === 4) for (let y = FLOOR + 1; y <= FLOOR + 4; y++) B.set(wx, y, wz, wall);
      if (Math.abs(u) === half && v >= 1 && v < 4) for (let y = FLOOR + 1; y <= FLOOR + 3; y++) B.set(wx, y, wz, glass);
    }
    // balcão
    const [cx, cz] = at(u, 1);
    if (Math.abs(u) < half) B.set(cx, FLOOR + 1, cz, 'oak_planks');
    // mercadoria em cima do balcão e na prateleira do fundo
    if (Math.abs(u) < half) {
      const g = goods[(u + half) % goods.length];
      if (u % 2 === 0) B.set(cx, FLOOR + 2, cz, g);
      const [sx, sz] = at(u, 3);
      B.set(sx, FLOOR + 2, sz, goods[(u + half + 1) % goods.length]);
      B.set(sx, FLOOR + 1, sz, 'bookshelf');
    }
  }
  // postes e toldo listrado
  for (const u of [-half, half]) {
    const [px, pz] = at(u, 0);
    for (let y = FLOOR + 1; y <= FLOOR + 4; y++) B.set(px, y, pz, 'spruce_log');
    B.set(px, FLOOR + 5, pz, 'glowstone');
  }
  for (let u = -half - 1; u <= half + 1; u++) {
    for (let v = -1; v <= 4; v++) {
      const [wx, wz] = at(u, v);
      B.set(wx, FLOOR + 5 + (v === -1 ? 0 : v >= 3 ? 1 : 0), wz, (u + 100) % 2 === 0 ? awning : 'white_wool');
    }
  }
  // tapete na frente do balcão (onde a loja abre)
  for (let u = -half + 1; u <= half - 1; u++) {
    for (let v = -2; v <= -1; v++) {
      const [wx, wz] = at(u, v);
      B.set(wx, FLOOR, wz, awning.replace('_wool', '_concrete'));
    }
  }
  const a = at(-half + 1, -2);
  const b = at(half - 1, 0);
  return { min: [Math.min(a[0], b[0]), FLOOR + 1, Math.min(a[1], b[1])], max: [Math.max(a[0], b[0]), FLOOR + 3, Math.max(a[1], b[1])] };
}

/** Quiosque: placa colorida com um pilar de vidro e luz. */
function kiosk(B, x, z, pad, glass) {
  B.fill(x - 1, FLOOR, z - 1, x + 1, FLOOR, z + 1, pad);
  for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) {
    B.fill(x + dx, FLOOR + 1, z + dz, x + dx, FLOOR + 3, z + dz, glass);
    B.set(x + dx, FLOOR + 4, z + dz, 'sea_lantern');
  }
  return { min: [x - 1, FLOOR + 1, z - 1], max: [x + 1, FLOOR + 3, z + 1] };
}

/** Parkour suspenso a oeste, saindo por uma abertura no muro. */
function parkour(B) {
  const start = [-RADIUS + 3, FLOOR, 0];
  B.fill(start[0] - 1, FLOOR, -1, start[0] + 1, FLOOR, 1, 'gold_block');
  const dirs = [[-1, 0], [-1, 0], [-1, 0], [-1, 0], [0, -1], [0, -1], [0, -1], [-1, 0], [-1, 0], [-1, 0], [0, 1], [0, 1], [0, 1], [0, 1], [0, 1], [0, 1], [-1, 0], [-1, 0], [0, -1], [0, -1]];
  let [x, y, z] = [start[0] - 1, FLOOR, 0];
  const steps = [];
  const palette = ['cyan_concrete', 'light_blue_concrete', 'purple_concrete', 'magenta_concrete', 'pink_concrete'];
  dirs.forEach(([dx, dz], i) => {
    x += dx * 3;
    z += dz * 3;
    if (i % 2 === 1 && i < 16) y += 1; // sobe 1 a cada dois pulos
    steps.push([x, y, z]);
  });
  const checkpoints = [steps[6], steps[13]];
  steps.forEach((p, i) => {
    const isCp = checkpoints.includes(p);
    const isEnd = i === steps.length - 1;
    if (isEnd) B.fill(p[0] - 1, p[1], p[2] - 1, p[0] + 1, p[1], p[2] + 1, 'diamond_block');
    else B.set(p[0], p[1], p[2], isCp ? 'emerald_block' : palette[i % palette.length]);
    if (isCp) B.set(p[0], p[1] - 1, p[2], 'sea_lantern');
  });
  const end = steps.at(-1);
  B.set(end[0], end[1] + 1, end[2] - 1, 'glowstone');
  return { start, checkpoints, end };
}

const STALLS = [
  // [ângulo em graus (0 = leste, 90 = sul), menu, rótulo, toldo, parede, vidro, mercadoria]
  [-30, 'cat:emblemas', 'Emblemas', 'yellow_wool', 'yellow_terracotta', 'yellow_stained_glass', ['gold_block', 'glowstone', 'yellow_concrete']],
  [8, 'cat:titulos', 'Títulos', 'lime_wool', 'green_concrete', 'lime_stained_glass', ['emerald_block', 'bookshelf', 'lime_concrete']],
  [46, 'cat:cores', 'Cor do nome', 'light_blue_wool', 'cyan_concrete', 'light_blue_stained_glass', ['light_blue_concrete', 'pink_concrete', 'yellow_concrete', 'lime_concrete']],
  [134, 'cat:chat', 'Cor do chat', 'magenta_wool', 'purple_concrete', 'magenta_stained_glass', ['magenta_concrete', 'purple_concrete', 'pink_concrete']],
  [172, 'cat:entradas', 'Mensagem de entrada', 'orange_wool', 'orange_terracotta', 'orange_stained_glass', ['orange_concrete', 'glowstone', 'redstone_lamp']],
  [210, 'cat:skins', 'Skins', 'red_wool', 'red_concrete', 'red_stained_glass', ['white_wool', 'brown_wool', 'blue_wool']],
];

/** Constrói tudo e devolve as configurações do lobby (zonas, parkour, portais). */
export async function buildLobby(w, { worlds = [] } = {}) {
  const B = new Builder();
  // chão: praça de pedra lisa com anéis e caminhos
  B.disc(0, FLOOR, 0, RADIUS, 'smooth_stone');
  B.disc(0, FLOOR - 1, 0, RADIUS, 'stone');
  B.disc(0, FLOOR, 0, 10, 'quartz_block', 8);
  B.disc(0, FLOOR, 0, 23, 'polished_quartz_block', 21);
  B.disc(0, FLOOR, 0, RADIUS, 'stone_bricks', RADIUS - 2);
  for (let i = -RADIUS + 2; i <= RADIUS - 2; i++) {
    for (let k = -2; k <= 2; k++) {
      if (Math.abs(i) < 9) continue;
      const b = k === 0 ? 'light_blue_concrete' : 'polished_andesite';
      B.set(i, FLOOR, k, b);
      B.set(k, FLOOR, i, b);
    }
  }
  // fonte no centro
  B.disc(0, FLOOR, 0, 5, 'stone_bricks');
  B.disc(0, FLOOR + 1, 0, 5, 'stone_bricks', 4);
  B.disc(0, FLOOR, 0, 4, 'water');
  B.fill(0, FLOOR, 0, 0, FLOOR + 3, 0, 'quartz_block');
  B.set(0, FLOOR + 4, 0, 'sea_lantern');
  B.set(0, FLOOR + 5, 0, 'amethyst_block');
  // jardins nos quatro cantos entre o anel interno e o das lojas
  const flowers = ['poppy', 'dandelion', 'cornflower', 'pink_tulip', 'white_tulip', 'red_tulip', 'tall_grass', 'fern'];
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    for (let x = 11; x <= 19; x++) {
      for (let z = 11; z <= 19; z++) {
        if (x * x + z * z > 19 * 19) continue;
        B.set(sx * x, FLOOR, sz * z, 'grass');
        const h = (x * 7 + z * 13) % 11;
        if (h < flowers.length && (x + z) % 2 === 0) B.set(sx * x, FLOOR + 1, sz * z, flowers[h]);
      }
    }
    tree(B, sx * 14, sz * 14, sz < 0 ? 'birch_leaves' : 'oak_leaves', sz < 0 ? 'birch_log' : 'oak_log');
  }
  // postes de luz no anel de 24 e muro baixo na borda
  for (let a = 0; a < 16; a++) {
    const x = Math.round(Math.cos((a * Math.PI) / 8) * 25);
    const z = Math.round(Math.sin((a * Math.PI) / 8) * 25);
    if (Math.abs(x) <= 3 || Math.abs(z) <= 3) continue;
    B.fill(x, FLOOR + 1, z, x, FLOOR + 3, z, 'cobblestone_wall');
    B.set(x, FLOOR + 4, z, 'glowstone');
  }
  for (let x = -RADIUS; x <= RADIUS; x++) {
    for (let z = -RADIUS; z <= RADIUS; z++) {
      const d = x * x + z * z;
      if (d > RADIUS * RADIUS + RADIUS || d <= (RADIUS - 1) * (RADIUS - 1) + RADIUS - 1) continue;
      if (Math.abs(z) <= 2 && x < 0) continue; // saída do parkour
      if (Math.abs(x) <= 2 && z < 0) continue; // passagem para os portais
      B.set(x, FLOOR + 1, z, 'stone_bricks');
      if ((x + z) % 9 === 0) B.set(x, FLOOR + 2, z, 'glowstone');
    }
  }
  // lojinhas
  const zones = [];
  for (const [deg, menu, label, awning, wall, glass, goods] of STALLS) {
    const r = 33;
    const x = Math.round(Math.cos((deg * Math.PI) / 180) * r);
    const z = Math.round(Math.sin((deg * Math.PI) / 180) * r);
    zones.push({ ...stall(B, x, z, 3, [awning, wall, glass], goods), menu, label: `Loja: ${label}` });
  }
  // patentes: a loja maior, atrás do spawn
  zones.push({ ...stall(B, 0, 36, 5, ['cyan_wool', 'prismarine_bricks', 'light_blue_stained_glass'], ['diamond_block', 'gold_block', 'iron_block', 'amethyst_block']), menu: 'cat:patentes', label: 'Loja: Patentes' });
  // quiosques perto do spawn
  zones.push({ ...kiosk(B, -9, 20, 'emerald_block', 'lime_stained_glass'), menu: 'daily', label: 'Bônus diário' });
  zones.push({ ...kiosk(B, 10, 20, 'amethyst_block', 'purple_stained_glass'), menu: 'profile', label: 'Meu perfil' });
  zones.push({ ...kiosk(B, 0, -15, 'diamond_block', 'cyan_stained_glass'), menu: 'games', label: 'Jogos e mundos' });
  // portais ao norte, além do muro, com o logo flutuando atrás
  B.fill(-34, FLOOR, -RADIUS - 12, 34, FLOOR, -RADIUS + 1, 'smooth_stone');
  B.fill(-34, FLOOR, -RADIUS - 12, 34, FLOOR, -RADIUS - 12, 'stone_bricks');
  for (let z = -RADIUS - 11; z <= -RADIUS + 1; z++) for (let k = -2; k <= 2; k++) B.set(k, FLOOR, z, k === 0 ? 'light_blue_concrete' : 'polished_andesite');
  logo(B, -RADIUS - 26, FLOOR + 14);
  const pk = parkour(B);
  await B.write(w);
  // molduras dos portais (mesmo formato do lobby simples): até 5 mundos
  const portals = [];
  const xs = [-24, -12, 0, 12, 24];
  for (let i = 0; i < Math.min(5, worlds.length); i++) {
    portals.push(await portalFrame(w, xs[i], -RADIUS - 8, worlds[i], worlds[i]));
  }
  return { zones, parkour: pk, portals };
}

/** Moldura de obsidiana com abertura de 3 x 4, virada para o sul (o jogador vem da praça). */
export async function portalFrame(w, cx, cz, target, label) {
  for (let i = -2; i <= 2; i++) {
    for (let y = FLOOR + 1; y <= FLOOR + 6; y++) if (Math.abs(i) === 2 || y === FLOOR + 6) await w.setBlock(cx + i, y, cz, 'obsidian');
    await w.setBlock(cx + i, FLOOR, cz, Math.abs(i) < 2 ? 'amethyst_block' : 'obsidian');
  }
  await w.setBlock(cx, FLOOR + 7, cz, 'glowstone');
  return { label, target, axis: 'x', min: [cx - 1, FLOOR + 1, cz - 1], max: [cx + 1, FLOOR + 4, cz + 1] };
}

export const LOBBY_BLOCKS = [
  'smooth_stone', 'stone', 'quartz_block', 'polished_quartz_block', 'stone_bricks', 'light_blue_concrete', 'polished_andesite', 'water',
  'sea_lantern', 'amethyst_block', 'grass', 'poppy', 'dandelion', 'cornflower', 'pink_tulip', 'white_tulip', 'red_tulip', 'tall_grass', 'fern',
  'oak_leaves', 'oak_log', 'birch_leaves', 'birch_log', 'cobblestone_wall', 'glowstone', 'spruce_planks', 'spruce_log', 'oak_planks', 'bookshelf',
  'white_wool', 'cyan_concrete', 'blue_concrete', 'purple_concrete', 'magenta_concrete', 'light_blue_stained_glass', 'gold_block', 'emerald_block',
  'diamond_block', 'iron_block', 'pink_concrete', 'obsidian', 'lime_stained_glass', 'purple_stained_glass', 'cyan_stained_glass', 'prismarine_bricks',
  'cyan_wool', 'yellow_concrete', 'lime_concrete', 'orange_concrete', 'redstone_lamp', 'brown_wool', 'blue_wool', 'red_concrete', 'red_wool',
  ...STALLS.flatMap((s) => [s[3], s[4], s[5], ...s[6], s[3].replace('_wool', '_concrete')]),
];
