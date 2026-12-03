// Constantes que precisam bater com o jogo (scripts/world.gd, scripts/game.gd, scripts/chunk_mesher.gd).

export const PROTOCOL_VERSION = 1;

export const CHUNK_SIZE = 16; // World.CS
export const WORLD_HEIGHT = 500; // World.H
export const REGION_CHUNKS = 32; // regiões de 32x32 chunks (cc >> 5)
export const GEN_VERSION = 3; // Game.GEN_VERSION

// Ordem das faces nas pinturas = ChunkMesher.NORMALS
// 0:+X 1:-X 2:+Y 3:-Y 4:+Z 5:-Z
export const FACE_COUNT = 6;

// Mesmos apelidos que Game.REGION_ALIASES aplica ao ler regiões.
export const REGION_ALIASES = {
  grass_block: 'grass',
  snow_block: 'snow',
  short_grass: 'tall_grass',
  oak_wood: 'oak_log',
  spruce_wood: 'spruce_log',
  birch_wood: 'birch_log',
  jungle_wood: 'jungle_log',
  acacia_wood: 'acacia_log',
  dark_oak_wood: 'dark_oak_log',
  tinted_glass: 'glass',
};

export const BLOCK_NAME_RE = /^[a-z0-9_:]{1,64}$/;
export const PLAYER_NAME_RE = /^[A-Za-z0-9_]{3,16}$/;

// Índices de chunk/região a partir de coordenadas de bloco (iguais ao GDScript: x >> 4, cc >> 5).
export const chunkOf = (v) => v >> 4;
export const regionOf = (c) => c >> 5;
