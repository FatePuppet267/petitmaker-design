import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkflowEngine, finalIssues, queryCatalog, writePreviewCapture, sha256FileForPlugin, terrainCapacity, groundSurfaceCapacity, highlandLegendText, regionalFocusForState, automaticContinuationReason, placementSurvey, placementSurveyText, roadCrossingGuideText, aestheticGuardrailText, adaptiveTileLayout, buildTileGrid } from '../lib/workflow-engine.mjs';
import { renderAreaAuditPreview } from '../lib/area-audit-render.mjs';
import { looksLikeLoadingFrame, regionalPanTarget, regionalZoomSteps, repairDialogGuidance } from '../lib/preview-browser.mjs';

const PLAN = `title: 插件验收小花园
theme: 插件验收测试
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
  T1: `title: 插件验收小花园 · T1
area: 20,104-35,119
terrain:
  rect 22,107-25,110 water 0
objects:
  flower-daisy 24 112 0
`,
  T2: `title: 插件验收小花园 · T2
area: 36,104-51,119
terrain:
  rect 38,106-41,108 mountain 1
objects:
  flower-daisy 40 111 0
`,
  T3: `title: 插件验收小花园 · T3
area: 20,120-35,123
terrain:
  rect 25,120-27,122 water 0
objects:
  flower-daisy 30 122 0
`,
  T4: `title: 插件验收小花园 · T4
area: 36,120-51,123
terrain:
  rect 38,120-41,122 mountain 1
objects:
  flower-daisy 46 122 0
`,
};
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z6YQAAAAASUVORK5CYII=', 'base64');
const CONCEPT = {
  title: '插件验收小花园 · 概念图',
  theme: '插件验收测试',
  style: '自然',
  notes: '这是用于自动化测试的概念分区。',
  zones: [
    { id: 'Z1', name: '花庭与水景', theme: '花境与水景', role: '迎宾与南侧水景', style: '自然野趣', bounds: '20,104-35,123', functionalCells: 240, color: '#e4a75c', palette: '粉、绿、浅蓝', materials: ['石径', '木平台'], keyElements: ['花坛', '浅水池'], density: '前疏后密', motifs: ['圆形花坛'] },
    { id: 'Z2', name: '广场与树林', theme: '林下休憩', role: '邻里广场与林下背景', style: '自然温暖', bounds: '36,104-51,123', functionalCells: 240, color: '#70bba0', palette: '暖木、灰石、绿荫', materials: ['石铺', '木平台'], keyElements: ['广场', '小树'], density: '中心疏朗、边缘密植', motifs: ['弧形坐凳'] },
    { id: 'Z5', name: '晴风花甸', theme: '共享草甸留白', role: '横跨主区边界的共享过渡', style: '极低密度', bounds: '28,104-42,111', functionalCells: 60, color: '#c5bd60', palette: '晴草绿、嫩黄', materials: ['短草'], keyElements: ['星点野花'], density: '极低密度', motifs: ['云雾散点'] },
  ],
  routes: [{ name: '主花径', kind: 'main', width: 2, points: [[22, 116], [50, 116]] }],
  nodes: [{ name: '中心花坛', kind: 'focal', x: 30, y: 112, radius: 4 }],
};

function makeEngine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-workflow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, engine: new WorkflowEngine(dir) };
}
function approveTestConcept(engine, id) {
  const proposed = engine.proposeConcept(id, CONCEPT, { render: false });
  assert.equal(proposed.ok, true);
  assert.equal(proposed.phase, 'concept-review');
  const approved = engine.approveConcept(id);
  assert.equal(approved.ok, true);
  assert.equal(approved.phase, 'plan');
}
function openTestProject(engine, id = 'test', authorization = null) {
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: id, theme: '测试', style: '自然', extra: '全部地块都要做实际地形改造。', layoutMode: 'fixed', ...(authorization ? { editAuthorization: authorization } : {}) });
  approveTestConcept(engine, id);
  const planResult = engine.submitPlan(id, PLAN);
  assert.equal(planResult.ok, true, JSON.stringify(planResult.errors));
  return planResult;
}
function acceptAll(engine, id = 'test') {
  for (const tileId of ['T1', 'T2', 'T3', 'T4']) {
    const result = engine.submitTile(id, tileId, REPLIES[tileId]);
    assert.equal(result.ok, true, `${tileId}: ${JSON.stringify(result.errors)}`);
  }
}
function recordDummyPreview(dataDir, state, start = 0) {
  const shotPath = path.join(dataDir, 'shots', `synthetic-${start}.png`);
  fs.mkdirSync(path.dirname(shotPath), { recursive: true });
  fs.writeFileSync(shotPath, PNG_1X1);
  const areaPreviewPath = path.join(path.dirname(state.final.savePath), `area-audit-${state.final.saveHash.slice(0, 12)}.png`);
  fs.writeFileSync(areaPreviewPath, PNG_1X1);
  writePreviewCapture(dataDir, {
    shotPath, savePath: state.final.savePath, saveHash: sha256FileForPlugin(state.final.savePath),
    shotSha256: sha256FileForPlugin(shotPath), width: 1, height: 1, bytes: PNG_1X1.length, capturedAt: new Date().toISOString(),
    areaAuditPreviewPath: areaPreviewPath, areaAuditPreviewSha256: sha256FileForPlugin(areaPreviewPath), areaAudit: state.final.areaAudit,
  });
  return shotPath;
}

test('plan gate rejects missing, non-actionable and over-budget terrain goals', (t) => {
  const { engine } = makeEngine(t);
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: 'gates' });
  approveTestConcept(engine, 'gates');
  assert.equal(engine.status('gates').phase, 'plan');

  const missing = PLAN.replace('  T4: 在南侧草地堆出一条 4×3、高 1 的小丘\n', '');
  const r1 = engine.submitPlan('gates', missing);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join('\n'), /T4 缺少 terrain_goals/);
  assert.equal(engine.status('gates').phase, 'plan', 'a rejected plan must not change state');

  const noAction = PLAN
    .replace('把西侧草地挖成一个 4×4 的浅水池', '保留原地形（原因：测试）')
    .replace('把中部草地堆成一块 4×3、高 1 的台地', '保留原地形（原因：测试）')
    .replace('在草地内挖出一个 3×3 的浅水池', '保留原地形（原因：测试）')
    .replace('在南侧草地堆出一条 4×3、高 1 的小丘', '保留原地形（原因：测试）');
  const r2 = engine.submitPlan('gates', noAction);
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join('\n'), /没有实际改造动作/);

  let blank = PLAN;
  for (const id of ['T1', 'T2', 'T3', 'T4']) blank = blank.replace(new RegExp(`^  ${id}: .*$`, 'm'), `  ${id}: 留白 | 不放物件，不改地形`);
  const r3 = engine.submitPlan('gates', blank);
  assert.equal(r3.ok, false);
  assert.match(r3.errors.join('\n'), /留白块有 4 块，超过上限 0 块/);
  assert.equal(engine.status('gates').stats.tileCount, 0);
});

test('theme concept must be approved before plan or tile work; after concept approval the validated plan is authorized', (t) => {
  const { engine } = makeEngine(t);
  assert.equal(engine.catalog({ query: 'flower-daisy' }).ok, true, 'casual catalog lookup without an active project stays available');
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: 'approval' });
  assert.equal(engine.status('approval').phase, 'concept');
  assert.throws(() => engine.catalog({ query: 'flower-daisy' }), /概念图尚未获得用户确认/, 'catalog is hard-gated in the fresh concept stage');
  assert.throws(() => engine.planTask('approval'), /先用 pm_propose_concept/);
  assert.throws(() => engine.submitPlan('approval', PLAN), /先用 pm_propose_concept/);
  const proposed = engine.proposeConcept('approval', CONCEPT, { render: false });
  assert.equal(proposed.ok, true);
  assert.equal(proposed.phase, 'concept-review');
  assert.equal(proposed.concept.approved, false);
  assert.match(proposed.nextAction, /pm_approve_concept/);
  assert.throws(() => engine.catalog({ query: 'flower-daisy' }), /概念图尚未获得用户确认/, 'catalog remains gated while the concept awaits approval');
  assert.throws(() => engine.planTask('approval'), /尚未获准/);
  const approved = engine.approveConcept('approval');
  assert.equal(approved.ok, true);
  assert.equal(approved.phase, 'plan');
  assert.equal(approved.concept.approved, true);
  assert.equal(engine.catalog({ query: 'flower-daisy' }).ok, true, 'catalog unlocks after explicit concept approval');
  const submitted = engine.submitPlan('approval', PLAN);
  assert.equal(submitted.ok, true, JSON.stringify(submitted.errors));
  assert.equal(submitted.phase, 'tiles', 'concept approval replaces the extra text plan-confirmation round');
  assert.equal(engine.tileTask('approval').tileId, 'T1');
});

test('v0.4b structured tile_zones: every tile declares a real overlapping primary zone and multi-tile contracts must be complete', (t) => {
  const { engine } = makeEngine(t);
  const weak = { ...CONCEPT, zones: CONCEPT.zones.map((zone, index) => index === 0 ? { ...zone, palette: '', materials: [], keyElements: [] } : zone) };
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: 'zones', theme: '测试', style: '自然' });
  assert.equal(engine.proposeConcept('zones', weak, { render: false }).ok, true);
  assert.equal(engine.approveConcept('zones').ok, true);

  const missingSection = PLAN.replace(/tile_zones:[\s\S]*?(?=terrain_goals:)/, '');
  let result = engine.submitPlan('zones', missingSection);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /T1 缺少 tile_zones 的主分区归属/);
  assert.equal(engine.status('zones').phase, 'plan', 'rejected zone mapping leaves the draft unplanned');

  result = engine.submitPlan('zones', PLAN.replace('T1: Z1 | 西北入口花庭', 'T1: Z9 | 西北入口花庭'));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /T1 的主分区 Z9 不在已确认的概念图中/);

  result = engine.submitPlan('zones', PLAN.replace('T1: Z1 | 西北入口花庭', 'T1: Z2 | 西北入口花庭'));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /T1 的主分区 Z2 范围与这个施工块不相交/);

  result = engine.submitPlan('zones', PLAN.replace('T1: Z1 | 西北入口花庭', 'T1: Z1 | '));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /T1 的 tile_zones 缺少本块角色/);

  result = engine.submitPlan('zones', PLAN);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /Z1「花庭与水景」主责 2 个施工块，但已确认概念缺少共享风格契约（配色 palette、材料 materials、关键元素 keyElements）/);
});

test('v0.4b prompts carry primary zone, role, shared contract and accepted same-zone usage; style audit stays advisory', (t) => {
  const { engine } = makeEngine(t);
  openTestProject(engine);
  let status = engine.status('test');
  assert.equal(status.zonePlan.T1.zoneId, 'Z1');
  assert.equal(status.zonePlan.T2.zoneId, 'Z2');
  assert.ok(status.styleAudit.zones.some((zone) => zone.zoneId === 'Z1' && zone.primaryTiles.join(',') === 'T1,T3'));
  assert.deepEqual(status.styleAudit.zones.find((zone) => zone.zoneId === 'Z5').supportingTiles, ['T1', 'T2'], 'a shared transition zone with no primary tile records the overlapping supporting tiles');

  const first = engine.tileTask('test');
  assert.equal(first.tileId, 'T1');
  assert.equal(first.zoneId, 'Z1');
  assert.equal(first.zoneRole, '西北入口花庭');
  assert.match(first.prompt, /主分区：Z1「花庭与水景」/);
  assert.match(first.prompt, /本块角色：西北入口花庭/);
  assert.match(first.prompt, /配色：粉、绿、浅蓝/);
  assert.match(first.prompt, /密度：前疏后密/);
  assert.match(first.prompt, /母题：圆形花坛/);
  assert.match(first.prompt, /目前没有同主题区已接受的施工块/);
  assert.equal(engine.submitTile('test', 'T1', REPLIES.T1).ok, true);

  let second = engine.tileTask('test');
  assert.equal(second.tileId, 'T2', 'Z2 has no completed tile yet and is the next pending tile');
  assert.equal(second.zoneId, 'Z2');
  assert.match(second.prompt, /目前没有同主题区已接受的施工块/);
  assert.equal(engine.submitTile('test', 'T2', REPLIES.T2).ok, true);

  const third = engine.tileTask('test');
  assert.equal(third.tileId, 'T3');
  assert.equal(third.zoneId, 'Z1');
  assert.match(third.prompt, /同主题区 Z1 已完块的共享风格摘要/);
  assert.match(third.prompt, /T1（西北入口花庭）/);
  assert.match(third.prompt, /flower-daisy/);
  assert.match(third.prompt, /必须延续，不可另起一套/);
  assert.equal(engine.submitTile('test', 'T3', REPLIES.T3).ok, true);

  status = engine.status('test');
  const z1 = status.styleAudit.zones.find((zone) => zone.zoneId === 'Z1');
  assert.deepEqual(z1.completedTiles, ['T1', 'T3']);
  assert.deepEqual(z1.sharedCatalogIds, ['flower-daisy']);
  const state = engine.load('test');
  assert.deepEqual(state.tiles.find((tile) => tile.id === 'T1').usedCatalogIds, ['flower-daisy']);
  const fourth = engine.tileTask('test');
  assert.equal(fourth.tileId, 'T4');
  assert.match(fourth.prompt, /T2（广场与休憩主体）/);
  assert.match(fourth.prompt, /flower-daisy/);

  const divergent = engine.load('test');
  divergent.tiles.find((tile) => tile.id === 'T3').reply = REPLIES.T3.replace('flower-daisy', 'flower-sunflower');
  assert.ok(finalIssues(divergent).some(([level, text]) => level === 'warn' && /主题区 Z1「花庭与水景」的已完块 T1、T3 没有共用的目录物件/.test(text)), 'same-zone style drift is surfaced as an advisory warning');

  const withHalfRoad = engine.load('test');
  withHalfRoad.workBase.objects.push({ id: 'seam-road-probe', catalogId: 'path-cobblestone', x: 24, y: 119, rotation: 0, elevation: 0 });
  assert.ok(finalIssues(withHalfRoad).some(([level, text]) => level === 'warn' && /接缝 T1↔T3（Z1）有 1 行\/列道路只出现在边界一侧/.test(text)), 'a road ending on only one side of a same-zone seam is surfaced for review');
});

test('pm_propose_concept validates bounds, routes and renders a real PNG preview', (t) => {
  const { engine } = makeEngine(t);
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: 'concept', theme: '测试', style: '自然' });
  assert.throws(() => engine.proposeConcept('concept', { ...CONCEPT, zones: [{ id: 'Z1', name: '出界', bounds: '20,104-80,123' }] }, { render: false }), /超出设计区域/);
  assert.throws(() => engine.proposeConcept('concept', { ...CONCEPT, routes: [{ name: '出界', points: [[20, 104], [99, 104]] }] }, { render: false }), /点超出 area/);
  const proposed = engine.proposeConcept('concept', CONCEPT);
  assert.equal(proposed.ok, true);
  assert.equal(proposed.phase, 'concept-review');
  assert.ok(proposed.concept.imagePath && fs.existsSync(proposed.concept.imagePath));
  assert.ok(fs.statSync(proposed.concept.imagePath).size > 5000);
  const conceptPng = fs.readFileSync(proposed.concept.imagePath);
  assert.ok(conceptPng.readUInt32BE(20) > 1150, 'concept viewport reserves room for legends and notes instead of cropping them');
  const conceptSvg = fs.readFileSync(proposed.concept.imagePath.replace(/\.png$/i, '.svg'), 'utf8');
  assert.ok(conceptSvg.indexOf('<polyline') < conceptSvg.indexOf('Z1 花庭'), 'routes are painted before zone labels');
  assert.ok(conceptSvg.indexOf('<circle') < conceptSvg.indexOf('Z1 花庭'), 'node circles are painted before zone labels so they cannot obscure names');
  const conceptHtml = fs.readFileSync(proposed.concept.imagePath.replace(/\.png$/i, '.html'), 'utf8');
  assert.ok(!/max-height\s*:\s*790px/.test(conceptHtml), 'concept map is not vertically squashed by a fixed max-height');
  assert.match(proposed.previewMarkdown, /!\[主题分区概念图\]/);
  assert.equal(proposed.concept.zones.length, 3);
  assert.equal(proposed.concept.approved, false);
});

test('tile gate requires real terrain work and keeps prior accepted state on rejection', (t) => {
  const { engine } = makeEngine(t);
  openTestProject(engine);
  const noTerrain = `title: 插件验收小花园 · T1
area: 20,104-35,119
objects:
  flower-daisy 24 112 0
`;
  const bad = engine.submitTile('test', 'T1', noTerrain);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('\n'), /至少需要 8 格/);
  assert.equal(engine.status('test').stats.error, 1);
  assert.equal(engine.status('test').stats.ok, 0);
  assert.equal(engine.load('test').workBase.objects.length, 0);

  const good = engine.submitTile('test', 'T1', REPLIES.T1);
  assert.equal(good.ok, true);
  assert.equal(good.terrainChanged, 16);
  assert.equal(engine.status('test').stats.ok, 1);

  const badRedo = engine.submitTile('test', 'T1', noTerrain);
  assert.equal(badRedo.ok, false);
  assert.match(badRedo.note, /旧的已合并版本仍然保留/);
  const after = engine.load('test');
  assert.equal(after.tiles.find((tile) => tile.id === 'T1').status, 'ok');
  assert.equal(after.workBase.objects.length, 1, 'failed overwrite must not drop the accepted object');
});

test('complete workflow: official preflight, stable candidate, real evidence gate, finalize', (t) => {
  const { engine, dir } = makeEngine(t);
  openTestProject(engine);
  acceptAll(engine);
  const checked = engine.finalCheck('test');
  assert.equal(checked.ok, true, checked.issues.map((x) => x.text).join('\n'));
  assert.equal(checked.preflightVersion, '2.5.882');
  assert.equal(fs.existsSync(checked.savePath), true);
  assert.equal(checked.areaAudit.clean, true);
  assert.equal(checked.areaAudit.terrainChangedOutside, 0);
  assert.equal(checked.areaAudit.newObjectsFootprintOutside, 0);
  assert.ok(checked.areaAudit.terrainChangedInside > 0);
  assert.ok(checked.areaAudit.newObjects > 0);
  const again = engine.finalCheck('test');
  assert.equal(again.saveHash, checked.saveHash, 'rechecking the same tiles must not change the candidate hash');
  assert.equal(again.savePath, checked.savePath);

  assert.throws(() => engine.recordReview('test', { shotPath: checked.savePath, verdict: 'accepted', notes: 'fake' }), /not a recorded real 3D preview/);
  const state = engine.load('test');
  const bareShot = path.join(dir, 'shots', 'bare-3d-only.png');
  fs.mkdirSync(path.dirname(bareShot), { recursive: true });
  fs.writeFileSync(bareShot, PNG_1X1);
  writePreviewCapture(dir, {
    shotPath: bareShot, savePath: state.final.savePath, saveHash: sha256FileForPlugin(state.final.savePath),
    shotSha256: sha256FileForPlugin(bareShot), width: 1, height: 1, bytes: PNG_1X1.length, capturedAt: new Date().toISOString(),
  });
  assert.throws(() => engine.recordReview('test', { shotPath: bareShot, verdict: 'accepted', notes: '只检查了 3D，缺少边界审计图。' }), /missing its exact selection-boundary audit preview/);
  const shot = recordDummyPreview(dir, state);
  const review = engine.recordReview('test', { shotPath: shot, verdict: 'accepted', notes: '检查真实 3D 总览后接受。' });
  assert.equal(review.ok, true);
  const finished = engine.finalize('test');
  assert.equal(finished.ok, true);
  assert.equal(finished.saveHash, checked.saveHash);
  assert.equal(fs.existsSync(finished.reportPath), true);
  assert.match(fs.readFileSync(finished.reportPath, 'utf8'), /accepted/);
  assert.match(fs.readFileSync(finished.reportPath, 'utf8'), /选区审计/);
  assert.match(fs.readFileSync(finished.reportPath, 'utf8'), /选区边界审计图 SHA-256/);
  assert.match(fs.readFileSync(finished.reportPath, 'utf8'), /主题区共享风格与接缝复核/);
  assert.match(fs.readFileSync(finished.reportPath, 'utf8'), /已完块共用目录物件.*flower-daisy/);
  assert.match(fs.readFileSync(finished.reportPath, 'utf8'), /Z5「晴风花甸」.*由相交施工块共同承接共享\/过渡风格/);
  assert.equal(finished.areaAuditPreviewPath, path.join(path.dirname(state.final.savePath), `area-audit-${checked.saveHash.slice(0, 12)}.png`));
  assert.equal(engine.status('test').final.areaAuditPreviewPath, finished.areaAuditPreviewPath);
  assert.equal(engine.load('test').phase, 'finalized');
});

test('v0.4 final area-audit preview renders a real orange-boundary PNG with matching metrics and report evidence', (t) => {
  const { engine, dir } = makeEngine(t);
  openTestProject(engine);
  acceptAll(engine);
  const checked = engine.finalCheck('test');
  assert.equal(checked.ok, true, checked.issues.map((x) => x.text).join('\n'));
  const state = engine.load('test');
  const direct = renderAreaAuditPreview({
    workBase: state.workBase, area: state.area, audit: state.final.areaAudit,
    title: state.plan.title, pngPath: path.join(dir, 'direct-audit.png'),
  });
  assert.ok(fs.existsSync(direct.pngPath) && fs.statSync(direct.pngPath).size > 10000);
  assert.ok(fs.existsSync(direct.htmlPath) && fs.existsSync(direct.svgPath));
  const png = fs.readFileSync(direct.pngPath);
  assert.equal(png.readUInt32BE(0), 0x89504e47);
  assert.equal(png.readUInt32BE(16), 1400);
  assert.ok(png.readUInt32BE(20) > 1000);
  const svg = fs.readFileSync(direct.svgPath, 'utf8');
  const html = fs.readFileSync(direct.htmlPath, 'utf8');
  assert.match(svg, /stroke="#e8590c"/);
  assert.match(svg, /aria-label="最终选区边界审计图"/);
  assert.match(html, /选区外地形改动/);
  assert.match(html, /数据审计通过：选区外没有新增设计改动/);
  assert.match(html, /橙色粗框＝用户确认的设计选区/);

  const preview = engine.ensureAreaAuditPreviewForSave(checked.savePath);
  assert.equal(preview.projectId, 'test');
  assert.equal(preview.path, path.join(path.dirname(checked.savePath), `area-audit-${state.final.saveHash.slice(0, 12)}.png`));
  assert.equal(preview.width, 1400);
  assert.ok(preview.height > 1000 && preview.size > 10000);
  assert.equal(preview.sha256, sha256FileForPlugin(preview.path));
  assert.equal(preview.audit.clean, true);
  assert.equal(engine.ensureAreaAuditPreviewForSave(path.join(dir, 'not-a-final-save.json')), null);
  assert.equal(engine.status('test').final.areaAuditPreviewPath, preview.path);
});

test('blank loading-frame screenshots are rejected while a real rendered 3D overview is accepted', { skip: !fs.existsSync(new URL('./v03-final-3d.png', import.meta.url)) }, () => {
  assert.equal(looksLikeLoadingFrame(PNG_1X1), true, 'the tiny blank/loading card is not evidence');
  const realOverview = fs.readFileSync(new URL('./v03-final-3d.png', import.meta.url));
  assert.ok(realOverview.length > 100000);
  assert.equal(looksLikeLoadingFrame(realOverview), false, 'a real textured official-site 3D screenshot passes');
});

test('official repair dialog adds actionable path/slope troubleshooting without inventing object identities', () => {
  const g = repairDialogGuidance('修复地图 这张地图有些地方不符合当前版本的建造规则，需要先修复。自动修复 移动 2 个 手动修复 待放置 2 个');
  assert.ok(g.includes('移动 2 个') && g.includes('待放置 2 个'));
  assert.ok(g.includes('路径/道路/桥是否经过高低差变化的格子'));
  assert.ok(g.includes('不要只移动花朵'));
  assert.ok(g.includes('本地预检通过不等于线上一定可放置'));
  assert.equal(repairDialogGuidance('导入失败：文件不是有效的 JSON'), '');
});

test('changes_required cannot be flipped to accepted without changing the candidate', (t) => {
  const { engine, dir } = makeEngine(t);
  openTestProject(engine);
  acceptAll(engine);
  const first = engine.finalCheck('test');
  assert.equal(first.ok, true);
  const shot = recordDummyPreview(dir, engine.load('test'));
  engine.recordReview('test', { shotPath: shot, verdict: 'changes_required', notes: '需要调整地形。', issues: ['调整水池'] });
  assert.throws(() => engine.recordReview('test', { shotPath: shot, verdict: 'accepted', notes: '没有修改就接受' }), /没有变化/);
  const revised = REPLIES.T1.replace('22,107-25,110', '22,107-25,111');
  const changed = engine.submitTile('test', 'T1', revised);
  assert.equal(changed.ok, true, JSON.stringify(changed.errors));
  const second = engine.finalCheck('test');
  assert.equal(second.ok, true, second.issues.map((x) => x.text).join('\n'));
  assert.notEqual(second.saveHash, first.saveHash);
  const newShot = recordDummyPreview(dir, engine.load('test'), 1);
  assert.equal(engine.recordReview('test', { shotPath: newShot, verdict: 'accepted', notes: '修改后重新检查真实 3D 并接受。' }).ok, true);
  assert.equal(engine.finalize('test').ok, true);
});

test('new tile object ids avoid ids already present in the imported base', (t) => {
  const { engine } = makeEngine(t);
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: 'ids', layoutMode: 'fixed' });
  const seeded = engine.load('ids');
  seeded.base.objects.push({ id: 'big-T1-1', catalogId: 'flower-daisy', x: 100, y: 108, rotation: 0, elevation: 0 });
  engine.save(seeded);
  approveTestConcept(engine, 'ids');
  assert.equal(engine.submitPlan('ids', PLAN).ok, true);
  assert.equal(engine.submitTile('ids', 'T1', REPLIES.T1).ok, true);
  const newObjects = engine.load('ids').workBase.objects.filter((object) => object.id !== 'big-T1-1');
  assert.equal(newObjects.length, 1);
  assert.notEqual(newObjects[0].id, 'big-T1-1');
  assert.match(newObjects[0].id, /^big-T1-\d+$/);
});

test('catalog lookup uses AND semantics and returns real ids', () => {
  const hit = queryCatalog({ query: 'flower 向日葵', limit: 120 });
  assert.equal(hit.ok, true);
  assert.ok(hit.items.some((item) => item.id === 'flower-sunflower'));
  const none = queryCatalog({ query: '向日葵 definitely-no-such-word' });
  assert.equal(none.items.length, 0);
  const one = queryCatalog({ id: 'decoration-meadow-nap-tent' });
  assert.equal(one.ok, true);
  assert.equal(one.item.w, 3);
  assert.equal(one.item.h, 3);
});

function injectBlockedPreference(engine, id, blocked) {
  const state = engine.load(id);
  state.furniturePreferences = { soft: { materials: [], colors: [], series: [], categories: [] }, hard: { excludeMaterials: ['metal'], excludeColors: [], excludeSeries: [], excludeCategories: [] }, hardExcludedIds: [blocked] };
  engine.save(state);
  return fs.readFileSync(engine.statePath(id), 'utf8');
}

test('hard furniture preferences reject excluded item in submitPlan without changing state', (t) => {
  const { engine } = makeEngine(t); const id = 'plan-preference-gate';
  engine.open({ mapId: 'hexia', area: '20,104-51,123', tileSize: 16, projectId: id, theme: 'test', style: 'natural', extra: 'all tiles real terrain' });
  engine.proposeConcept(id, CONCEPT, { render: false }); engine.approveConcept(id);
  const before = injectBlockedPreference(engine, id, 'flower-daisy');
  const result = engine.submitPlan(id, PLAN);
  assert.equal(result.ok, false); assert.equal(result.code, 'E_FURNITURE_PREFERENCE_EXCLUDED'); assert.deepEqual(result.blockedCatalogIds, ['flower-daisy']);
  assert.equal(fs.readFileSync(engine.statePath(id), 'utf8'), before);
});

test('hard furniture preferences reject submitTile before merge and reject finalCheck for already accepted tiles', (t) => {
  const { engine } = makeEngine(t); const id = 'tile-preference-gate'; openTestProject(engine, id);
  let before = injectBlockedPreference(engine, id, 'flower-daisy');
  let result = engine.submitTile(id, 'T1', REPLIES.T1);
  assert.equal(result.ok, false); assert.equal(result.code, 'E_FURNITURE_PREFERENCE_EXCLUDED'); assert.deepEqual(result.blockedCatalogIds, ['flower-daisy']);
  assert.equal(fs.readFileSync(engine.statePath(id), 'utf8'), before);
  // Clear the preference long enough to accept all tiles, then add it again:
  // previously accepted tiles with an excluded id must block finalCheck until
  // the user explicitly relaxes or revises them.
  let state = engine.load(id); delete state.furniturePreferences; engine.save(state); acceptAll(engine, id);
  before = injectBlockedPreference(engine, id, 'flower-daisy');
  result = engine.finalCheck(id);
  assert.equal(result.ok, false); assert.equal(result.code, 'E_FURNITURE_PREFERENCE_EXCLUDED'); assert.deepEqual(result.blockedCatalogIds, ['flower-daisy']);
  assert.equal(fs.readFileSync(engine.statePath(id), 'utf8'), before);
});


test('terrainCapacity excludes sand/sea/water cells from deployable area',()=>{const base={width:4,height:3,zones:[2,2,1,0,2,4,2,1,2,2,2,0]};assert.deepEqual(terrainCapacity(base,{x1:0,y1:0,x2:3,y2:2}),{totalCells:12,deployableCells:7,unavailableCells:5,deployablePercent:58});assert.deepEqual(terrainCapacity(base,{x1:2,y1:0,x2:3,y2:0}),{totalCells:2,deployableCells:0,unavailableCells:2,deployablePercent:0});});

test('concept functional area budget is enforced: missing, above local deployable capacity, or aggregate over site capacity reject',t=>{const {engine}=makeEngine(t);const id='functional-budget-probe';engine.open({mapId:'hexia',area:'20,104-51,123',tileSize:16,projectId:id,theme:'测试',style:'自然'});const clone=()=>JSON.parse(JSON.stringify(CONCEPT));let c=clone();delete c.zones[0].functionalCells;assert.throws(()=>engine.proposeConcept(id,c,{render:false}),/必须声明正整数 functionalCells/);c=clone();c.zones[0].functionalCells=9999;assert.throws(()=>engine.proposeConcept(id,c,{render:false}),/超过本区实际可部署上限/);c=clone();c.zones[0].functionalCells=312;c.zones[1].functionalCells=316;c.zones[2].functionalCells=120;assert.throws(()=>engine.proposeConcept(id,c,{render:false}),/functionalCells 合计 .* 超过整个选区可部署上限/);const ok=engine.proposeConcept(id,clone(),{render:false});assert.equal(ok.ok,true);assert.deepEqual(ok.concept.zones.map(z=>z.functionalCells),[240,240,60]);assert.equal(ok.concept.siteCapacity.deployableCells>=540,true);});

test('memory overview is a small read-only derived handoff across projects and does not change active project',t=>{const {engine}=makeEngine(t);engine.open({mapId:'hexia',area:'20,104-51,123',tileSize:16,projectId:'handoff-old',theme:'旧项目',style:'自然'});approveTestConcept(engine,'handoff-old');engine.open({mapId:'hexia',area:'20,104-51,123',tileSize:16,projectId:'handoff-new',theme:'新项目',style:'自然'});const before=fs.readFileSync(engine.statePath('handoff-new'),'utf8');const active=engine.activeId();const o=engine.memoryOverview();assert.equal(o.readOnly,true);assert.equal(o.count,2);assert.equal(o.projects.some(x=>x.projectId==='handoff-old'&&x.phase==='plan'),true);assert.equal(o.projects.some(x=>x.projectId==='handoff-new'),true);assert.equal(engine.activeId(),active,'overview never switches active project');assert.equal(fs.readFileSync(engine.statePath('handoff-new'),'utf8'),before,'overview never writes project state');assert.equal(JSON.stringify(o).includes('functionalCells'),false,'overview does not dump full concept or design body');assert.equal(o.projects.every(x=>x.nextAction.length<=420&&x.title.length<=120),true);});

test('session project cursors are independent, survive global active changes and invalid sessions never inherit a project',t=>{const {engine}=makeEngine(t);engine.open({mapId:'hexia',area:'20,104-51,123',tileSize:16,projectId:'cursor-a',theme:'会话A',style:'自然'});engine.setSessionProject('session-A','cursor-a');engine.open({mapId:'hexia',area:'20,104-51,123',tileSize:16,projectId:'cursor-b',theme:'会话B',style:'自然'});engine.setSessionProject('session-B','cursor-b');assert.equal(engine.sessionProjectId('session-A'),'cursor-a');assert.equal(engine.sessionProjectId('session-B'),'cursor-b');assert.equal(engine.sessionProjectId('session-C'),null);assert.equal(engine.memoryOverview({sessionId:'session-A'}).activeProjectId,'cursor-a');assert.equal(engine.memoryOverview({sessionId:'session-B'}).activeProjectId,'cursor-b');assert.equal(engine.memoryOverview({sessionId:'session-C'}).activeProjectId,null);engine.setSessionProject('session-A','cursor-b');assert.equal(engine.sessionProjectId('session-A'),'cursor-b');assert.equal(engine.sessionProjectId('session-B'),'cursor-b');assert.equal(engine.setSessionProject('x','../bad'),null);assert.equal(engine.setSessionProject('x','missing-project'),'missing-project');assert.equal(engine.sessionProjectId('x'),null,'missing state is not treated as a resumable cursor');});

test('revision rectangle maps to overlapping existing tiles read-only and rejects expansion/new-task scope',t=>{const {engine}=makeEngine(t);openTestProject(engine,'revision-map');const before=fs.readFileSync(engine.statePath('revision-map'),'utf8');const r=engine.revisionCandidates('revision-map','20,104-22,106');assert.equal(r.ok,true);assert.equal(r.readOnly,true);assert.equal(r.projectId,'revision-map');assert.deepEqual(r.tileIds,['T1']);assert.equal(r.tiles[0].overlapCells,9);assert.equal(r.tiles[0].coversWholeTile,false);assert.equal(fs.readFileSync(engine.statePath('revision-map'),'utf8'),before);assert.throws(()=>engine.revisionCandidates('revision-map','10,100-22,106'),/必须落在原项目设计范围内/);});

test('successful revision resubmit preserves prior final/review/finalized pointers before clearing current gates',t=>{const {engine}=makeEngine(t);const id='revision-history-probe';openTestProject(engine,id);let st=engine.load(id);st.final={savePath:path.join(engine.projectDir(id),'final','old-save.json'),saveHash:'oldhash123',preflightVersion:'2.5.882'};st.review={verdict:'accepted'};st.finalized={reportPath:path.join(engine.projectDir(id),'final','old-report.md')};st.userReview={accepted:true,saveHash:'oldhash123'};st.library={entryId:'old-library-entry'};engine.save(st);const task=engine.tileTask(id,'T1');assert.equal(task.mode,'same-project-revision');assert.equal(task.priorCandidate.saveHash,'oldhash123');const r=engine.submitTile(id,'T1',REPLIES.T1);assert.equal(r.ok,true,JSON.stringify(r.errors));const after=engine.load(id);assert.equal(after.final,null);assert.equal(after.review,null);assert.equal(after.finalized,null);assert.equal(after.userReview,null);assert.equal(after.revisionHistory.length,1);const h=after.revisionHistory[0];assert.equal(h.revisedTileId,'T1');assert.equal(h.previousFinal.saveHash,'oldhash123');assert.equal(h.previousReviewVerdict,'accepted');assert.equal(h.previousUserAccepted,true);assert.equal(h.previousFinalizedReport.endsWith('old-report.md'),true);assert.equal(h.previousLibraryEntryId,'old-library-entry');});

test('user-confirmed revision scope is persisted without resetting acceptance and tile prompt exposes the previous tile reply',t=>{
  const {engine}=makeEngine(t);const id='scoped-revision-plan';openTestProject(engine,id);acceptAll(engine,id);
  let st=engine.load(id);st.final={savePath:path.join(engine.projectDir(id),'final','old-save.json'),saveHash:'oldhash123',preflightVersion:'2.5.882'};st.review={verdict:'accepted'};st.finalized={reportPath:path.join(engine.projectDir(id),'final','old-report.md')};st.userReview={accepted:true,saveHash:'oldhash123'};st.library={kind:'new',entryId:null};st.libraryDecision={decision:'save_as',entryId:'old-saved-entry',name:'old saved'};engine.save(st);
  const begun=engine.beginRevision(id,'24,112-25,112');
  assert.equal(begun.ok,true);assert.equal(begun.scopeSaved,true);assert.equal(begun.readOnly,false);assert.deepEqual(begun.tileIds,['T1']);
  const afterBegin=engine.load(id);
  assert.equal(afterBegin.revisionScope.area,'24,112-25,112');assert.deepEqual(afterBegin.revisionScope.tileIds,['T1']);assert.equal(afterBegin.revisionScope.previousFinalSaveHash,'oldhash123');assert.equal(afterBegin.revisionScope.previousLibraryEntryId,'old-saved-entry');
  assert.equal(afterBegin.final.saveHash,'oldhash123','beginning a scope must not reset the accepted candidate');assert.equal(afterBegin.review.verdict,'accepted');assert.equal(afterBegin.userReview.accepted,true);assert.equal((afterBegin.revisionHistory||[]).length,0);
  const task=engine.tileTask(id,'T1');
  assert.equal(task.ok,true);assert.equal(task.mode,'same-project-revision');assert.equal(task.previousReply,REPLIES.T1);assert.equal(task.revisionScope.area,'24,112-25,112');
  assert.ok(task.prompt.includes('【局部修订·硬约束】'));assert.ok(task.prompt.includes('flower-daisy 24 112 0'));assert.ok(!task.prompt.includes('请输出一份全新的完整本块设计来覆盖旧版'));
  const outOfScopeTask=engine.tileTask(id,'T2');assert.equal(outOfScopeTask.ok,false);assert.equal(outOfScopeTask.code,'E_REVISION_SCOPE');
});

test('scoped revision rejects any outside-scope terrain/object change without merging, then accepts an inside-only change and records provenance',t=>{
  const {engine}=makeEngine(t);const id='scoped-revision-gate';openTestProject(engine,id);acceptAll(engine,id);
  let st=engine.load(id);st.final={savePath:path.join(engine.projectDir(id),'final','old-save.json'),saveHash:'oldhash123',preflightVersion:'2.5.882'};st.review={verdict:'accepted'};st.finalized={reportPath:path.join(engine.projectDir(id),'final','old-report.md')};st.userReview={accepted:true,saveHash:'oldhash123'};st.library={kind:'new',entryId:null};st.libraryDecision={decision:'save_as',entryId:'old-saved-entry',name:'old saved'};engine.save(st);
  engine.beginRevision(id,'24,112-25,112');const before=engine.load(id);const beforeWork=JSON.stringify(before.workBase);
  const badText=REPLIES.T1.replace('flower-daisy 24 112 0','flower-daisy 24 113 0');const bad=engine.submitTile(id,'T1',badText);
  assert.equal(bad.ok,false);assert.equal(bad.code,'E_REVISION_SCOPE');assert.equal(bad.revisionDiff.clean,false);assert.equal(bad.revisionDiff.terrainChangedOutside,0);assert.equal(bad.revisionDiff.objectsAddedOutside,1);
  const afterBad=engine.load(id);assert.equal(JSON.stringify(afterBad.workBase),beforeWork,'rejected revision must not merge');assert.equal(afterBad.final.saveHash,'oldhash123');assert.equal((afterBad.revisionHistory||[]).length,0);assert.equal(afterBad.revisionScope.area,'24,112-25,112');
  const goodText=REPLIES.T1.replace('flower-daisy 24 112 0','flower-daisy 25 112 0');const good=engine.submitTile(id,'T1',goodText);
  assert.equal(good.ok,true,JSON.stringify(good.errors));const after=engine.load(id);
  assert.equal(after.revisionScope,null);assert.equal(after.final,null);assert.equal(after.review,null);assert.equal(after.finalized,null);assert.equal(after.userReview,null);
  assert.equal(after.revisionHistory.length,1);const h=after.revisionHistory[0];
  assert.equal(h.revisedTileId,'T1');assert.equal(h.previousFinal.saveHash,'oldhash123');assert.equal(h.previousReviewVerdict,'accepted');assert.equal(h.previousUserAccepted,true);assert.equal(h.previousLibraryEntryId,'old-saved-entry');
  assert.equal(h.revisionScope.area,'24,112-25,112');assert.equal(h.revisionScope.revisionDiff.clean,true);assert.equal(h.revisionScope.revisionDiff.objectsAddedInside,1);assert.equal(h.revisionScope.revisionDiff.objectsRemovedInside,1);assert.equal(h.revisionScope.revisionDiff.objectsAddedOutside,0);assert.equal(h.revisionScope.revisionDiff.terrainChangedOutside,0);
  assert.equal((after.workBase.objects||[]).some(obj=>obj.catalogId==='flower-daisy'&&obj.x===25&&obj.y===112),true);
});

test('stage self-check is due after a two-tile batch, captures a separate checkpoint save and records a visual pass without touching acceptance gates',t=>{
  const preset=fs.readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8');assert.ok(preset.includes('- pm_stage_preview'));assert.ok(preset.includes('- pm_stage_review'));
  const {dir,engine}=makeEngine(t);const id='stage-check-batch';openTestProject(engine,id);
  assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);
  assert.equal(engine.status(id).stageCheck.due,false,'one accepted tile is below the batch threshold');
  assert.equal(engine.submitTile(id,'T2',REPLIES.T2).ok,true);
  const due=engine.status(id).stageCheck;assert.equal(due.due,true);assert.equal(due.reason,'batch');assert.equal(due.newSinceLast,2);assert.equal(due.used,0);assert.equal(due.max,3);
  const before=engine.load(id);const prep=engine.stagePreviewSave(id);
  assert.equal(prep.ok,true);assert.equal(prep.sequence,1);assert.equal(prep.due,true);assert.deepEqual(prep.acceptedTileIds,['T1','T2']);assert.deepEqual(prep.remainingTileIds,['T3','T4']);
  assert.equal(fs.existsSync(prep.savePath),true);assert.equal(sha256FileForPlugin(prep.savePath),prep.saveHash);assert.ok(prep.savePath.includes(path.join('stage-checks','checkpoint-1-')));
  engine.recordStagePreviewFailure(id,{saveHash:prep.saveHash,message:'模拟官方站点修复地图拒绝'});
  assert.throws(()=>engine.stagePreviewSave(id),error=>error.code==='E_STAGE_PREVIEW_SAME_STATE'&&/模拟官方站点修复地图拒绝/.test(error.message));
  assert.equal(engine.status(id).stagePreviewFailure.count,1);
  assert.deepEqual(engine.load(id).stageChecks||[],[]);assert.equal(engine.load(id).final,null);assert.equal(JSON.stringify(engine.load(id).workBase),JSON.stringify(before.workBase));
  const shot=path.join(dir,'shots','stage-test.png');fs.mkdirSync(path.dirname(shot),{recursive:true});fs.writeFileSync(shot,PNG_1X1);
  const recorded=engine.recordStagePreview(id,{savePath:prep.savePath,saveHash:prep.saveHash,shotPath:shot,shotSha256:sha256FileForPlugin(shot),width:1,height:1,bytes:PNG_1X1.length});
  assert.equal(recorded.ok,true);assert.equal(recorded.stageCheck.id,'stage-1');assert.equal(recorded.stageCheck.review,null);assert.deepEqual(recorded.stageCheck.acceptedTileIds,['T1','T2']);
  assert.equal(engine.load(id).stagePreviewFailure,null);
  assert.equal(engine.status(id).stageCheck.awaitingReview,'stage-1');assert.throws(()=>engine.stagePreviewSave(id),/还没有调用 pm_stage_review/);
  const checklist={blankOrLoading:'pass',densityAndSpacing:'pass',continuityAndFlow:'pass',undeployableMisuse:'pass',briefAndStyleFit:'pass'};
  const reviewed=engine.recordStageReview(id,{checkId:'stage-1',verdict:'pass',checklist,issues:[],notes:'真实3D预览里已完成的T1/T2连续，未见空白帧、越界或明显密度问题。'});
  assert.equal(reviewed.ok,true);assert.equal(reviewed.review.verdict,'pass');assert.deepEqual(reviewed.review.issues,[]);assert.equal(reviewed.stageCheckStatus.awaitingReview,null);
  const after=engine.load(id);assert.equal(after.final,null);assert.equal(after.review,null);assert.equal(after.finalized,null);assert.equal(after.userReview,null);assert.equal(after.stageChecks.length,1);assert.equal(after.stageChecks[0].review.verdict,'pass');
  assert.throws(()=>engine.recordStageReview(id,{checkId:'stage-1',verdict:'pass',checklist,issues:[],notes:'duplicate'}),/已经有结论/);
});

test('stage revise blocks final-check until the affected tile is reworked and a later real-preview checkpoint records pass',t=>{
  const {dir,engine}=makeEngine(t);const id='stage-check-revise';openTestProject(engine,id);assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);assert.equal(engine.submitTile(id,'T2',REPLIES.T2).ok,true);
  const prep=engine.stagePreviewSave(id);const shot=path.join(dir,'shots','stage-revise.png');fs.mkdirSync(path.dirname(shot),{recursive:true});fs.writeFileSync(shot,PNG_1X1);
  engine.recordStagePreview(id,{savePath:prep.savePath,saveHash:prep.saveHash,shotPath:shot,shotSha256:sha256FileForPlugin(shot),width:1,height:1,bytes:PNG_1X1.length});
  assert.throws(()=>engine.recordStageReview(id,{checkId:'stage-1',verdict:'revise',checklist:{blankOrLoading:'pass',densityAndSpacing:'issue',continuityAndFlow:'pass',undeployableMisuse:'pass',briefAndStyleFit:'pass'},issues:[],notes:'太密'}),/requires at least one issue/);
  const checklist={blankOrLoading:'pass',densityAndSpacing:'issue',continuityAndFlow:'pass',undeployableMisuse:'pass',briefAndStyleFit:'pass'};
  const reviewed=engine.recordStageReview(id,{checkId:'stage-1',verdict:'revise',checklist,issues:['T1/T2交接处花从过密，主路边缘被挤窄'],notes:'真实3D近景可见交界处过密，需要疏开并修正后再验。'});
  assert.equal(reviewed.ok,true);assert.equal(reviewed.review.verdict,'revise');assert.equal(engine.status(id).stageCheck.openRevise,'stage-1');
  assert.equal(engine.submitTile(id,'T3',REPLIES.T3).ok,true);assert.equal(engine.submitTile(id,'T4',REPLIES.T4).ok,true);
  const blocked=engine.finalCheck(id);assert.equal(blocked.ok,false);assert.equal(blocked.code,'E_STAGE_REVIEW_OPEN');assert.match(blocked.nextAction,/pm_stage_preview/);
  const fixed=engine.submitTile(id,'T1',REPLIES.T1);assert.equal(fixed.ok,true);assert.equal(fixed.stageCheck.due,true);assert.equal(fixed.stageCheck.reason,'verify-fix');
  const prep2=engine.stagePreviewSave(id);assert.equal(prep2.sequence,2);assert.notEqual(prep2.saveHash,prep.saveHash);
  const shot2=path.join(dir,'shots','stage-fixed.png');fs.writeFileSync(shot2,PNG_1X1);
  engine.recordStagePreview(id,{savePath:prep2.savePath,saveHash:prep2.saveHash,shotPath:shot2,shotSha256:sha256FileForPlugin(shot2),width:1,height:1,bytes:PNG_1X1.length});
  const passChecklist={blankOrLoading:'pass',densityAndSpacing:'pass',continuityAndFlow:'pass',undeployableMisuse:'pass',briefAndStyleFit:'pass'};
  const passed=engine.recordStageReview(id,{checkId:'stage-2',verdict:'pass',checklist:passChecklist,issues:[],notes:'重新截图确认真实3D里交界花丛已疏开，主路边缘连续。'});
  assert.equal(passed.stageCheckStatus.awaitingReview,null);assert.equal(passed.stageCheckStatus.openRevise,null);assert.equal(engine.load(id).stageChecks[1].review.verdict,'pass');
  const after=engine.finalCheck(id);assert.notEqual(after.code,'E_STAGE_REVIEW_OPEN');assert.equal(engine.load(id).stageChecks.length,2);
});

test('regional pan calibration centers both bottom-left and top-right projects in the real 3D viewer',()=>{
  const bl=regionalPanTarget(35.5,113.5,169,140);assert.deepEqual(bl,{sx:708,sy:440,ex:969,ey:216});
  const tr=regionalPanTarget(155.5,31.5,169,140);assert.deepEqual(tr,{sx:708,sy:440,ex:330,ey:638});
  const center=regionalPanTarget(84.5,70,169,140);assert.deepEqual(center,{sx:708,sy:440,ex:708,ey:440});
  for(const p of [regionalPanTarget(-50,500,169,140),regionalPanTarget(999,999,169,140)]){assert.equal(p.ex>=0&&p.ex<=1416,true);assert.equal(p.ey>=0&&p.ey<=861,true);}
});

test('regional zoom adapts to large selections and reduces magnification for highland relief',()=>{
  const flatLarge={width:169,height:140,selectionWidth:57,selectionHeight:50,relief:0};
  const highlandLarge={width:169,height:140,selectionWidth:58,selectionHeight:54,relief:8};
  assert.equal(regionalZoomSteps(flatLarge),3,'57x50 flat selection uses calibrated 3-click fit');
  assert.equal(regionalZoomSteps(highlandLarge),2,'58x54 highland selection must back off further');
  const medium={width:169,height:140,selectionWidth:50,selectionHeight:45};
  assert.ok(regionalZoomSteps({...medium,relief:8})<regionalZoomSteps({...medium,relief:0}),'relief reserves extra margin on a borderline selection');
  const smallFlat={width:169,height:140,selectionWidth:20,selectionHeight:20,relief:0};
  assert.ok(regionalZoomSteps(smallFlat)>regionalZoomSteps(flatLarge),'small selection can still zoom closer');
  assert.equal(regionalZoomSteps({width:169,height:140,selectionWidth:169,selectionHeight:140,relief:0}),0,'whole map never zooms beyond overview');
  for(const f of [flatLarge,highlandLarge,smallFlat,{width:169,height:140,selectionWidth:58,selectionHeight:54,relief:99},{width:169,height:140}]){const n=regionalZoomSteps(f);assert.ok(Number.isInteger(n)&&n>=0&&n<=7);}
});

test('regional focus carries selected rectangle size and elevation relief for both preview tools',()=>{
  const tokens=Array(12).fill('t1:1');tokens[1*4+1]='t1:8'; // 4x3 work base; (1,1) is inside the selected area and has elevation 8
  const f=regionalFocusForState({id:'project-test',area:{x1:0,y1:0,x2:2,y2:1},workBase:{width:4,height:3,tokens}});
  assert.deepEqual(f,{projectId:'project-test',centerX:1,centerY:0.5,width:4,height:3,selectionWidth:3,selectionHeight:2,relief:7});
  assert.equal(regionalFocusForState({area:{x1:0,y1:0,x2:0,y2:0}}),null);
  const index=fs.readFileSync(new URL('../index.js',import.meta.url),'utf8');
  assert.ok(index.includes('regionalFocus = regionalFocusForState(st);'));
  assert.ok(index.includes('regionalFocus: regionalFocusForState({ ...state, id: prepared.projectId }),'));
});

test('rollback to concept needs explicit retention choice, restores original base, and invalidates all old construction state',t=>{
  const {dir,engine}=makeEngine(t);const id='rollback-keep';openTestProject(engine,id);
  const originalBase=JSON.stringify(engine.load(id).base);
  assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);
  assert.equal(engine.submitTile(id,'T2',REPLIES.T2).ok,true);
  const before=engine.load(id);assert.notEqual(JSON.stringify(before.workBase),originalBase,'construction must actually have changed working base');
  assert.throws(()=>engine.rollbackToConcept(id,{confirmed:false,retainCurrent:true}),e=>e.code==='E_ROLLBACK_CONFIRM_REQUIRED');
  assert.throws(()=>engine.rollbackToConcept(id,{confirmed:true}),e=>e.code==='E_ROLLBACK_RETAIN_CHOICE_REQUIRED');
  assert.deepEqual(engine.load(id).workBase,before.workBase,'failed preconditions never mutate');
  const r=engine.rollbackToConcept(id,{confirmed:true,retainCurrent:true,note:'用户不满意，重新做概念'});
  assert.equal(r.ok,true);assert.equal(r.rolledBackTo,'concept');assert.equal(r.baseRestored,true);assert.equal(r.retainedCurrent.retained,true);
  const kept=r.retainedCurrent;for(const p of [kept.directory,kept.manifestPath,kept.stateSnapshotPath,kept.mapSnapshotPath])assert.equal(fs.existsSync(p),true);
  assert.equal(path.dirname(kept.directory),path.join(dir,'rollback-snapshots',id));
  const snap=JSON.parse(fs.readFileSync(kept.stateSnapshotPath,'utf8'));assert.equal(snap.phase,before.phase);assert.equal(snap.tiles.filter(x=>x.status==='ok').length,2);assert.deepEqual(snap.workBase,before.workBase);
  const snapMap=JSON.parse(fs.readFileSync(kept.mapSnapshotPath,'utf8'));assert.equal(snapMap.format,'petitmaker.map');assert.ok(snapMap.objects.length>=2);
  const after=engine.load(id);
  assert.equal(after.phase,'concept');assert.equal(after.concept,null);assert.equal(after.plan,null);assert.equal(after.planApproval,null);assert.deepEqual(after.tiles,[]);assert.equal(after.final,null);assert.equal(after.review,null);assert.deepEqual(after.reviewHistory,[]);assert.equal(after.finalized,null);assert.equal(after.userReview,null);assert.deepEqual(after.stageChecks,[]);assert.equal(after.stagePreviewFailure,null);assert.equal(after.revisionScope,null);assert.deepEqual(after.revisionHistory,[]);assert.equal(after.library,null);assert.equal(after.libraryDecision,null);
  assert.deepEqual(after.base,before.base);assert.deepEqual(after.workBase,after.base,'workBase must equal untouched pre-design base, not old modified workBase');
  assert.equal(JSON.stringify(after.base),originalBase);
  assert.equal(after.rollbackHistory.length,1);assert.equal(after.rollbackHistory[0].previousPhase,before.phase);assert.equal(after.rollbackHistory[0].retainedCurrent,true);
  assert.equal(engine.status(id).rollbackHistory.length,1);
  assert.throws(()=>engine.submitTile(id,'T1',REPLIES.T1),/还没有总平面|尚未获得用户确认/,'old plan/tiles cannot be reused after rollback');
  const fresh=engine.proposeConcept(id,CONCEPT,{render:false});assert.equal(fresh.ok,true);assert.equal(fresh.phase,'concept-review');assert.equal(fresh.concept.approved,false);
});

test('rollback without retention records explicit discard and creates no user snapshot; index tool requires intent plus keep/discard choice',t=>{
  const {dir,engine}=makeEngine(t);const id='rollback-discard';openTestProject(engine,id);assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);
  const r=engine.rollbackToConcept(id,{confirmed:true,retainCurrent:false,note:'用户明确不保留'});assert.equal(r.ok,true);assert.deepEqual(r.retainedCurrent,{retained:false});assert.equal(fs.existsSync(path.join(dir,'rollback-snapshots')),false);
  assert.equal(engine.status(id).rollbackHistory.at(-1).retainedCurrent,false);
  const after=engine.load(id);assert.equal(after.workBase.tokens.every((x,i)=>x===after.base.tokens[i]),true);
  const index=fs.readFileSync(new URL('../index.js',import.meta.url),'utf8');assert.ok(index.includes("name: 'pm_rollback_to_concept'"));assert.ok(index.includes('call pm_rollback_to_concept({projectId,confirmed:true'));assert.ok(fs.readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8').includes('- pm_rollback_to_concept'));
  assert.ok(index.includes('explicitKeep') && index.includes('explicitDiscard'));
});

test('groundSurfaceCapacity counts both lowland null tokens and highland grass terraces as usable surfaces and excludes only water and non-zone2',()=>{
  const base={width:5,height:2,zones:[2,2,2,2,2,2,1,2,2,2],tokens:['t1:1','t1:7','t1:7','t1:8','t1:0','t2:0','t1:1','t2:8',null,'t0:0']};
  const c=groundSurfaceCapacity(base,{x1:0,y1:0,x2:4,y2:1});
  assert.equal(c.totalCells,10);assert.equal(c.groundCells,7,'typed grass cells plus null lowland (.) are ground; only water and the non-zone2 cell are unavailable');
  assert.equal(c.waterCells,2);assert.equal(c.emptyCells,0);assert.equal(c.blockedZoneCells,1);assert.equal(c.unavailableCells,3);assert.equal(c.elevatedGroundCells,5);assert.equal(c.flatGroundCells,1);assert.equal(c.groundPercent,70);assert.deepEqual(c.byElevation,{'0':3,'1':1,'7':2,'8':1});
  const legend=highlandLegendText();assert.match(legend,/数字1–8＝草地\/高台的高程（不是不可建山体）/);assert.match(legend,/同高程连续格可摆/);assert.match(legend,/字母a–j＝水域/);assert.match(legend,/内部 null\/低地 token，高程0，可摆普通物件/);
});

test('regression: null-rich real lowland shape must not be reported as 7.6% usable (2968 cells → 2664 usable, 89.8%)',()=>{
  const tokens=Array(2968).fill(null);for(let i=0;i<151;i++)tokens[i]='t1:1';for(let i=151;i<226;i++)tokens[i]='t0:0:S3SS';for(let i=226;i<452;i++)tokens[i]='t2:0';for(let i=452;i<529;i++)tokens[i]='t2:0:S3SS';
  const zones=Array(2968).fill(2);zones[2967]=1; // the one non-deployable cell in the real selection
  const base={width:2968,height:1,zones,tokens};
  const c=groundSurfaceCapacity(base,{x1:0,y1:0,x2:2967,y2:0});
  assert.equal(c.totalCells,2968);assert.equal(c.groundCells,2664);assert.equal(c.groundPercent,89.8);assert.equal(c.waterCells,303);assert.equal(c.blockedZoneCells,1);assert.equal(c.flatGroundCells,2438);assert.equal(c.unavailableCells,304);
});

test('plan and tile prompts explicitly refute only-digit-1-flat misconception and include surface counts',t=>{
  const {engine}=makeEngine(t);const id='highland-guidance';openTestProject(engine,id);const st=engine.load(id);
  const planPrompt=engine.planTask(id).prompt;assert.match(planPrompt,/数字1–8是草地台面高程/);assert.match(planPrompt,/不要把高台当作不可摆陡坡/);assert.match(planPrompt,/实际可摆单格的地表/);assert.match(planPrompt,/按高程：/);
  assert.doesNotMatch(planPrompt,/山体等不可建地形不能算作可摆/);
  const tile=engine.tileTask(id,'T1');assert.match(tile.prompt,/本块地表统计/);assert.match(tile.prompt,/数字1–8＝草地\/高台的高程（不是不可建山体）/);assert.match(tile.prompt,/不是只有"1"或"\."才能放/);assert.match(tile.prompt,/全部同一数字或全"\."/);
  const index=fs.readFileSync(new URL('../index.js',import.meta.url),'utf8');assert.ok(!index.includes('the design is FLAT-ONLY'));assert.ok(index.includes('Existing highland terraces shown as digits 1–8 are not all forbidden'));assert.ok(index.includes('Never end a turn with a progress-only message'));assert.ok(index.includes('continuationRequired: true'));
});

test('placementSurvey finds contiguous equal-terrain regions before tiling and prompts carry compact design/road guards',(t)=>{
  const base={width:3,height:3,zones:Array(9).fill(2),tokens:[null,null,'t1:1','t2:0',null,'t1:1','t1:2','t1:2','t1:2']};
  const s=placementSurvey(base,{x1:0,y1:0,x2:2,y2:2});
  assert.equal(s.totalCells,9);assert.equal(s.groundCells,8);assert.equal(s.regionCount,3);
  assert.deepEqual(s.regions.map((r)=>[r.terrain,r.cells,r.x1,r.y1,r.x2,r.y2]),[['.',3,0,0,1,1],['t1:2',3,0,2,2,2],['t1:1',2,2,0,2,1]]);
  assert.match(placementSurveyText(s),/可布置区域勘察/);assert.match(placementSurveyText(s),/\.@0,0-1,1:3格/);
  assert.match(roadCrossingGuideText(),/waterSpan/);assert.match(roadCrossingGuideText(),/heightDrop:1/);assert.match(roadCrossingGuideText(),/差1层/);assert.match(roadCrossingGuideText(),/同一施工块/);assert.match(aestheticGuardrailText(),/主焦景/);
  const {engine}=makeEngine(t);const id='survey-guidance';openTestProject(engine,id);
  const planPrompt=engine.planTask(id).prompt;assert.match(planPrompt,/可布置区域勘察/);assert.match(planPrompt,/bridge-flora|waterSpan/);assert.match(planPrompt,/审美基础护栏/);assert.match(planPrompt,/主色约六成/);
  const tile=engine.tileTask(id,'T1');assert.match(tile.prompt,/可布置区域勘察/);assert.match(tile.prompt,/审美基础护栏/);assert.match(tile.prompt,/道路跨越水\/断崖/);
});

test('adaptive layout balances usable cells, respects the tileSize cap, and falls back without usable ground',()=>{
  const base={width:10,height:6,zones:Array(60).fill(2),tokens:Array(60).fill(null)};
  const area={x1:0,y1:0,x2:9,y2:5};
  const layout=adaptiveTileLayout(base,area,6);
  assert.equal(layout.algorithm,'usable-balanced-bands');
  assert.deepEqual(layout.rowBands,[0,6]);
  assert.deepEqual(layout.colBands,[0,5,10], '10 columns with cap 6 split 5/5 instead of the mechanical 6/4');
  const tiles=buildTileGrid(area,6,null,layout);
  assert.deepEqual(tiles.map((tile)=>[tile.id,tile.x1,tile.y1,tile.x2,tile.y2]),[['T1',0,0,4,5],['T2',5,0,9,5]]);
  assert.ok(tiles.every((tile)=>tile.x2-tile.x1+1<=6&&tile.y2-tile.y1+1<=6));
  assert.equal(tiles[0].x2+1,tiles[1].x1,'tiles remain adjacent and cover the whole selection');
  const water={width:4,height:4,zones:Array(16).fill(2),tokens:Array(16).fill('t2:0')};
  assert.equal(adaptiveTileLayout(water,{x1:0,y1:0,x2:3,y2:3},2).algorithm,'fixed-no-usable-ground');
  // A 3-column water seam (x=6..8) is a possible bridge span. The balance cut
  // must not prefer the free gap and strand col5/col9 on different tiles.
  const tokens=[];for(let y=0;y<4;y++)for(let x=0;x<12;x++)tokens.push(x>=6&&x<=8?'t2:0':null);
  const seamBase={width:12,height:4,zones:Array(48).fill(2),tokens};
  const seamLayout=adaptiveTileLayout(seamBase,{x1:0,y1:0,x2:11,y2:3},7);
  assert.deepEqual(seamLayout.colBands,[0,5,12],'do not deliberately cut inside a potential bridge gap; keep both bank anchors in one tile');
});

test('new projects use one adaptive layout across concept preview, plan prompt, plan validation and tile construction',(t)=>{
  const {engine}=makeEngine(t);const id='adaptive-flow';
  engine.open({mapId:'hexia',area:'20,104-51,123',tileSize:16,projectId:id,theme:'测试',style:'自然',extra:'全部地块都要做实际地形改造。'});
  const layout=engine.load(id).tileLayout;
  assert.equal(layout.algorithm,'usable-balanced-bands');
  assert.deepEqual(layout.rowBands,[0,10,20]);
  assert.deepEqual(layout.colBands,[0,16,32]);
  const conceptPreview=engine.proposeConcept(id,CONCEPT,{render:true});
  assert.equal(conceptPreview.ok,true);
  const previewSvg=fs.readFileSync(engine.load(id).concept.imagePath.replace(/\.png$/i,'.svg'),'utf8');
  assert.ok(previewSvg.includes('x="20" y="114" width="16" height="10" fill="none" stroke="#ffffff"'), 'concept preview draws the same adaptive T3 rectangle as construction');
  assert.equal(engine.approveConcept(id).ok,true);
  const prompt=engine.planTask(id).prompt;
  assert.match(prompt,/按可布置区域自适应切线/);
  assert.match(prompt,/T1: 20,104-35,113/);
  assert.match(prompt,/T3: 20,114-35,123/);
  const planned=engine.submitPlan(id,PLAN);
  assert.equal(planned.ok,true,JSON.stringify(planned.errors));
  const tiles=engine.load(id).tiles;
  assert.deepEqual(tiles.map((tile)=>[tile.id,tile.x1,tile.y1,tile.x2,tile.y2]),[['T1',20,104,35,113],['T2',36,104,51,113],['T3',20,114,35,123],['T4',36,114,51,123]]);
  const task=engine.tileTask(id,'T1');
  assert.match(task.prompt,/area: 20,104-35,113/);
  const adapted=REPLIES.T1.replace('area: 20,104-35,119','area: 20,104-35,113');
  const accepted=engine.submitTile(id,'T1',adapted);
  assert.equal(accepted.ok,true,JSON.stringify(accepted.errors));
});

test('automatic continuation only triggers in already-authorized mechanical stages and respects stop/status/assistant questions',()=>{
  const base={authorization:{editLevel:'scoped_auto',saveMode:'explicit_final',grantedAt:'x',note:'ok'},lifecycle:{status:'active'},planApproval:{approved:true},plan:{title:'x'},tiles:[{id:'T1',status:'pending'}],concept:{approved:true}};
  assert.equal(automaticContinuationReason({...base,phase:'tiles'},{latestUserText:'好的，继续吧',lastAssistantText:'好的，已确认，接下来会开始施工。'}),'finish_approved_tile_work');
  assert.equal(automaticContinuationReason({...base,phase:'tiles'},{latestUserText:'请开始施工',lastAssistantText:'收到。'}),'finish_approved_tile_work');
  assert.equal(automaticContinuationReason({...base,phase:'plan',plan:null},{latestUserText:'可以，开始吧',lastAssistantText:'收到。'}),'write_plan_after_concept_approval');
  assert.equal(automaticContinuationReason({...base,phase:'plan-review',planApproval:{approved:false}},{latestUserText:'好的',lastAssistantText:'收到，已确认。'}),'apply_user_plan_approval');
  assert.equal(automaticContinuationReason({...base,phase:'reviewed'},{latestUserText:'继续',lastAssistantText:'自检完成。'}),'finish_final_verification');
  for(const phase of ['concept','concept-review','finalized','closed'])assert.equal(automaticContinuationReason({...base,phase},{latestUserText:'好的，继续',lastAssistantText:'收到。'}),null,'no auto at '+phase);
  assert.equal(automaticContinuationReason({...base,phase:'tiles'},{latestUserText:'现在进度怎么样？',lastAssistantText:'目前完成一块。'}),null,'status question');
  assert.equal(automaticContinuationReason({...base,phase:'tiles'},{latestUserText:'先停一下，不要继续',lastAssistantText:'好的。'}),null,'explicit stop');
  assert.equal(automaticContinuationReason({...base,phase:'tiles'},{latestUserText:'好的继续',lastAssistantText:'要继续吗？'}),null,'assistant question');
  assert.equal(automaticContinuationReason({...base,phase:'tiles',authorization:{...base.authorization,revokedAt:'now'}},{latestUserText:'继续',lastAssistantText:'收到。'}),null,'revoked');
  assert.equal(automaticContinuationReason({...base,phase:'tiles',lifecycle:{status:'paused'}},{latestUserText:'继续',lastAssistantText:'收到。'}),null,'paused');
  assert.equal(automaticContinuationReason({...base,phase:'tiles',planApproval:{approved:false}},{latestUserText:'继续',lastAssistantText:'收到。'}),null,'plan not approved');
});

test('host turn-stopping hook steers the same turn with a plugin-source reminder and caps repeated nudges',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pm-auto-cont-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dataDir=path.join(root,'data'),libraryDir=path.join(root,'maps'),referenceSettingsDir=path.join(root,'settings'),workspaceRoot=path.join(root,'workspace');fs.mkdirSync(workspaceRoot,{recursive:true});
  const { apply }=await import('../index.js');const eng=new WorkflowEngine(dataDir);eng.open({mapId:'hexia',area:'20,104-51,119',tileSize:16,projectId:'auto-cont-project',theme:'续跑测试',style:'自然'});const s=eng.load('auto-cont-project');s.phase='tiles';s.concept={title:'x',approved:true};s.plan={title:'x',routes:[]};s.planApproval={approved:true,approvedAt:new Date().toISOString()};s.tiles=[{id:'T1',status:'pending',x1:20,y1:104,x2:35,y2:119,zoneId:'Z1',zoneRole:'x'}];eng.save(s);eng.setSessionProject('session-auto-cont','auto-cont-project');
  const listeners=new Map();const ctx={tools:{register:()=>{}},systemPrompt:{section:()=>{}},effect:()=>{},get:()=>undefined,webServer:{register:()=>()=>{}},on:(name,fn)=>listeners.set(name,fn)};
  apply(ctx,{dataDir,libraryDir,referenceSettingsDir,workspaceRoot,browserPath:path.join(root,'missing.exe')});const hook=listeners.get('agent/turn-stopping');assert.ok(hook,'turn-stopping hook must be registered');
  const events=[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'好的，请继续完成。'}]}},{type:'assistant/message',data:{message:{content:[{type:'text',text:'好的，已确认，已知悉，接下来会开始。'}]}}}];
  const steered=[];const agent={id:'session-auto-cont',session:{readEvents:async()=>events},steer:async(message)=>{steered.push(message);}};
  await hook({agent,turn:7,signal:{aborted:false}});assert.equal(steered.length,1);assert.equal(steered[0].source.kind,'petitmaker-design-host-continuation');assert.match(steered[0].content[0].text,/立刻调用下一工具/);assert.match(steered[0].content[0].text,/不是新的用户授权/);
  for(let i=0;i<10;i++)await hook({agent,turn:7,signal:{aborted:false}});assert.equal(steered.length,8,'per-turn cap must stop possible nudging loops');
  await hook({agent,turn:8,signal:{aborted:false}});assert.equal(steered.length,9,'new user turn resets cap');
  const statusEvents=[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'现在进度怎么样了？'}]}},{type:'assistant/message',data:{message:{content:[{type:'text',text:'目前完成一块。'}]}}}];const statusAgent={...agent,session:{readEvents:async()=>statusEvents},steer:async()=>{throw Error('must not steer status query');}};await hook({agent:statusAgent,turn:9,signal:{aborted:false}});
});

test('advise_only blocks every map-edit gate but still allows a plan suggestion; explicit grant unlocks construction',t=>{
  assert.ok(fs.readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8').includes('- pm_edit_authorization'));
  const {engine}=makeEngine(t);const id='authorization-advise';const auth={editLevel:'advise_only',saveMode:'explicit_final',grantedAt:new Date().toISOString(),grantedBy:'user-recorded',note:'用户只要建议，不改地图'};
  openTestProject(engine,id,auth);
  let st=engine.load(id);assert.equal(st.phase,'plan-review');assert.equal(st.planApproval.approved,false);assert.equal(st.tiles.every(tile=>tile.status==='pending'),true);assert.equal(engine.status(id).authorization.mapEditAllowed,false);assert.match(engine.status(id).nextAction,/ADVICE ONLY/);
  for(const fn of [()=>engine.approvePlan(id),()=>engine.tileTask(id,'T1'),()=>engine.submitTile(id,'T1',REPLIES.T1),()=>engine.finalCheck(id)])assert.throws(fn,error=>error.code==='E_EDIT_AUTHORITY_ADVISE');
  const before=JSON.stringify(st.workBase);
  const grant=engine.setEditAuthorization(id,{action:'grant',editLevel:'scoped_auto',saveMode:'never',note:'用户明确改为按批准范围自动修改，只看成图不保存'});
  assert.equal(grant.ok,true);assert.equal(grant.authorization.editLevel,'scoped_auto');assert.equal(grant.authorization.saveMode,'never');assert.equal(grant.authorization.revokedAt,null);
  assert.equal(engine.load(id).phase,'plan-review');assert.equal(engine.approvePlan(id).ok,true);assert.equal(engine.load(id).phase,'tiles');
  const submit=engine.submitTile(id,'T1',REPLIES.T1);assert.equal(submit.ok,true,JSON.stringify(submit.errors));assert.notEqual(JSON.stringify(engine.load(id).workBase),before);
});

test('stage_confirm stores a validated plan but blocks tile tasks until the user explicitly approves the plan',t=>{
  const {engine}=makeEngine(t);const id='authorization-stage';openTestProject(engine,id,{editLevel:'stage_confirm',saveMode:'explicit_final',note:'用户要每个阶段确认'});
  let st=engine.load(id);assert.equal(st.phase,'plan-review');assert.equal(st.planApproval.approved,false);
  assert.throws(()=>engine.tileTask(id,'T1'),/总平面尚未获得用户确认/);assert.throws(()=>engine.submitTile(id,'T1',REPLIES.T1),/总平面尚未获得用户确认/);
  assert.equal(engine.approvePlan(id).ok,true);st=engine.load(id);assert.equal(st.phase,'tiles');assert.equal(st.planApproval.approved,true);
  assert.equal(engine.tileTask(id,'T1').ok,true);assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);
});

test('revoking stops future edits without rolling back accepted tiles/final evidence; regrant is explicit',t=>{
  const {engine}=makeEngine(t);const id='authorization-revoke';openTestProject(engine,id);assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);assert.equal(engine.submitTile(id,'T2',REPLIES.T2).ok,true);
  let st=engine.load(id);st.final={savePath:path.join(engine.projectDir(id),'final','old-save.json'),saveHash:'oldhash123',preflightVersion:'2.5.882'};st.review={verdict:'accepted'};st.finalized={reportPath:path.join(engine.projectDir(id),'final','old-report.md')};st.userReview={accepted:true,saveHash:'oldhash123'};engine.save(st);
  const before=engine.load(id);const work=JSON.stringify(before.workBase);const t1Reply=before.tiles[0].reply;
  const revoked=engine.setEditAuthorization(id,{action:'revoke',note:'用户说先停，已经做好的保留'});assert.equal(revoked.ok,true);assert.equal(revoked.revoked,true);assert.equal(typeof revoked.authorization.revokedAt,'string');
  const after=engine.load(id);assert.equal(JSON.stringify(after.workBase),work);assert.equal(after.tiles[0].status,'ok');assert.equal(after.tiles[0].reply,t1Reply);assert.equal(after.final.saveHash,'oldhash123');assert.equal(after.review.verdict,'accepted');assert.equal(after.finalized.reportPath,before.finalized.reportPath);assert.equal(after.userReview.accepted,true);
  for(const fn of [()=>engine.tileTask(id,'T3'),()=>engine.submitTile(id,'T3',REPLIES.T3),()=>engine.finalCheck(id),()=>engine.submitPlan(id,PLAN)])assert.throws(fn,error=>error.code==='E_EDIT_AUTHORITY_REVOKED');
  const regrant=engine.setEditAuthorization(id,{action:'grant',editLevel:'stage_confirm',saveMode:'explicit_final',note:'用户重新明确授权，按阶段确认'});assert.equal(regrant.ok,true);assert.equal(engine.load(id).authorization.revokedAt,null);assert.equal(engine.tileTask(id,'T3').ok,true);
});

test('project lifecycle pause freezes all workflow mutations and activation, preserves data, resume unlocks; archive is read-only/non-destructive',t=>{
  const {engine}=makeEngine(t);const id='lifecycle-pause';openTestProject(engine,id);assert.equal(engine.status(id).lifecycle.status,'active');assert.ok(fs.readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8').includes('- pm_project_lifecycle'));
  const st=engine.load(id);st.final={savePath:path.join(engine.projectDir(id),'final','keep-final.json'),saveHash:'keep-hash-lifecycle',preflightVersion:'2.5.882'};st.review={verdict:'accepted'};st.finalized={reportPath:path.join(engine.projectDir(id),'final','keep-report.md')};st.userReview={accepted:true,saveHash:'keep-hash-lifecycle'};engine.save(st);const before=engine.load(id);const work=JSON.stringify(before.workBase);
  const paused=engine.setProjectLifecycle(id,{action:'pause',note:'用户说先暂停，进度留着'});assert.equal(paused.ok,true);assert.equal(paused.lifecycle.status,'paused');assert.match(paused.nextAction,/已暂停/);
  for(const fn of [()=>engine.planTask(id),()=>engine.submitPlan(id,PLAN),()=>engine.approvePlan(id),()=>engine.proposeConcept(id,{title:'x',theme:'x',style:'x',zones:[],routes:[],nodes:[]},{render:false}),()=>engine.approveConcept(id),()=>engine.tileTask(id,'T1'),()=>engine.submitTile(id,'T1',REPLIES.T1),()=>engine.beginRevision(id,'20,104-35,119'),()=>engine.stagePreviewSave(id),()=>engine.finalCheck(id),()=>engine.recordReview(id,{shotPath:'x',verdict:'accepted',notes:'x'}),()=>engine.finalize(id),()=>engine.recordUserReview(id,{accepted:true,notes:'x'})])assert.throws(fn,error=>error.code==='E_PROJECT_PAUSED');
  assert.throws(()=>engine.activate(id),error=>error.code==='E_PROJECT_PAUSED');let after=engine.load(id);assert.equal(JSON.stringify(after.workBase),work);assert.equal(after.final.saveHash,'keep-hash-lifecycle');assert.equal(after.tiles.every(tile=>tile.status==='pending'),true);assert.equal(after.userReview.accepted,true);
  const resumed=engine.setProjectLifecycle(id,{action:'resume',note:'用户说继续'});assert.equal(resumed.lifecycle.status,'active');assert.equal(engine.tileTask(id,'T1').ok,true);assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);
  const withFinal=engine.load(id);withFinal.final={savePath:path.join(engine.projectDir(id),'final','keep-final.json'),saveHash:'keep-hash-lifecycle',preflightVersion:'2.5.882'};withFinal.review={verdict:'accepted'};withFinal.finalized={reportPath:path.join(engine.projectDir(id),'final','keep-report.md')};withFinal.userReview={accepted:true,saveHash:'keep-hash-lifecycle'};engine.save(withFinal);
  const archived=engine.setProjectLifecycle(id,{action:'archive',note:'用户要归档，保留成果'});assert.equal(archived.ok,true);assert.equal(archived.lifecycle.status,'archived');assert.match(archived.nextAction,/已归档/);assert.equal(engine.activeId()===id,false);assert.equal(engine.drafts().some(d=>d.projectId===id),false);assert.equal(engine.memoryOverview().projects.find(p=>p.projectId===id)?.lifecycle,'archived');
  for(const fn of [()=>engine.activate(id),()=>engine.tileTask(id,'T2'),()=>engine.submitTile(id,'T2',REPLIES.T2),()=>engine.beginRevision(id,'20,104-35,119'),()=>engine.finalCheck(id),()=>engine.finalize(id),()=>engine.setProjectLifecycle(id,{action:'resume',note:'x'})])assert.throws(fn,error=>error.code==='E_PROJECT_ARCHIVED');
  after=engine.load(id);assert.equal(after.lifecycle.status,'archived');assert.equal(after.tiles[0].status,'ok');assert.equal(after.final.saveHash,'keep-hash-lifecycle');assert.equal(after.userReview.accepted,true);assert.equal(fs.existsSync(after.finalized.reportPath)||after.finalized.reportPath.includes('keep-report'),true);
  const secondArchive=engine.setProjectLifecycle(id,{action:'archive',note:'重复归档幂等'});assert.equal(secondArchive.alreadyArchived,true);
  const restored=engine.setProjectLifecycle(id,{action:'unarchive',note:'用户要恢复归档继续'});assert.equal(restored.lifecycle.status,'active');assert.equal(engine.activate(id).lifecycle.status,'active');assert.equal(engine.tileTask(id,'T2').ok,true);
});

test('stage preview surfaces official preflight errors before launching a browser and leaves no stage check',t=>{
  const {engine}=makeEngine(t);const id='stage-preflight-fail';openTestProject(engine,id);assert.equal(engine.submitTile(id,'T1',REPLIES.T1).ok,true);assert.equal(engine.submitTile(id,'T2',REPLIES.T2).ok,true);
  const st=engine.load(id);st.workBase.objects.push({id:'bad-preview-probe',catalogId:'path-maizeglow-brick',x:22,y:108,rotation:0});engine.save(st);
  let caught=null;try{engine.stagePreviewSave(id);}catch(error){caught=error;}
  assert.ok(caught);assert.equal(caught.code,'E_STAGE_PREVIEW_PREFLIGHT');assert.equal(Array.isArray(caught.issues)&&caught.issues.length>0,true);assert.match(caught.message,/未启动真实站点预览/);
  const after=engine.load(id);assert.equal(after.stageChecks||undefined,undefined);assert.equal(after.stagePreviewFailure||null,null);assert.equal(fs.existsSync(path.join(engine.projectDir(id),'stage-checks')),false);
});
