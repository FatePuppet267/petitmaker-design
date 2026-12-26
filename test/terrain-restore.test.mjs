import test from 'node:test';
import assert from 'node:assert/strict';
import { Core, MAPS } from '../engine/kit.mjs';
import { normalizeTerrainRestoreAliases, isAllowedBlankRestoration, tileCandidate } from '../lib/workflow-engine.mjs';

test('terrain blank restore aliases normalize only sparse terrain commands and keep other lines untouched', () => {
  const input = 'title: 恢复\narea: 0,0-3,1\nterrain:\n  cell 2,0 blank\n  cell 3,0 empty\n  rect 2,1-3,1 null\n  cell 1,0 mountain 1\nobjects:\n  flower-rose 1 1 0';
  const out = normalizeTerrainRestoreAliases(input);
  assert.match(out, /cell 2,0 flat/);
  assert.match(out, /cell 3,0 flat/);
  assert.match(out, /rect 2,1-3,1 flat/);
  assert.match(out, /cell 1,0 mountain 1/);
  assert.match(out, /objects:\n  flower-rose 1 1 0/);
  assert.equal(normalizeTerrainRestoreAliases('cell 2,0 blank').includes('flat'), false, 'outside terrain section untouched');
});

test('blank restore parses as flat and removes the existing terrain layer for exactly the requested cells', () => {
  const zones = Array(8).fill(2);
  const tokens = ['t1:1', 't1:1', 't1:1', 't1:1', 't1:1', 't1:1', 't1:1', 't1:1'];
  const base = { width: 4, height: 2, zones, tokens, objects: [], landmarks: [] };
  const text = normalizeTerrainRestoreAliases('title: 恢复边界\narea: 0,0-3,1\nterrain:\n  cell 2,0 blank\n  cell 3,0 empty\nobjects:');
  const design = Core.parseReply(text, { mapWidth: 4, mapHeight: 2, terrainAllowed: true });
  assert.deepEqual(design.errors, []);
  assert.equal(design.terrainEdits.length, 2);
  assert.ok(design.terrainEdits.every((e) => e.type === 'flat'));
  const applied = Core.applyDesign(base, design, []);
  assert.deepEqual(applied.errors, []);
  assert.equal(applied.tokens[2], null);
  assert.equal(applied.tokens[3], null);
  assert.equal(applied.tokens[0], 't1:1', 'untouched cell remains');
  assert.equal(applied.tokens[6], 't1:1', 'other row untouched');
});

test('unknown terrain verbs still fail rather than being silently accepted', () => {
  const design = Core.parseReply('title: x\narea: 0,0-1,0\nterrain:\n  cell 0,0 ocean\nobjects:', { mapWidth: 2, mapHeight: 1, terrainAllowed: true });
  assert.ok(design.errors.some((e) => e.includes('地形类型只能是')));
});

test('terrain=false allows restoring only originally blank cells that were filled, never new terrain design edits', () => {
  const workBase = Core.baseFromMap(MAPS.tafa);
  const index = 80 * workBase.width + 153;
  assert.equal(workBase.tokens[index], null, 'x153,y80 is originally blank');
  assert.equal(workBase.zones[index], 2);
  workBase.tokens[index] = 't1:1';
  assert.equal(isAllowedBlankRestoration({ terrain: false }, workBase, { type: 'flat', x1: 153, y1: 80, x2: 153, y2: 80 }), true);
  assert.equal(isAllowedBlankRestoration({ terrain: false }, workBase, { type: 'mountain', x1: 153, y1: 80, x2: 153, y2: 80 }), false);
  const hill = workBase.tokens.findIndex((t, i) => t && workBase.zones[i] === 2);
  assert.ok(hill >= 0);
  assert.equal(isAllowedBlankRestoration({ terrain: false }, workBase, { type: 'flat', x1: hill % workBase.width, y1: Math.floor(hill / workBase.width), x2: hill % workBase.width, y2: Math.floor(hill / workBase.width) }), false, 'pre-existing terrain cannot be erased under terrain=false');
});

test('real failed T4 blank request is accepted as restore-only with terrain permission off and clears just those cells', () => {
  const workBase = Core.baseFromMap(MAPS.tafa);
  for (const y of [82, 83, 84]) workBase.tokens[y * workBase.width + 153] = 't1:1';
  const state = { terrain: false, base: { width: workBase.width, height: workBase.height }, plan: { routes: [] } };
  const tile = { id: 'T4', x1: 130, y1: 82, x2: 154, y2: 99 };
  const text = 'title: T4 地形恢复\narea: 130,82-154,99\nterrain:\n  cell 153,82 blank\n  cell 153,83 empty\n  cell 153,84 null\nobjects:';
  const result = tileCandidate(state, workBase, tile, text);
  assert.deepEqual(result.errors, []);
  assert.equal(result.terrainChanged, 3);
  for (const y of [82, 83, 84]) assert.equal(result.applied.tokens[y * workBase.width + 153], null);
});
