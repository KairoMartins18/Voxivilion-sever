import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decodeRegion, emptyRegion, encodeRegion, packCell, unpackCell } from '../src/vrg.js';
import { seedFromText } from '../src/world.js';

test('packCell/unpackCell ida e volta', () => {
  for (const [lx, y, lz] of [[0, 0, 0], [15, 449, 15], [3, 200, 9]]) {
    assert.deepEqual(unpackCell(packCell(lx, y, lz)), [lx, y, lz]);
  }
});

test('região vazia não gera arquivo', () => {
  assert.equal(encodeRegion(emptyRegion()), null);
});

test('codifica e decodifica blocos e pinturas', () => {
  const r = emptyRegion();
  r.mods.set('-1,-33', new Map([[packCell(15, 449, 0), 'stone'], [packCell(0, 0, 15), 'air']]));
  r.paints.set('-1,-33', new Map([[packCell(1, 2, 3), [[255, 0, 0, 255], null, null, null, null, [1, 2, 3, 4]]]]));
  const back = decodeRegion(encodeRegion(r));
  assert.deepEqual(back, r);
});

test('aplica os apelidos de nomes antigos', () => {
  const r = emptyRegion();
  r.mods.set('0,0', new Map([[packCell(0, 1, 0), 'grass_block']]));
  const back = decodeRegion(encodeRegion(r));
  assert.equal(back.mods.get('0,0').get(packCell(0, 1, 0)), 'grass');
});

test('seed como no jogo', () => {
  assert.equal(seedFromText('4242'), 4242);
  assert.equal(seedFromText(' -7 '), -7);
  // djb2 em uint32 sobre os caracteres (String.hash do Godot)
  let h = 5381;
  for (const c of 'abc') h = (h * 33 + c.charCodeAt(0)) >>> 0;
  assert.equal(seedFromText('abc'), h % 100000000);
});

// Arquivos de verdade do jogo, se existirem nesta máquina (pasta de dados do Godot no Windows).
const worldsDir = process.env.VOXELION_WORLDS ?? path.join(os.homedir(), 'AppData/Roaming/Godot/app_userdata/Voxelion/worlds');
const realFiles = fs.existsSync(worldsDir)
  ? fs.readdirSync(worldsDir).flatMap((w) => {
      const d = path.join(worldsDir, w, 'regions');
      return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.vrg')).map((f) => path.join(d, f)) : [];
    })
  : [];

test('lê e regrava regiões reais do jogo sem perder nada', { skip: realFiles.length === 0 && 'sem mundos do jogo nesta máquina' }, () => {
  for (const f of realFiles) {
    const r = decodeRegion(fs.readFileSync(f));
    const again = decodeRegion(encodeRegion(r) ?? Buffer.alloc(0));
    assert.deepEqual(again, r, f);
  }
});
