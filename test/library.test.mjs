import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LibraryWorkflow } from '../lib/library-workflow.mjs';
import { sha256FileForPlugin, writePreviewCapture } from '../lib/workflow-engine.mjs';

const PLAN = `title: 本地地图库测试
theme: 春日花园
style: 自然
tiles:
  T1: 花园 | 在西北角做一块小花坛，周围铺草地
  T2: 广场 | 做一个安静的休息角，与花坛呼应
  T3: 水景 | 在草地内挖一个浅水池，做出层次
  T4: 树林 | 用低丘和小树收束南侧
tile_zones:
  T1: Z1 | 西北入口花庭
  T2: Z2 | 广场与休憩主体
  T3: Z1 | 南侧水景收束
  T4: Z2 | 林下背景与收束
terrain_goals:
  T1: 把西侧草地挖成一个 4×4 的浅水池
  T2: 把中部草地堆成一块 4×3、高 1 的台地
  T3: 在草地内挖出一个 3×3 的浅水池
  T4: 在南侧草地堆出一条 4×3、高 1 的小丘
routes:
  main: 22,116 -> 50,116 width 2 path
focal:
  plaza: 30,112 radius 5
requirements:
  quota flower-daisy 1
  water 水池 24,110
`;
const REPLIES = {
  T1: 'title: 本地地图库测试 · T1\narea: 20,104-35,119\nterrain:\n  rect 22,107-25,110 water 0\nobjects:\n  flower-daisy 24 112 0\n',
  T2: 'title: 本地地图库测试 · T2\narea: 36,104-51,119\nterrain:\n  rect 38,106-41,108 mountain 1\nobjects:\n  flower-daisy 40 111 0\n',
  T3: 'title: 本地地图库测试 · T3\narea: 20,120-35,123\nterrain:\n  rect 25,120-27,122 water 0\nobjects:\n  flower-daisy 30 122 0\n',
  T4: 'title: 本地地图库测试 · T4\narea: 36,120-51,123\nterrain:\n  rect 38,120-41,122 mountain 1\nobjects:\n  flower-daisy 46 122 0\n',
};
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z6YQAAAAASUVORK5CYII=', 'base64');
const BLANK = 'E:/workshop/petitmaker-design-plugin/engine/data/blank-hexia.json';
const START = { area: '20,104-51,123', tileSize: 16, theme: '本地地图库测试', style: '自然', extra: '每块都要实际改地形。', layoutMode: 'fixed', editLevel: 'scoped_auto', saveMode: 'explicit_final', authorizationNote: 'library fixture user choice' };
const CONCEPT = {
  title: '本地地图库测试 · 概念图', theme: '春日花园', style: '自然',
  zones: [
    { id: 'Z1', name: '西北花庭与南侧水景', theme: '花境与水景', bounds: '20,104-35,123', functionalCells: 240, palette: '粉、绿、浅蓝', materials: ['石径', '木平台'], keyElements: ['花坛', '浅水池'], density: '前疏后密', motifs: ['圆形花坛'] },
    { id: 'Z2', name: '东南广场与林下', theme: '林下休憩', bounds: '36,104-51,123', functionalCells: 240, palette: '暖木、灰石、绿荫', materials: ['石铺', '木平台'], keyElements: ['广场', '小树'], density: '中心疏朗、边缘密植', motifs: ['弧形坐凳'] },
  ],
  routes: [{ name: '主花径', kind: 'main', width: 2, points: [[22, 116], [50, 116]] }],
  nodes: [{ name: '中心花坛', kind: 'focal', x: 30, y: 112, radius: 4 }],
};

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-library-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const libraryDir = path.join(root, 'maps');
  return { root, dataDir, libraryDir, wf: new LibraryWorkflow({ dataDir, libraryDir }) };
}
function importBlankSeed(wf) {
  return wf.library.importFile(BLANK, '测试底图');
}
async function completeDesign(wf, projectId, suffix = '0', { acceptUser = true } = {}) {
  const engine = wf.engine;
  assert.equal(engine.proposeConcept(projectId, CONCEPT, { render: false }).ok, true);
  assert.equal(engine.approveConcept(projectId).ok, true);
  assert.equal(engine.submitPlan(projectId, PLAN).ok, true);
  for (const tileId of ['T1', 'T2', 'T3', 'T4']) {
    const r = engine.submitTile(projectId, tileId, REPLIES[tileId]);
    assert.equal(r.ok, true, `${tileId}: ${JSON.stringify(r.errors)}`);
  }
  const check = engine.finalCheck(projectId);
  assert.equal(check.ok, true, check.issues.map((x) => x.text).join('\n'));
  const shotPath = path.join(wf.dataDir, 'shots', `unit-${projectId}-${suffix}.png`);
  fs.mkdirSync(path.dirname(shotPath), { recursive: true });
  fs.writeFileSync(shotPath, PNG_1X1);
  const areaPreviewPath = path.join(path.dirname(check.savePath), `area-audit-${engine.load(projectId).final.saveHash.slice(0, 12)}.png`);
  fs.writeFileSync(areaPreviewPath, PNG_1X1);
  writePreviewCapture(wf.dataDir, {
    shotPath, savePath: check.savePath, saveHash: sha256FileForPlugin(check.savePath),
    shotSha256: sha256FileForPlugin(shotPath), width: 1, height: 1, bytes: PNG_1X1.length, capturedAt: new Date().toISOString(),
    areaAuditPreviewPath: areaPreviewPath, areaAuditPreviewSha256: sha256FileForPlugin(areaPreviewPath), areaAudit: engine.load(projectId).final.areaAudit,
  });
  const review = engine.recordReview(projectId, { shotPath, verdict: 'accepted', notes: '本地地图库测试：检查真实 3D 后接受。' });
  assert.equal(review.ok, true);
  const final = engine.finalize(projectId);
  assert.equal(final.ok, true);
  if (acceptUser) {
    const userReview = engine.recordUserReview(projectId, { accepted: true, notes: '用户看过真实 3D 截图后确认满意（测试记录）。' });
    assert.equal(userReview.ok, true);
  }
  return { final, shotPath };
}

test('non-resume startWork requires explicit editLevel/saveMode and persists the user authorization choices', async (t) => {
  const { wf, dataDir } = setup(t);
  const base = { choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,123', tileSize: 16 };
  await assert.rejects(() => wf.startWork(base), /explicit editLevel/);
  await assert.rejects(() => wf.startWork({ ...base, editLevel: 'scoped_auto' }), /explicit saveMode/);
  const opened = await wf.startWork({ ...base, editLevel: 'stage_confirm', saveMode: 'never', authorizationNote: '用户选择每个阶段确认，只看成图不保存' });
  assert.equal(opened.authorization.editLevel, 'stage_confirm');
  assert.equal(opened.authorization.saveMode, 'never');
  assert.equal(opened.authorization.grantedBy, 'user-recorded');
  assert.match(opened.nextAction, /concept/i);
  assert.equal(fs.existsSync(path.join(dataDir, 'projects', opened.projectId, 'state.json')), true);
});

test('normal startWork adopts the placement-aware layout while fixed mode stays an internal compatibility choice', async (t) => {
  const { wf } = setup(t);
  const adaptive = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START, layoutMode: undefined });
  const state = wf.engine.load(adaptive.projectId);
  assert.equal(state.tileLayout.algorithm,'usable-connectivity-bands');
  assert.ok(state.tileLayout.rects.every((tile)=>tile.x2-tile.x1+1<=16&&tile.y2-tile.y1+1<=16));
  const { wf: fixedWf } = setup(t);
  const fixed = await fixedWf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START });
  assert.equal(fixedWf.engine.load(fixed.projectId).tileLayout,null);
});

test('saveMode never rejects overwrite/save_as after user acceptance but still allows discard', async (t) => {
  const { wf } = setup(t);
  const opened = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START, saveMode: 'never' });
  await completeDesign(wf, opened.projectId);
  const beforeMaps = wf.overview().maps.length;
  assert.throws(() => wf.saveWork({ decision: 'save_as', name: '禁止写入的新图' }), (error) => error.code === 'E_SAVE_MODE_NEVER' && /saveMode/.test(error.message));
  assert.equal(wf.overview().maps.length, beforeMaps);
  const closed = wf.saveWork({ decision: 'discard' });
  assert.equal(closed.ok, true);
  assert.equal(closed.libraryDecision.decision, 'discard');
  assert.equal(wf.engine.load(opened.projectId).phase, 'closed');
});

test('paused or archived project refuses saveWork without deleting anything; explicit resume/unarchive restores saving', async (t) => {
  const { wf } = setup(t);
  const opened = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START });
  await completeDesign(wf, opened.projectId);
  const id = opened.projectId;
  const beforeTree = wf.engine.load(id);
  assert.ok(beforeTree.final?.savePath); assert.equal(beforeTree.userReview.accepted, true);
  wf.engine.setProjectLifecycle(id, { action: 'pause', note: '用户先暂停，不要保存' });
  assert.throws(() => wf.saveWork({ decision: 'discard' }), (error) => error.code === 'E_PROJECT_PAUSED');
  assert.equal(wf.engine.load(id).phase !== 'closed', true); assert.equal(wf.overview().maps.length, 0); assert.equal(fs.existsSync(beforeTree.final.savePath), true);
  wf.engine.setProjectLifecycle(id, { action: 'resume', note: '继续' });
  wf.engine.setProjectLifecycle(id, { action: 'archive', note: '用户归档，保留所有成果' });
  assert.throws(() => wf.saveWork({ projectId: id, decision: 'save_as', name: '归档期间不能保存' }), (error) => error.code === 'E_PROJECT_ARCHIVED');
  assert.equal(wf.overview().maps.length, 0); assert.equal(fs.existsSync(path.join(wf.dataDir, 'projects', id, 'state.json')), true); assert.equal(fs.existsSync(beforeTree.final.savePath), true);
  wf.engine.setProjectLifecycle(id, { action: 'unarchive', note: '用户明确恢复归档以保存' });
  const saved = wf.saveWork({ projectId: id, decision: 'save_as', name: '归档恢复后保存' });
  assert.equal(saved.ok, true); assert.equal(wf.overview().maps.length, 1); assert.equal(wf.engine.load(id).phase, 'closed');
});

test('library starts empty, offers official flat map, and auto-adopts official JSON files', (t) => {
  const { wf, libraryDir } = setup(t);
  const initial = wf.overview();
  assert.equal(initial.maps.length, 0);
  assert.ok(initial.newMapChoices.some((choice) => choice.id === 'blank-hexia'));
  assert.ok(initial.newMapChoices.some((choice) => choice.id === 'original-hexia'));
  const blankChoice = initial.newMapChoices.find((choice) => choice.id === 'blank-hexia');
  assert.equal(blankChoice.width, 169);
  assert.equal(blankChoice.height, 140);
  assert.equal(blankChoice.fullArea, '0,0-168,139');
  assert.equal(blankChoice.tileCountAt32, 30);
  assert.ok(fs.existsSync(path.join(libraryDir, 'README.txt')));

  const entry = wf.library.importFile(BLANK, '我的空图');
  assert.equal(entry.name, '我的空图');
  const listed = wf.overview();
  assert.ok(listed.maps.some((map) => map.id === entry.id && map.name === '我的空图'));
  assert.equal(listed.maps.find((map) => map.id === entry.id).fullArea, '0,0-168,139');
  assert.equal(listed.maps.find((map) => map.id === entry.id).tileCountAt32, 30);

  fs.copyFileSync(BLANK, path.join(libraryDir, '外部放入的官方地图.json'));
  const after = wf.overview();
  assert.ok(after.maps.some((map) => map.name === '外部放入的官方地图'));
  assert.equal(after.maps.length, 2);
});

test('starting a non-resume work task requires explicit user-chosen area and tileSize', async (t) => {
  const { wf } = setup(t);
  await assert.rejects(
    () => wf.startWork({ choice: 'new', newMapId: 'blank-hexia', tileSize: 16 }),
    /requires the user-chosen area/i,
  );
  await assert.rejects(
    () => wf.startWork({ choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,123' }),
    /requires the user-chosen tileSize/i,
  );
  assert.equal(wf.engine.activeId(), null);
  assert.equal(wf.overview().drafts.length, 0);
  assert.equal(wf.overview().maps.length, 0);
  await assert.rejects(
    () => wf.startWork({ choice: 'import', filePath: BLANK, name: '不能无面积导入' }),
    /requires the user-chosen area/i,
  );
  assert.equal(wf.overview().maps.length, 0, 'missing area must be rejected before importing into the library');
});

test('official flat map loads with landmarks, no plants/buildings, and passes preflight', async (t) => {
  const { wf } = setup(t);
  const opened = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START });
  assert.equal(opened.base, '禾夏 · 平地空图');
  assert.equal(opened.library.kind, 'new');
  assert.equal(opened.stats.pending, 0);
  const state = wf.engine.load(opened.projectId);
  assert.equal(state.base.objects.length, 0);
  assert.equal(state.base.landmarks.length, 2);
  const counts = {};
  for (const token of state.base.tokens) counts[token || 'flat'] = (counts[token || 'flat'] || 0) + 1;
  assert.equal(counts.flat, 23072);
  assert.equal(counts['t1:1'], 588);
  assert.equal(counts['t2:0'], undefined);
  // Same plan/tiles on the official blank map must pass the official preflight.
  const { final } = await completeDesign(wf, opened.projectId, 'blank');
  assert.equal(final.final.preflightVersion, '2.5.882');
  assert.equal(final.ok, true);
});

test('save_as creates a new library file and does not touch the original', async (t) => {
  const { wf, libraryDir } = setup(t);
  const seed = importBlankSeed(wf);
  const oldHash = sha256FileForPlugin(path.join(libraryDir, seed.fileName));
  const opened = await wf.startWork({ choice: 'library', mapId: seed.id, ...START });
  assert.equal(opened.library.entryId, seed.id);
  await completeDesign(wf, opened.projectId, 'save-as');
  const before = wf.overview();
  assert.equal(before.maps.length, 1);
  const result = wf.saveWork({ decision: 'save_as', name: '我的新地图', description: '从测试底图另存' });
  assert.equal(result.ok, true);
  assert.equal(result.savedEntry.name, '我的新地图');
  assert.notEqual(result.savedEntry.id, seed.id);
  assert.equal(sha256FileForPlugin(path.join(libraryDir, seed.fileName)), oldHash, 'the source map must stay byte-identical');
  assert.equal(wf.overview().maps.length, 2);
  assert.equal(wf.engine.activeId(), null);
  assert.equal(wf.engine.status(opened.projectId).phase, 'closed');
  assert.match(wf.engine.status(opened.projectId).nextAction, /pm_library_list/);
  assert.ok(!wf.overview().drafts.some((draft) => draft.projectId === opened.projectId));
});

test('overwrite backs up the original, writes the final candidate, and closes the session', async (t) => {
  const { wf, libraryDir } = setup(t);
  const seed = importBlankSeed(wf);
  const sourcePath = path.join(libraryDir, seed.fileName);
  const oldHash = sha256FileForPlugin(sourcePath);
  const oldBytes = fs.readFileSync(sourcePath);
  const opened = await wf.startWork({ choice: 'library', mapId: seed.id, ...START });
  const { final } = await completeDesign(wf, opened.projectId, 'overwrite');
  assert.equal(wf.engine.activeId(), opened.projectId);
  assert.equal(sha256FileForPlugin(sourcePath), oldHash, 'finalize must not write the library yet');
  const result = wf.saveWork({ decision: 'overwrite' });
  assert.equal(result.ok, true);
  assert.equal(result.decision, 'overwrite');
  assert.equal(sha256FileForPlugin(sourcePath), final.saveHash);
  assert.ok(result.libraryDecision.backupPath && fs.existsSync(result.libraryDecision.backupPath));
  assert.deepEqual(fs.readFileSync(result.libraryDecision.backupPath), oldBytes);
  assert.equal(sha256FileForPlugin(result.libraryDecision.backupPath), oldHash);
  assert.equal(wf.engine.activeId(), null);
  assert.equal(wf.engine.status(opened.projectId).phase, 'closed');
});

test('discard leaves the library byte-identical and closes the session', async (t) => {
  const { wf, libraryDir } = setup(t);
  const seed = importBlankSeed(wf);
  const sourcePath = path.join(libraryDir, seed.fileName);
  const before = fs.readFileSync(sourcePath);
  const opened = await wf.startWork({ choice: 'library', mapId: seed.id, ...START });
  await completeDesign(wf, opened.projectId, 'discard');
  assert.deepEqual(fs.readFileSync(sourcePath), before, 'finalize must not change the source');
  const result = wf.saveWork({ decision: 'discard' });
  assert.equal(result.ok, true);
  assert.equal(result.savedEntry, null);
  assert.deepEqual(fs.readFileSync(sourcePath), before);
  assert.equal(wf.overview().maps.length, 1);
  assert.equal(wf.engine.activeId(), null);
});

test('overwrite refuses an externally changed original; save_as is still safe', async (t) => {
  const { wf, libraryDir } = setup(t);
  const seed = importBlankSeed(wf);
  const sourcePath = path.join(libraryDir, seed.fileName);
  const opened = await wf.startWork({ choice: 'library', mapId: seed.id, ...START });
  const { final } = await completeDesign(wf, opened.projectId, 'race');
  // Some other writer replaces the library source with valid but different content.
  fs.copyFileSync(final.savePath, sourcePath);
  const changedBytes = fs.readFileSync(sourcePath);
  assert.throws(() => wf.saveWork({ decision: 'overwrite' }), /已经变化/);
  assert.deepEqual(fs.readFileSync(sourcePath), changedBytes, 'the conflicting write must not happen');
  assert.equal(wf.engine.status(opened.projectId).phase, 'finalized');
  const result = wf.saveWork({ decision: 'save_as', name: '另一个副本' });
  assert.equal(result.ok, true);
  assert.equal(sha256FileForPlugin(path.join(libraryDir, result.savedEntry.fileName)), wf.engine.status(opened.projectId).final.saveHash);
  assert.equal(wf.engine.activeId(), null);
});

test('new maps cannot overwrite a library file; save_as or discard is required', async (t) => {
  const { wf } = setup(t);
  const opened = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START });
  await completeDesign(wf, opened.projectId, 'new');
  assert.throws(() => wf.saveWork({ decision: 'overwrite' }), /新地图|save_as/);
  const result = wf.saveWork({ decision: 'save_as', name: '新空图作品' });
  assert.equal(result.ok, true);
  assert.equal(wf.overview().maps.length, 1);
  assert.equal(wf.engine.activeId(), null);
});

test('unfinished drafts are visible, resumable, and finalize waits for the save decision', async (t) => {
  const { wf } = setup(t);
  const opened = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START });
  const drafts = wf.overview().drafts;
  assert.ok(drafts.some((draft) => draft.projectId === opened.projectId));
  await completeDesign(wf, opened.projectId, 'draft');
  const pending = wf.engine.status(opened.projectId);
  assert.equal(pending.phase, 'finalized');
  assert.match(pending.nextAction, /ask_user_question/);
  assert.match(pending.nextAction, /pm_save_work/);
  assert.equal(wf.overview().maps.length, 0);
  const resumed = await wf.startWork({ choice: 'resume', projectId: opened.projectId });
  assert.equal(resumed.projectId, opened.projectId);
  assert.equal(wf.saveWork({ decision: 'discard' }).ok, true);
  assert.equal(wf.engine.activeId(), null);
});

test('saving requires the user to accept the shown final preview; a rejected preview cannot be saved', async (t) => {
  const { wf } = setup(t);
  const opened = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', ...START });
  await completeDesign(wf, opened.projectId, 'user-review', { acceptUser: false });
  const status = wf.engine.status(opened.projectId);
  assert.equal(status.phase, 'finalized');
  assert.equal(status.userReview, null);
  assert.match(status.nextAction, /pm_record_user_review/);
  assert.throws(() => wf.saveWork({ decision: 'discard' }), /用户对成图的确认/);

  const rejected = wf.engine.recordUserReview(opened.projectId, { accepted: false, notes: '用户希望主路更自然一点。' });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.userReview.accepted, false);
  assert.throws(() => wf.saveWork({ decision: 'discard' }), /用户要求继续修改成图/);

  assert.equal(wf.engine.recordUserReview(opened.projectId, { accepted: true, notes: '用户看过成图后确认满意。' }).ok, true);
  assert.match(wf.engine.status(opened.projectId).nextAction, /ask_user_question/);
  assert.equal(wf.saveWork({ decision: 'discard' }).ok, true);
  assert.equal(wf.engine.status(opened.projectId).userReview.accepted, true);
});
