import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LibraryWorkflow } from '../lib/library-workflow.mjs';

const BLANK = 'E:/workshop/petitmaker-design-plugin/engine/data/blank-hexia.json';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-selection-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new LibraryWorkflow({ dataDir: path.join(root, 'data'), libraryDir: path.join(root, 'maps') });
}

test('pm_request_area exposes a 2D base grid without creating a project', (t) => {
  const wf = setup(t);
  const res = wf.requestArea('session-a', { choice: 'new', newMapId: 'blank-hexia' });
  assert.equal(res.ok, true);
  assert.equal(res.pending, true);
  assert.equal(res.map.width, 169);
  assert.equal(res.map.height, 140);
  assert.equal(res.map.fullArea, '0,0-168,139');
  assert.deepEqual(res.tileSizes, [16, 24, 32, 48, 64]);
  assert.equal(wf.engine.activeId(), null);
  assert.equal(wf.overview().drafts.length, 0);

  const record = wf.selections.pending('session-a');
  assert.equal(record.id, res.selectionId);
  assert.equal(record.grid.length, 169 * 140);
  assert.ok(record.grid.includes('.'));
  assert.ok(record.grid.includes('~'));
  assert.equal(record.landmarks.length, 2);
  assert.equal(wf.selections.pending('session-b'), null);

  const second = wf.requestArea('session-a', { choice: 'new', newMapId: 'original-hexia' });
  assert.notEqual(second.selectionId, res.selectionId);
  assert.equal(wf.selections.pending('session-a').name, '禾夏 · 原有地形');
  assert.equal(wf.selections.get('session-a', res.selectionId), null, 'older picker for the same session is retired');
});

test('user draw selection is required, validated, source-checked and consumed by pm_start_work', async (t) => {
  const wf = setup(t);
  const requested = wf.requestArea('session-a', { choice: 'new', newMapId: 'blank-hexia' });
  const id = requested.selectionId;
  await assert.rejects(
    () => wf.startWork({ choice: 'new', newMapId: 'blank-hexia', selectionId: id, sessionId: 'session-a' }),
    /用户还没有在 2D 地图上确认选区/,
  );
  assert.throws(
    () => wf.selections.choose('session-a', id, { area: '0,0-169,0', tileSize: 32 }),
    /超出地图范围/,
  );
  assert.throws(
    () => wf.selections.choose('session-a', id, { area: '0,0-20,20', tileSize: 12 }),
    /tileSize/,
  );
  assert.throws(
    () => wf.selections.choose('session-b', id, { area: '0,0-20,20', tileSize: 32 }),
    /选区请求不存在/,
  );

  const chosen = wf.selections.choose('session-a', id, { area: '20,104-51,123', tileSize: 16 });
  assert.equal(chosen.area, '20,104-51,123');
  assert.equal(chosen.tileSize, 16);
  await assert.rejects(
    () => wf.startWork({ choice: 'new', newMapId: 'original-hexia', selectionId: id, sessionId: 'session-a' }),
    /来自另一张地图/,
  );
  assert.ok(wf.selections.pending('session-a'), 'a mismatched source must leave the selection intact');

  const started = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', selectionId: id, sessionId: 'session-a', theme: '花园', style: '自然', editLevel: 'scoped_auto', saveMode: 'explicit_final' });
  assert.equal(started.ok, true);
  assert.equal(started.phase, 'concept');
  assert.deepEqual(wf.engine.load(started.projectId).area, { x1: 20, y1: 104, x2: 51, y2: 123 });
  assert.equal(wf.engine.load(started.projectId).tileSize, 16);
  assert.equal(wf.selections.pending('session-a'), null, 'the chosen request is consumed after a successful start');
});

test('pm_request_area can preview a saved library map', (t) => {
  const wf = setup(t);
  const entry = wf.library.importFile(BLANK, '我的空图');
  const res = wf.requestArea('session-l', { choice: 'library', mapId: entry.id });
  assert.equal(res.map.width, 169);
  assert.equal(res.map.name, '我的空图');
  const record = wf.selections.pending('session-l');
  assert.equal(record.choice, 'library');
  assert.equal(record.sourceKey, `library:${entry.id}`);
});
