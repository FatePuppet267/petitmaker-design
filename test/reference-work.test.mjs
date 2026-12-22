import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReferenceSettingsStore } from '../lib/reference-settings.mjs';
import { ReferenceLibrary } from '../lib/reference-library.mjs';
import { referenceWorkId, buildReferenceCard, REFERENCE_CARD_MAX_CHARS } from '../lib/reference-work-archive.mjs';
import { encodePng } from '../lib/local-vision.mjs';

function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function fixture(t, { projectId = 'map-reference-fixture' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-work-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, 'workspace'); fs.mkdirSync(workspaceRoot);
  const store = new ReferenceSettingsStore({ settingsDir: path.join(root, 'home', 'petitmaker-design'), workspaceRoot });
  let now = '2026-12-19T01:30:00.000Z';
  const clock = () => new Date(now);
  const library = new ReferenceLibrary({ store, clock });
  store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  const projectDir = path.join(root, 'source-project'); fs.mkdirSync(projectDir);
  const saveBytes = Buffer.from(JSON.stringify({ format: 'fixture-final-save', projectId }));
  const previewBytes = Buffer.from('fixture real 3D preview bytes for accepted work archive');
  const auditBytes = Buffer.from('fixture exact orange boundary audit bytes');
  const conceptBytes = Buffer.from('fixture approved concept preview bytes');
  const savePath = path.join(projectDir, 'save.json'); fs.writeFileSync(savePath, saveBytes);
  const shotPath = path.join(projectDir, 'shot.png'); fs.writeFileSync(shotPath, previewBytes);
  const auditPath = path.join(projectDir, 'area-audit.png'); fs.writeFileSync(auditPath, auditBytes);
  const conceptPath = path.join(projectDir, 'concept.png'); fs.writeFileSync(conceptPath, conceptBytes);
  const saveHash = hash(saveBytes);
  const state = {
    id: projectId, phase: 'closed', theme: '四季花庭', style: '自然温暖的乡间花庭', extra: '不要拥挤，要有树下看花的安静座位。',
    concept: {
      approved: true, title: '四时漫径 · 夏荫观花庭', theme: '四季花庭', style: '自然温暖的乡间花庭',
      notes: '一甸南敞，四时相依；暖砂主路串起四季，老树与长椅留给安静停留。', imagePath: conceptPath,
      zones: [{ id: 'Z1', name: '春晓花门庭', theme: '初春迎客', role: '西南入口', bounds: { x1: 0, y1: 0, x2: 9, y2: 9 }, style: '柔粉乡间花门', palette: '蜜桃粉、奶油白', materials: ['暖灰细砾', '浅色风化木'], keyElements: ['低矮春花', '圆石路缘'], density: '低至中', motifs: ['花瓣弧线'] }],
      routes: [{ name: '暖砂主路', kind: 'main' }], nodes: [{ name: '树下观花座' }],
    },
    plan: {
      title: '四时漫径总平面', theme: '四季花庭', style: '自然温暖',
      tileZones: { T1: { zoneId: 'Z1', role: '入口花门' } }, tileBriefs: { T1: '用柔粉春花和圆石围出入口，同时保留短草空隙。' },
      terrainGoals: { T1: '把入口北侧抬成低矮春花台地，主路保持平地。' }, routes: [], focal: [], requirements: [],
    },
    final: { savePath, saveHash, preflightVersion: '2.5.882-fixture', areaAudit: { area: '0,0-9,9', areaCells: 100, terrainChangedInside: 18, terrainChangedOutside: 0, newObjects: 20, newObjectsFootprintOutside: 0, originalObjectsMovedOrRemoved: 0, clean: true } },
    review: { verdict: 'accepted', notes: 'THIS IS MODEL SELF-REVIEW, NOT PART OF VISIBLE DESIGN RECORD', issues: [], shotPath, shotSha256: hash(previewBytes), saveHash, areaAuditPreviewPath: auditPath, areaAuditPreviewSha256: hash(auditBytes), reviewedAt: now },
    finalized: { savePath, saveHash, reportPath: path.join(projectDir, 'report.md'), finalizedAt: now },
    userReview: { accepted: true, notes: '用户明确喜欢暖色自然花庭，认可树下安静观花座。', saveHash, at: now },
    reviewHistory: [{ secretInternal: 'must not be archived' }],
  };
  return { root, workspaceRoot, store, library, state, saveBytes, previewBytes, auditBytes, conceptBytes, saveHash, savePath, shotPath, auditPath, conceptPath, setNow: (value) => { now = value; } };
}

test('accepted work archives verified artifacts and visible design notes by official acceptance hash, then deduplicates', (t) => {
  const f = fixture(t);
  const added = f.library.addUserReference({ filePath: f.shotPath, title: '暖木椅参考', note: '用户提供的暖色木椅照片，用于配色' });
  assert.equal(added.ok, true);
  const marked = f.library.markUsedReferences(f.state, { ids: [added.reference.id], note: '借鉴了暖木和米白配色' });
  assert.deepEqual(marked.usedReferenceIds, [added.reference.id]);
  const first = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(first.ok, true);
  assert.equal(first.state, 'archived');
  const expectedId = referenceWorkId(f.state.id, f.saveHash);
  assert.equal(first.workId, expectedId);
  assert.match(first.workId, /^work-[a-f0-9]{16}$/);
  const root = path.join(f.workspaceRoot, '.petitmaker-design', 'reference-library');
  const dir = path.join(root, 'works', first.workId);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['area-audit.png', 'concept.png', 'design-notes.md', 'design.json', 'final-save.json', 'manifest.json', 'preview-3d.png']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'final-save.json')), f.saveBytes);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'preview-3d.png')), f.previewBytes);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'area-audit.png')), f.auditBytes);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'concept.png')), f.conceptBytes);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.kind, 'accepted-work');
  assert.equal(manifest.projectId, f.state.id);
  assert.equal(manifest.saveHash, f.saveHash);
  assert.equal(manifest.title, '四时漫径 · 夏荫观花庭');
  assert.equal(manifest.archivedBy, 'explicit-user-acceptance');
  assert.equal(manifest.acceptedAt, '2026-12-19T01:30:00.000Z');
  assert.equal(manifest.artifacts.preview3d.sha256, hash(f.previewBytes));
  assert.equal(manifest.artifacts.areaAudit.sha256, hash(f.auditBytes));
  assert.equal(manifest.artifacts.finalSave.sha256, f.saveHash);
  assert.equal(manifest.artifacts.design.sha256, hash(fs.readFileSync(path.join(dir, 'design.json'))));
  assert.equal(manifest.usedReferences.length, 1);
  assert.deepEqual({ kind: manifest.usedReferences[0].kind, id: manifest.usedReferences[0].id, title: manifest.usedReferences[0].title }, { kind: 'user-reference', id: added.reference.id, title: '暖木椅参考' });
  const designText = fs.readFileSync(path.join(dir, 'design.json'), 'utf8');
  const notes = fs.readFileSync(path.join(dir, 'design-notes.md'), 'utf8');
  for (const hidden of [f.root, 'THIS IS MODEL SELF-REVIEW', 'secretInternal', 'reviewHistory']) {
    assert.equal(designText.includes(hidden), false, `design.json must not include ${hidden}`);
    assert.equal(notes.includes(hidden), false, `design-notes.md must not include ${hidden}`);
    assert.equal(JSON.stringify(manifest).includes(hidden), false, `manifest must not include ${hidden}`);
  }
  for (const visible of ['四季花庭', '自然温暖的乡间花庭', '一甸南敞', '春晓花门庭', '用户明确喜欢暖色自然']) assert.equal(notes.includes(visible), true, `compact card should include core visible idea: ${visible}`);
  // Full structured detail remains cold in design.json for evidence, but is
  // deliberately not repeated in the small card returned to the model.
  for (const detail of ['暖灰细砾', '柔粉春花', '低矮春花台地', 'THIS IS MODEL SELF-REVIEW', 'reviewHistory']) assert.equal(notes.includes(detail), false, `compact card must not include detailed/internal field: ${detail}`);
  for (const coldDetail of ['暖灰细砾', '柔粉春花', '低矮春花台地']) assert.equal(designText.includes(coldDetail), true, `full design record retains detail for on-demand reading: ${coldDetail}`);
  assert.equal(manifest.referenceCardVersion, 1);
  assert.equal(typeof manifest.referenceCard, 'string');
  assert.equal(manifest.referenceCardChars, [...manifest.referenceCard].length);
  assert.equal(manifest.referenceCardChars <= REFERENCE_CARD_MAX_CHARS, true);
  assert.equal(manifest.referenceCard.includes('暖灰细砾'), false);
  assert.deepEqual(manifest.overrides, { hidden: true, updatedAt: manifest.archivedAt });
  assert.equal(notes.startsWith(manifest.referenceCard), true);
  assert.match(notes, /核心检索卡（最多650字符）/);
  const refMeta = JSON.parse(fs.readFileSync(path.join(root, 'user-references', added.reference.id, 'metadata.json'), 'utf8'));
  assert.ok(refMeta.usedByWorkIds.includes(first.workId), 'reverse usage link recorded on the canonical user reference');
  assert.equal(f.library.status().counts.acceptedWorks, 1);
  assert.equal(f.library.status().counts.userReferences, 1);
  assert.equal(f.library.status().automaticWorkArchive.state, 'enabled_on_next_user_acceptance');

  const repeated = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(repeated.ok, true);
  assert.equal(repeated.state, 'already_archived');
  assert.equal(repeated.workId, expectedId);
  assert.equal(f.library.status().counts.acceptedWorks, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')), manifest);
  // Backward compatibility: an archive written before compact cards existed
  // still returns a bounded card derived from its cold design record.
  const oldManifest = { ...manifest }; delete oldManifest.referenceCard; delete oldManifest.referenceCardVersion; delete oldManifest.referenceCardChars; delete oldManifest.overrides;
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(oldManifest, null, 2));
  assert.equal(f.library.findReferences({ query: '四季花庭', kinds: ['works'] }).returned, 0, 'legacy item without hidden flag is private by default');
  oldManifest.overrides = { hidden: false };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(oldManifest, null, 2));
  const oldHit = f.library.findReferences({ query: '四季花庭', kinds: ['works'] });
  assert.equal(oldHit.returned, 1);
  assert.equal(typeof oldHit.items[0].referenceCard, 'string');
  assert.equal(oldHit.items[0].referenceCardChars <= REFERENCE_CARD_MAX_CHARS, true);
  assert.equal(oldHit.items[0].referenceCard.includes('一甸南敞'), true);
  assert.equal(oldHit.items[0].referenceCard.includes('暖灰细砾'), false);
  assert.equal('summary' in oldHit.items[0], false);
  assert.equal('notesPath' in oldHit.items[0], false);
  assert.equal('preview3dFile' in oldHit.items[0], false);
});

test('auto archive is gated by both switches and accepted=true; integrity failure is reported without partial work or touching acceptance', (t) => {
  const f = fixture(t);
  f.store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.deepEqual(f.library.maybeArchiveAcceptedWork(f.state), { ok: true, state: 'skipped', reason: 'automatic_reference_update_disabled' });
  f.library.ensureOnToolCall();
  const root = path.join(f.workspaceRoot, '.petitmaker-design', 'reference-library');
  assert.equal(f.library.status().counts.acceptedWorks, 0);
  assert.equal(f.library.status().automaticWorkArchive.state, 'disabled');

  f.store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  const rejected = { ...f.state, userReview: { ...f.state.userReview, accepted: false } };
  assert.deepEqual(f.library.maybeArchiveAcceptedWork(rejected), { ok: true, state: 'skipped', reason: 'not_explicitly_accepted' });
  f.store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.deepEqual(f.library.maybeArchiveAcceptedWork(f.state), { ok: true, state: 'skipped', reason: 'reference_library_disabled' });
  assert.equal(fs.readdirSync(path.join(root, 'works')).length, 0);

  f.store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  fs.writeFileSync(f.shotPath, Buffer.from('tampered after recorded acceptance'));
  const failed = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(failed.ok, false);
  assert.equal(failed.state, 'error');
  assert.match(failed.error, /real 3D preview hash does not match/);
  assert.equal(f.library.status().counts.acceptedWorks, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, 'works')), [], 'failed archive leaves neither final nor staging directory');
  assert.equal(f.state.userReview.accepted, true, 'manager did not mutate user review');
  fs.writeFileSync(f.shotPath, f.previewBytes);
  const repaired = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(repaired.ok, true);
  assert.equal(repaired.state, 'archived');
  // Exercise work-to-work linkage by marking the newly archived work as an influence of another project.
  const marked = f.library.markUsedReferences(f.state, { ids: [repaired.workId] });
  assert.deepEqual(marked.marked, [{ kind: 'work', id: repaired.workId, title: '四时漫径 · 夏荫观花庭' }]);
});

test('references can be found only when enabled, are small and filterable, and only explicitly marked references count as used', (t) => {
  const f = fixture(t);
  f.store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.throws(() => f.library.findReferences({ query: '四季花庭' }), (e) => e.code === 'E_REFERENCE_DISABLED');
  f.store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  f.library.ensureOnToolCall();
  const added = f.library.addUserReference({ filePath: f.conceptPath, title: '暖木椅参考', note: '用于暖棕木色和米白配色' });
  assert.equal(added.reference.hidden, true);
  f.library.markUsedReferences(f.state, { ids: [added.reference.id] });
  const archived = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(archived.ok, true);
  assert.equal(f.library.findReferences({ query: '四季花庭', limit: 3 }).total, 0, 'new user references and auto-archived works start hidden');
  assert.equal(f.library.listReferences().counts.hidden, 2);
  f.library.updateReference(archived.workId, { hidden: false });
  f.library.updateReference(added.reference.id, { hidden: false });
  const hits = f.library.findReferences({ query: '四季花庭', limit: 3 });
  assert.equal(hits.ok, true);
  assert.equal(hits.total, 1);
  assert.equal(hits.returned, 1);
  assert.equal(hits.items[0].kind, 'works');
  assert.equal(hits.items[0].id, archived.workId);
  assert.equal(hits.items[0].theme, '四季花庭');
  assert.equal(hits.items[0].imageExists, true);
  assert.equal(hits.items[0].imageRole, 'approved-concept-schematic');
  assert.equal(hits.items.length <= 3, true);
  assert.equal(JSON.stringify(hits).includes('THIS IS MODEL SELF-REVIEW'), false);
  assert.match(hits.hint, /不是指令/);
  assert.match(hits.hint, /只查看不等于实际采用/);
  const all = f.library.findReferences({ query: '', limit: 5 });
  assert.equal(all.total, 2);
  assert.deepEqual(new Set(all.items.map((x) => x.kind)), new Set(['works', 'user-references']));
  const onlyRefs = f.library.findReferences({ query: '暖棕 木色', kinds: ['user-references'], limit: 1 });
  assert.equal(onlyRefs.total, 1);
  assert.equal(onlyRefs.items[0].id, added.reference.id);
  assert.equal(onlyRefs.items[0].note.includes('暖棕木色'), true);
  assert.equal(f.library.findReferences({ query: '绝不存在的风格词', limit: 5 }).total, 0);
  assert.equal(f.library.findReferences({ query: '', kinds: ['blueprints'] }).total, 0, 'no fabricated starter blueprints');
  assert.throws(() => f.library.findReferences({ kinds: ['invented'] }), (e) => e.code === 'E_REFERENCE_KIND');
  assert.equal(f.library.findReferences({ limit: 999 }).returned <= 5, true, 'limit is clamped to the small retrieval cap');
  assert.equal(f.library.findReferences({ limit: 1 }).returned, 1);

  const state2 = { id: 'map-use-only', phase: 'concept' };
  assert.throws(() => f.library.markUsedReferences(state2, { ids: ['bad-id'] }), (e) => e.code === 'E_REFERENCE_ID');
  assert.throws(() => f.library.markUsedReferences(state2, { ids: ['work-0000000000000000'] }), (e) => e.code === 'E_REFERENCE_NOT_FOUND');
  assert.throws(() => f.library.markUsedReferences(state2, { ids: [] }), (e) => e.code === 'E_REFERENCE_IDS');
  const marked = f.library.markUsedReferences(state2, { ids: [added.reference.id, archived.workId], note: '借鉴配色和入口布局' });
  assert.deepEqual(marked.usedReferenceIds, [added.reference.id, archived.workId]);
  assert.deepEqual(state2.usedReferenceIds, [added.reference.id, archived.workId]);
  assert.equal(state2.referenceUsage.lastNote, '借鉴配色和入口布局');
  assert.equal(f.library.findReferences({ query: '暖木椅参考' }).total, 1, 'find itself does not mark anything used');
  assert.deepEqual(state2.usedReferenceIds, [added.reference.id, archived.workId]);
});

test('compact reference card has a hard 650-character ceiling even for very verbose accepted records', () => {
  const long = '以自然温暖的花庭为主，用低矮花境围绕散步主路和安静座位。'.repeat(25);
  const design = {
    theme: '很长的主题'.repeat(20), style: '自然温暖乡间花庭'.repeat(20),
    concept: { title: '标题'.repeat(100), notes: long, zones: Array.from({ length: 12 }, (_v, i) => ({ id: `Z${i + 1}`, name: `第${i + 1}个很长的主题分区名称`, role: long, palette: long, materials: [long], keyElements: [long] })) },
    outcome: { userFeedback: '用户反馈'.repeat(200) },
  };
  const card = buildReferenceCard({ manifest: { title: '一个很长的主标题'.repeat(50), theme: design.theme, style: design.style }, design });
  assert.equal(typeof card, 'string');
  assert.equal([...card].length <= REFERENCE_CARD_MAX_CHARS, true);
  assert.equal(REFERENCE_CARD_MAX_CHARS, 650);
  assert.equal(card.includes('暖灰细砾'), false);
  assert.equal(card.includes('配色：'), false);
  assert.equal(card.includes('逐块'), false);
  assert.equal(card.startsWith('# '), true);
  assert.equal(card.includes('主题：'), true);
  assert.equal(card.includes('核心思路：'), true);
  assert.equal(card.split('\n').length <= 13, true);
});

test('reference library management lists cards/sizes, edits overlay fields, hides from retrieval, restores, and only deletes with exact confirmation', (t) => {
  const f = fixture(t);
  const added = f.library.addUserReference({ filePath: f.conceptPath, title: '原始用户素材标题', note: '原始备注' });
  const archived = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(archived.ok, true);
  const workId = archived.workId; const refId = added.reference.id;
  const initial = f.library.listReferences();
  assert.equal(initial.ok, true);
  assert.equal(initial.total, 2);
  assert.equal(initial.counts.works, 1);
  assert.equal(initial.counts.userReferences, 1);
  assert.equal(initial.totalBytes > 0, true);
  const workItem = initial.items.find((x) => x.id === workId);
  const refItem = initial.items.find((x) => x.id === refId);
  assert.equal(workItem.kind, 'works');
  assert.equal(workItem.hidden, true, 'new auto-archived works are hidden by default');
  assert.equal(workItem.bytes > 0, true);
  assert.equal(workItem.fileCount, 7);
  assert.equal(workItem.referenceCardChars <= 650, true);
  assert.equal(workItem.title, '四时漫径 · 夏荫观花庭');
  assert.equal(refItem.kind, 'user-references');
  assert.equal(refItem.hidden, true, 'new explicit user references are hidden by default');
  assert.equal(initial.counts.hidden, 2);
  assert.equal(refItem.bytes > 0, true);
  assert.equal(refItem.title, '原始用户素材标题');
  assert.deepEqual(f.library.getReferenceImage(workId).bytes, f.conceptBytes, 'approved concept schematic is the primary clean visual when present');
  assert.equal(f.library.getReferenceImage(workId).mediaType, 'image/png');
  assert.deepEqual(f.library.getReferenceImage(refId).bytes, f.conceptBytes);

  const edited = f.library.updateReference(workId, { title: '我的暖色花园案例', note: '重点看中央留白和安静观花座', tags: ['自然', '留白', '暖色'] });
  assert.equal(edited.ok, true);
  assert.equal(edited.reference.title, '我的暖色花园案例');
  assert.equal(edited.reference.referenceCard.startsWith('# 我的暖色花园案例 · 核心参考卡'), true);
  assert.equal(edited.reference.referenceCardChars <= 650, true);
  assert.deepEqual(edited.reference.tags, ['自然', '留白', '暖色']);
  const rawManifest = JSON.parse(fs.readFileSync(path.join(f.workspaceRoot, '.petitmaker-design', 'reference-library', 'works', workId, 'manifest.json'), 'utf8'));
  assert.equal(rawManifest.title, '四时漫径 · 夏荫观花庭', 'original archived evidence title remains untouched');
  assert.equal(rawManifest.overrides.title, '我的暖色花园案例');
  assert.equal(rawManifest.overrides.note, '重点看中央留白和安静观花座');
  assert.equal(rawManifest.overrides.hidden, true, 'editing other fields keeps the default hidden state');
  assert.equal(f.library.findReferences({ query: '留白', kinds: ['works'] }).total, 0, 'hidden-by-default works stay out of retrieval after editing');
  f.library.updateReference(workId, { hidden: false });
  const hitByEditedTag = f.library.findReferences({ query: '留白', kinds: ['works'] });
  assert.equal(hitByEditedTag.total, 1);
  assert.equal(hitByEditedTag.items[0].title, '我的暖色花园案例');
  assert.equal(hitByEditedTag.items[0].note, '重点看中央留白和安静观花座');
  assert.deepEqual(hitByEditedTag.items[0].tags, ['自然', '留白', '暖色']);
  assert.equal(hitByEditedTag.items[0].referenceCard.startsWith('# 我的暖色花园案例'), true);

  const hid = f.library.updateReference(workId, { hidden: true });
  assert.equal(hid.reference.hidden, true);
  assert.deepEqual(hid.reference.tags, ['自然', '留白', '暖色'], 'partial hide keeps existing edits');
  assert.equal(f.library.findReferences({ query: '留白', kinds: ['works'] }).total, 0);
  assert.equal(f.library.findReferences({ query: '', kinds: ['works'] }).total, 0);
  assert.equal(f.library.listReferences().counts.hidden, 2);
  assert.equal(f.library.listReferences().items.find((x) => x.id === workId).hidden, true);
  f.library.updateReference(workId, { hidden: false });
  assert.equal(f.library.findReferences({ query: '留白', kinds: ['works'] }).total, 1);

  const refEdited = f.library.updateReference(refId, { title: '页面布局参考', note: '暖白底与分区卡片', tags: ['界面', '暖白'] });
  assert.equal(refEdited.reference.title, '页面布局参考');
  assert.equal(refEdited.reference.hidden, true);
  assert.equal(f.library.findReferences({ query: '界面', kinds: ['user-references'] }).total, 0);
  f.library.updateReference(refId, { hidden: false });
  assert.equal(f.library.findReferences({ query: '界面', kinds: ['user-references'] }).total, 1);
  assert.equal(f.library.findReferences({ query: '界面', kinds: ['user-references'] }).items[0].note, '暖白底与分区卡片');
  f.library.updateReference(refId, { hidden: true });
  assert.equal(f.library.findReferences({ query: '界面', kinds: ['user-references'] }).total, 0);
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'] }).total, 0);
  f.library.updateReference(refId, { hidden: false });
  assert.equal(f.library.findReferences({ query: '界面', kinds: ['user-references'] }).total, 1);

  assert.throws(() => f.library.updateReference(workId, { title: '' }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => f.library.updateReference(workId, { tags: 'not-array' }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => f.library.updateReference(workId, { tags: Array.from({ length: 13 }, (_v, i) => `t${i}`) }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => f.library.updateReference(workId, { hidden: 'yes' }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => f.library.updateReference(workId, { id: 'work-ffffffffffffffff' }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => f.library.updateReference('../outside', { title: 'x' }), (e) => e.code === 'E_REFERENCE_ID');
  assert.throws(() => f.library.getReferenceImage('../outside'), (e) => e.code === 'E_REFERENCE_ID');
  assert.throws(() => f.library.deleteReference(workId), (e) => e.code === 'E_REFERENCE_CONFIRM');
  assert.throws(() => f.library.deleteReference(workId, { confirmId: refId }), (e) => e.code === 'E_REFERENCE_CONFIRM');
  assert.throws(() => f.library.deleteReference('../outside', { confirmId: '../outside' }), (e) => e.code === 'E_REFERENCE_ID');

  const root = path.join(f.workspaceRoot, '.petitmaker-design', 'reference-library');
  const refDir = path.join(root, 'user-references', refId);
  const workDir = path.join(root, 'works', workId);
  assert.deepEqual(f.library.deleteReference(refId, { confirmId: refId }), { ok: true, id: refId, deleted: true, kind: 'user-references' });
  assert.equal(fs.existsSync(refDir), false);
  assert.equal(fs.existsSync(workDir), true, 'deleting one reference does not touch another');
  assert.equal(fs.existsSync(f.conceptPath), true, 'deleting reference copy keeps the original supplied file');
  assert.equal(f.library.listReferences().total, 1);
  assert.equal(f.library.findReferences({ query: '界面', kinds: ['user-references'] }).total, 0);
  assert.deepEqual(f.library.deleteReference(workId, { confirmId: workId }), { ok: true, id: workId, deleted: true, kind: 'works' });
  assert.equal(fs.existsSync(workDir), false);
  assert.equal(fs.existsSync(f.savePath), true, 'deleting archived copy keeps original project save evidence');
  const empty = f.library.listReferences();
  assert.equal(empty.total, 0); assert.equal(empty.totalBytes, 0);
  assert.equal(f.library.status().counts.acceptedWorks, 0);
  assert.equal(f.library.status().counts.userReferences, 0);
});

test('retrieval supports structured metadata filters on visible works and user references, plus transparent synonym ranking without changing cards', (t) => {
  const f = fixture(t);
  const added = f.library.addUserReference({ filePath: f.conceptPath, title: '界面布局参考', note: '暖白底、清晰分区' });
  f.library.updateReference(added.reference.id, { hidden: false, tags: ['界面', '暖白'] });
  const archived = f.library.maybeArchiveAcceptedWork(f.state);
  f.library.updateReference(archived.workId, { hidden: false, tags: ['自然', '留白'] });
  assert.equal(f.library.findReferences({ query: '', filters: { tags: ['自然'] } }).total, 1);
  assert.equal(f.library.findReferences({ query: '', filters: { tags: ['自然', '缺失标签'] } }).total, 0);
  const structured = f.library.findReferences({ query: '', filters: { theme: ['四季'], style: ['乡间'], colors: ['蜜桃粉'], materials: ['浅色风化木'] } });
  assert.equal(structured.total, 1);
  assert.equal(structured.items[0].id, archived.workId);
  assert.equal(structured.items[0].referenceCardChars <= 650, true);
  assert.equal(f.library.findReferences({ query: '', filters: { colors: ['不存在的青色'] } }).total, 0);
  assert.equal(f.library.findReferences({ query: '', filters: { materials: ['金属'] }, kinds: ['works'] }).total, 0);
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'], filters: { tags: ['界面'] } }).total, 1);
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'], filters: { tags: ['暖白'] } }).total, 1);
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'], filters: { theme: ['四季'] } }).total, 0);
  const syn = f.library.findReferences({ query: '静谧', kinds: ['works'] });
  assert.equal(syn.total, 1);
  assert.equal(syn.items[0].id, archived.workId);
  assert.equal(Array.isArray(syn.expandedTerms), true);
  assert.ok(syn.expandedTerms.includes('安静'));
  assert.equal(syn.items[0].referenceCard.includes('安静'), true);
  assert.equal(f.library.findReferences({ query: '乡野', kinds: ['works'] }).total, 1);
  assert.throws(() => f.library.findReferences({ filters: { unknown: ['x'] } }), (e) => e.code === 'E_REFERENCE_FILTER');
  assert.throws(() => f.library.findReferences({ filters: { tags: Array.from({ length: 9 }, () => 'x') } }), (e) => e.code === 'E_REFERENCE_FILTER');
  assert.throws(() => f.library.findReferences({ filters: { tags: [1] } }), (e) => e.code === 'E_REFERENCE_FILTER');
});

test('helpful/not-helpful feedback persists as a soft ranking signal only: never unhides, deletes, rewrites cards, or overrides relevance', (t) => {
  const f = fixture(t);
  const one = f.library.maybeArchiveAcceptedWork(f.state);
  const stateTwo = { ...f.state, id: 'map-reference-feedback-two' };
  const two = f.library.maybeArchiveAcceptedWork(stateTwo);
  assert.equal(one.ok, true); assert.equal(two.ok, true); assert.notEqual(one.workId, two.workId);
  const firstId = one.workId, secondId = two.workId;
  const helpfulHidden = f.library.setReferenceFeedback(firstId, { verdict: 'helpful' });
  assert.equal(helpfulHidden.ok, true);
  assert.equal(helpfulHidden.reference.hidden, true, 'feedback cannot change private-by-default visibility');
  assert.equal(helpfulHidden.reference.feedback, 'helpful');
  assert.equal(f.library.findReferences({ query: '四季花庭', kinds: ['works'] }).total, 0);
  f.library.updateReference(firstId, { hidden: false });
  f.library.updateReference(secondId, { hidden: false });
  const cardBefore = f.library.listReferences().items.find((x) => x.id === firstId).referenceCard;
  const initial = f.library.findReferences({ query: '四季花庭', kinds: ['works'], limit: 2 }).items.map((x) => x.id);
  assert.equal(initial.length, 2);
  assert.equal(initial[0], firstId, 'marked helpful work ranks ahead of equal-relevance unrated work');
  // The other work receives positive feedback; negative feedback on the first
  // still cannot hide it or drop a relevant match from the result set.
  f.library.setReferenceFeedback(secondId, { verdict: 'helpful' });
  f.library.setReferenceFeedback(firstId, { verdict: 'not_helpful' });
  const ranked = f.library.findReferences({ query: '四季花庭', kinds: ['works'], limit: 2 });
  assert.deepEqual(ranked.items.map((x) => x.id), [secondId, firstId]);
  assert.equal(ranked.items[0].feedback, 'helpful');
  assert.equal(ranked.items[1].feedback, 'not_helpful');
  assert.equal(ranked.items[0].ranking.rank, 1);
  assert.equal(ranked.items[0].ranking.feedbackAdjustment, 5);
  assert.equal(ranked.items[0].ranking.rankScore, ranked.items[0].ranking.relevanceScore + 5);
  assert.equal(ranked.items[1].ranking.feedbackAdjustment, -7);
  assert.equal(ranked.items[1].ranking.rankScore, ranked.items[1].ranking.relevanceScore - 7);
  assert.equal(ranked.items.every((x) => Number.isInteger(x.ranking.rankWithoutFeedback) && x.ranking.rankWithoutFeedback >= 1), true, 'baseline rank without feedback is exposed for A/B comparison');
  assert.equal(ranked.items[0].ranking.rankWithoutFeedback >= 1, true);
  assert.equal(f.library.listReferences().items.find((x) => x.id === firstId).referenceCard, cardBefore);
  assert.equal(f.library.listReferences().items.find((x) => x.id === firstId).hidden, false);
  assert.equal(f.library.findReferences({ query: '不存在的词', kinds: ['works'], limit: 2 }).total, 0, 'positive feedback never bypasses query relevance');
  assert.equal(f.library.findReferences({ query: '四季花庭', kinds: ['blueprints'] }).total, 0);
  // Feedback survives a new manager instance reading the same library.
  const another = new ReferenceLibrary({ store: f.store, clock: () => new Date('2026-12-19T04:00:00.000Z') });
  assert.equal(another.listReferences().items.find((x) => x.id === firstId).feedback, 'not_helpful');
  assert.deepEqual(another.findReferences({ query: '四季花庭', kinds: ['works'], limit: 2 }).items.map((x) => x.id), [secondId, firstId]);
  const cleared = another.setReferenceFeedback(secondId, { verdict: 'clear' });
  assert.equal(cleared.reference.feedback, null);
  assert.deepEqual(another.findReferences({ query: '四季花庭', kinds: ['works'], limit: 2 }).items.map((x) => x.id), [secondId, firstId], 'clearing positive feedback on second leaves it neutral, still ahead of the negatively rated first');
  another.setReferenceFeedback(firstId, { verdict: 'clear' });
  assert.equal(another.listReferences().items.every((x) => x.feedback === null), true);
  assert.deepEqual(new Set(another.findReferences({ query: '四季花庭', kinds: ['works'], limit: 2 }).items.map((x) => x.id)), new Set([firstId, secondId]), 'neutral ties still return both relevant works');
  assert.throws(() => another.setReferenceFeedback(firstId, { verdict: 'bad' }), (e) => e.code === 'E_REFERENCE_FEEDBACK');
  assert.throws(() => another.setReferenceFeedback('bad-id', { verdict: 'helpful' }), (e) => e.code === 'E_REFERENCE_ID');

  const added = f.library.addUserReference({ filePath: f.conceptPath, title: '可评价的素材' });
  f.library.updateReference(added.reference.id, { hidden: false });
  const rated = f.library.setReferenceFeedback(added.reference.id, { verdict: 'helpful' });
  assert.equal(rated.reference.feedback, 'helpful');
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'], limit: 1 }).items[0].feedback, 'helpful');
  f.library.setReferenceFeedback(added.reference.id, { verdict: 'not_helpful' });
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'], limit: 1 }).items[0].feedback, 'not_helpful');
  f.library.setReferenceFeedback(added.reference.id, { verdict: 'clear' });
  assert.equal(f.library.listReferences().items.find((x) => x.id === added.reference.id).feedback, null);
  f.store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.throws(() => f.library.setReferenceFeedback(firstId, { verdict: 'helpful' }), (e) => e.code === 'E_REFERENCE_DISABLED');
});

test('user-designated brief references pin pending before start, bind to only the new project, outrank retrieval regardless of hidden/query/feedback, and unbind per task', (t) => {
  const f = fixture(t); const session = 'session-pin-test';
  const added = f.library.addUserReference({ filePath: f.conceptPath, title: '用户提前给的四季花庭参考', note: '就以这个配色和分区为准' });
  const id = added.reference.id;
  const archived = f.library.maybeArchiveAcceptedWork(f.state); assert.equal(archived.ok, true);
  const pending = f.library.pinReferences({ ids: [id], note: '本次制作指定参考', sessionId: session, state: null });
  assert.equal(pending.scope, 'next'); assert.equal(pending.pinnedReferences[0].id, id); assert.equal(f.library.pendingPins(session).length, 1);
  assert.equal(f.library.findReferences({ query: '', limit: 2 }).total, 0, 'pending pin does not globally unhide or leak before it binds to a task');
  assert.equal(f.library.findReferences({ query: '毫不相关的词', filters: { tags: ['不存在'] }, pinnedIds: [id], limit: 2 }).items[0].id, id);
  const oldProject = { id: 'map-old-pinned', phase: 'tiles_ready', pinnedReferences: [{ id: archived.workId, kind: 'work', title: '旧任务绑定' }] };
  const nextProject = { id: 'map-new-pinned', phase: 'concept' };
  const bound = f.library.bindPendingToStartedProject({ sessionId: session, projectId: nextProject.id, state: nextProject, startingNewTask: true });
  assert.deepEqual(bound.pinnedReferences.map((x) => x.id), [id]); assert.deepEqual(nextProject.pinnedReferences.map((x) => x.id), [id]);
  assert.equal(f.library.pendingPins(session).length, 0, 'pending pins are consumed by exactly one new task start');
  assert.deepEqual(oldProject.pinnedReferences.map((x) => x.id), [archived.workId], 'old unfinished task keeps its own pins for explicit resume, never inherited by the new task');
  const plain = f.library.findReferences({ query: '', limit: 2 }); assert.equal(plain.total, 0, 'pin remains local to task; global hidden state unchanged');
  const pinned = f.library.findReferences({ query: '毫不相关', filters: { tags: ['不存在'] }, pinnedIds: nextProject.pinnedReferences.map((x) => x.id), limit: 2 });
  assert.equal(pinned.total, 1); assert.equal(pinned.items[0].id, id); assert.equal(pinned.items[0].pinned, true);
  assert.equal(pinned.items[0].ranking.pinnedPriority, 1000); assert.equal(pinned.items[0].ranking.rank, 1);
  f.library.setReferenceFeedback(id, { verdict: 'not_helpful' });
  assert.equal(f.library.findReferences({ query: '完全无关', pinnedIds: [id], limit: 1 }).items[0].ranking.rankScore, 1000, 'negative global feedback cannot demote the user’s explicit current-task pin');
  const resumed = { ...nextProject, pinnedReferences: nextProject.pinnedReferences };
  assert.deepEqual(f.library.bindPendingToStartedProject({ sessionId: session, projectId: resumed.id, state: resumed, startingNewTask: false }).pinnedReferences.map((x) => x.id), [id], 'resuming same project keeps its pins');
  const unpinned = f.library.unpinReferences({ state: nextProject, scope: 'current' }); assert.equal(unpinned.cleared, true); assert.deepEqual(nextProject.pinnedReferences, []);
  assert.equal(f.library.listReferences().items.find((x) => x.id === id).hidden, true, 'unpin never deletes or globally unhides');
  const oneMore = f.library.pinReferences({ ids: [id], sessionId: session, state: null });
  assert.equal(oneMore.scope, 'next'); assert.equal(f.library.unpinReferences({ sessionId: session, scope: 'next' }).cleared, true); assert.equal(f.library.pendingPins(session).length, 0);
  assert.throws(() => f.library.pinReferences({ ids: [id, id, id, id], sessionId: session }), (e) => e.code === 'E_REFERENCE_PIN');
  assert.throws(() => f.library.pinReferences({ ids: ['work-0000000000000000'], sessionId: session }), (e) => e.code === 'E_REFERENCE_NOT_FOUND');
  f.store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.throws(() => f.library.pinReferences({ ids: [id], sessionId: session }), (e) => e.code === 'E_REFERENCE_DISABLED');
});

test('feedback history is append-only and context-only reasons never poison global ranking', (t) => {
  const f = fixture(t); const archived = f.library.maybeArchiveAcceptedWork(f.state); const id = archived.workId;
  f.library.updateReference(id, { hidden: false });
  f.library.setReferenceFeedback(id, { verdict: 'helpful' });
  const contextual = f.library.setReferenceFeedback(id, { verdict: 'not_helpful', reason: 'irrelevant', projectId: 'map-context-one' });
  assert.equal(contextual.reference.feedback, 'helpful', 'irrelevant-to-this-request does not erase the item global usefulness');
  assert.equal(contextual.event.appliedToRanking, false); assert.equal(contextual.event.reason, 'irrelevant'); assert.equal(contextual.event.projectId, 'map-context-one');
  f.library.setReferenceFeedback(id, { verdict: 'not_helpful', reason: 'taskConstraint', projectId: 'map-context-two' });
  assert.equal(f.library.listReferences().items.find((x) => x.id === id).feedback, 'helpful');
  f.library.setReferenceFeedback(id, { verdict: 'not_helpful', reason: 'personalPreference' });
  const global = f.library.listReferences().items.find((x) => x.id === id); assert.equal(global.feedback, 'not_helpful');
  f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '只借布局。' }, furnitureDensity: { approval: 'negative', statement: '不要学密度。' } } });
  const events = f.library.readReferenceEvents({ id });
  assert.deepEqual(events.map((e) => e.type), ['feedback', 'feedback', 'feedback', 'feedback', 'approval']);
  assert.deepEqual(events.slice(0, 4).map((e) => e.appliedToRanking), [true, false, false, true]);
  assert.equal(events[4].mode, 'aspectOnly'); assert.equal(events[4].previousMode, 'none'); assert.equal(events[4].aspects.find((a) => a.aspect === 'furnitureDensity').approval, 'negative');
  assert.equal(JSON.stringify(events).includes('不要学密度'), false, 'audit records approval labels/hasStatement, not full statement text');
  const another = new ReferenceLibrary({ store: f.store }); assert.equal(another.readReferenceEvents({ id }).length, 5);
  assert.throws(() => f.library.setReferenceFeedback(id, { verdict: 'not_helpful', reason: 'unknown' }), (e) => e.code === 'E_REFERENCE_FEEDBACK_REASON');
  assert.throws(() => f.library.setReferenceFeedback(id, { verdict: 'helpful', reason: 'personalPreference' }), (e) => e.code === 'E_REFERENCE_FEEDBACK_REASON');
  f.library.setReferenceFeedback(id, { verdict: 'clear' });
  assert.equal(f.library.listReferences().items.find((x) => x.id === id).feedback, null);
  assert.equal(f.library.readReferenceEvents({ id }).at(-1).verdict, 'clear');
});

test('aspect approval hard-gates mixed references: only positive approved statements for the requested purpose, never the original image or negative text', (t) => {
  const f = fixture(t); const archived = f.library.maybeArchiveAcceptedWork(f.state); const id = archived.workId;
  const mixed = f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: {
    layout: { approval: 'positive', statement: '只借鉴分区留白与安静座位的动线关系。' },
    furnitureDensity: { approval: 'negative', statement: '秘密负面家具太拥挤不要学' },
    palette: { approval: 'negative', statement: '入口颜色太杂' },
  } });
  assert.equal(mixed.ok, true); assert.equal(mixed.reference.hidden, false); assert.equal(mixed.reference.approvals.mode, 'aspectOnly');
  assert.equal(mixed.reference.imageFile, undefined, 'management still knows no whole-work visual is authorized by view test');
  const layout = f.library.findReferences({ query: '布局 留白', purpose: ['layout'] });
  assert.equal(layout.total, 1); assert.equal(layout.items[0].referenceView, 'aspectOnly'); assert.deepEqual(layout.items[0].approvedAspects, ['layout']);
  assert.equal(layout.items[0].referenceCard.includes('分区留白'), true);
  assert.equal(JSON.stringify(layout).includes('秘密负面'), false); assert.equal(JSON.stringify(layout).includes('入口颜色太杂'), false);
  assert.equal('imageFile' in layout.items[0], false); assert.equal(layout.items[0].imageExists, false);
  assert.equal(f.library.findReferences({ query: '', purpose: ['furnitureDensity'] }).total, 0);
  assert.equal(f.library.findReferences({ query: '', purpose: ['palette'] }).total, 0);
  assert.equal(f.library.findReferences({ query: '', purpose: ['layout'], pinnedIds: [id] }).total, 1);
  assert.equal(f.library.findReferences({ query: '', purpose: ['furnitureDensity'], pinnedIds: [id] }).total, 0, 'a pinned mixed work still cannot bypass its aspect permission gate');
  const unpurposed = f.library.findReferences({ query: '' });
  assert.equal(unpurposed.total, 1); assert.equal(unpurposed.items[0].referenceCard.includes('分区留白'), true); assert.equal(JSON.stringify(unpurposed).includes('秘密负面'), false); assert.equal('imageFile' in unpurposed.items[0], false);
  assert.equal(f.library.getReferenceImage(id).bytes.length > 0, true, 'management thumbnail remains available locally; it is simply not attached to retrieval');
  f.library.setReferenceApproval(id, { mode: 'quarantine', aspects: {} });
  assert.equal(f.library.findReferences({ query: '', purpose: ['layout'] }).total, 0);
  assert.equal(f.library.findReferences({ query: '' }).total, 0);
  f.library.setReferenceApproval(id, { mode: 'overall', aspects: { furnitureDensity: { approval: 'negative', statement: 'do not copy' } } });
  const whole = f.library.findReferences({ query: '', purpose: ['furnitureDensity'] });
  assert.equal(whole.total, 1); assert.equal(whole.items[0].referenceCard.includes('四时漫径') || whole.items[0].referenceCard.includes('核心参考卡'), true); assert.equal('imageFile' in whole.items[0], true);
  f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '仅布局可借' } } });
  assert.equal(f.library.updateReference(id, { hidden: true }).reference.approvals.mode, 'aspectOnly', 'hiding preserves the approval policy');
  assert.equal(f.library.findReferences({ query: '' }).total, 0);
  assert.equal(f.library.updateReference(id, { hidden: false }).reference.approvals, null, 'legacy quick restore explicitly resets to overall, never silently reuses an old restricted/quarantine view');
  assert.equal(f.library.findReferences({ query: '' }).items[0].referenceView, undefined, 'restored overall view returns full card mode');
  const added = f.library.addUserReference({ filePath: f.conceptPath, title: '混合用户素材' });
  assert.equal(f.library.setReferenceApproval(added.reference.id, { mode: 'aspectOnly', aspects: { palette: { approval: 'positive', statement: '只借暖白与低饱和绿。' }, planting: { approval: 'negative', statement: '坏植物不要学' } } }).ok, true);
  const ref = f.library.findReferences({ query: '', kinds: ['user-references'], purpose: ['palette'] });
  assert.equal(ref.total, 1); assert.equal(ref.items[0].referenceCard.includes('暖白与低饱和绿'), true); assert.equal('imageFile' in ref.items[0], false); assert.equal(ref.items[0].imageExists, false);
  assert.equal(f.library.findReferences({ query: '', kinds: ['user-references'], purpose: ['layout'] }).total, 0);
  assert.equal(JSON.stringify(f.library.findReferences({ query: '', kinds: ['user-references'], purpose: ['palette'] })).includes('坏植物不要学'), false);
  assert.throws(() => f.library.findReferences({ purpose: ['unknown'] }), (e) => e.code === 'E_REFERENCE_PURPOSE');
  assert.throws(() => f.library.setReferenceApproval(id, { mode: 'bad', aspects: {} }), (e) => e.code === 'E_REFERENCE_APPROVAL');
  assert.throws(() => f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: 'x'.repeat(181) } } }), (e) => e.code === 'E_REFERENCE_APPROVAL');
});

test('deterministic aspect suggestions are inactive, bounded editing candidates only and never change retrieval permissions', (t) => {
  const f = fixture(t); const archived = f.library.maybeArchiveAcceptedWork(f.state); const id = archived.workId;
  const before = f.library.listReferences().items.find((x) => x.id === id);
  const s = f.library.suggestReferenceAspects(id);
  assert.equal(s.ok, true); assert.equal(s.aspects.length >= 3, true);
  assert.deepEqual([...new Set(s.aspects.map((x) => x.aspect))].every((a) => Object.hasOwn({ layout: 1, palette: 1, planting: 1, materials: 1, furnitureDensity: 1, terrain: 1, localFeature: 1, buildQuality: 1 }, a)), true);
  assert.equal(s.aspects.every((x) => typeof x.statement === 'string' && x.statement.length > 5 && [...x.statement].length <= 180), true);
  assert.equal(s.note.includes('尚未成为你的审批'), true);
  const after = f.library.listReferences().items.find((x) => x.id === id);
  assert.equal(after.hidden, true); assert.equal(after.approvals, null);
  assert.equal(f.library.findReferences({ query: '', purpose: ['layout'] }).total, 0, 'suggestions do not activate hidden reference');
  const u = f.library.addUserReference({ filePath: f.conceptPath, title: '用户素材' });
  assert.deepEqual(f.library.suggestReferenceAspects(u.reference.id).aspects, [], 'no invented structure for unstructured user image');
  assert.throws(() => f.library.suggestReferenceAspects('work-0000000000000000'), (e) => e.code === 'E_REFERENCE_NOT_FOUND');
});

test('explicit aspect crop binds a derived PNG only to its approved purpose; original stays unchanged and no crop leaks to other purposes', (t) => {
  const f = fixture(t); const rgba = Buffer.alloc(96 * 64 * 4); for (let i = 0; i < 96 * 64; i++) { rgba[i * 4] = 240; rgba[i * 4 + 1] = 120; rgba[i * 4 + 2] = 80; rgba[i * 4 + 3] = 255; } const realPng = path.join(f.workspaceRoot, 'real-concept.png'); fs.writeFileSync(realPng, encodePng({ width: 96, height: 64, rgba })); const added = f.library.addUserReference({ filePath: realPng, title: '待审批局部的真实PNG素材' }); const id = added.reference.id;
  assert.throws(() => f.library.saveApprovedCrop(id, { aspect: 'layout', x1: 2, y1: 2, x2: 22, y2: 18 }), (e) => e.code === 'E_REFERENCE_CROP', 'overall or hidden without aspectOnly cannot save a crop');
  f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '只借布局留白。' }, palette: { approval: 'positive', statement: '只借暖白粉。' } } });
  const crop = f.library.saveApprovedCrop(id, { aspect: 'layout', x1: 4, y1: 4, x2: 24, y2: 20 });
  assert.equal(crop.ok, true); assert.equal(crop.asset.aspect, 'layout'); assert.equal(crop.asset.width, 20); assert.equal(crop.asset.height, 16); assert.match(crop.asset.sha256, /^[a-f0-9]{64}$/); assert.equal(crop.asset.bbox.x1, 4);
  const got = f.library.getAspectImage(id, 'layout'); assert.equal(got.width, 20); assert.equal(got.height, 16); assert.equal(crypto.createHash('sha256').update(got.bytes).digest('hex'), crop.asset.sha256);
  const layout = f.library.findReferences({ query: '布局 留白', purpose: ['layout'] });
  assert.equal(layout.total, 1); assert.equal(layout.items[0].imageRole, 'approved-aspect-crop'); assert.equal(layout.items[0].imageExists, true); assert.equal(layout.items[0].imageCrop.aspect, 'layout'); assert.equal(layout.items[0].imageCrop.width, 20); assert.equal(layout.items[0].imageFile.replace(/\\/g, '/').endsWith(crop.asset.file), true);
  assert.equal(f.library.findReferences({ query: '配色 暖白', purpose: ['palette'] }).items[0].imageExists, false, 'layout crop is not attached for another approved aspect');
  assert.equal('imageFile' in f.library.findReferences({ query: '布局 留白' }).items[0], false, 'no explicit purpose means no aspect image is attached');
  const updated = f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '更新后的布局认可。' }, palette: { approval: 'positive', statement: '只借暖白粉。' } } });
  assert.equal(updated.approvals.aspects.layout.asset.sha256, crop.asset.sha256, 'editing approval statement preserves an existing approved crop');
  assert.throws(() => f.library.saveApprovedCrop(id, { aspect: 'layout', x1: -1, y1: 0, x2: 5, y2: 5 }), (e) => e.code === 'E_REFERENCE_CROP');
  assert.throws(() => f.library.saveApprovedCrop(id, { aspect: 'palette', x1: 0, y1: 0, x2: 5, y2: 5, statement: 'x'.repeat(181) }), (e) => e.code === 'E_REFERENCE_APPROVAL');
  f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'negative', statement: '不要布局。' } } });
  assert.throws(() => f.library.getAspectImage(id, 'layout'), (e) => e.code === 'E_REFERENCE_CROP_NOT_FOUND');
  assert.equal(f.library.findReferences({ query: '布局', purpose: ['layout'] }).total, 0);
});

test('DSH extensionless attachment object is accepted by image signature; global negative feedback pauses aspect-only views until cleared', (t) => {
  const f = fixture(t); const rgba = Buffer.alloc(8 * 8 * 4); for (let i = 0; i < 64; i++) { rgba[i * 4] = 30; rgba[i * 4 + 1] = 150; rgba[i * 4 + 2] = 220; rgba[i * 4 + 3] = 255; } const dir = path.join(f.root, 'attachments'); fs.mkdirSync(dir, { recursive: true }); const attachmentPath = path.join(dir, '7e76b98984f2550ca7f3615b5458eaa98fefeb2dd98c9901d118c71da52453fd'); fs.writeFileSync(attachmentPath, encodePng({ width: 8, height: 8, rgba }));
  const added = f.library.addUserReference({ filePath: attachmentPath, title: '附件图测试' }); assert.equal(added.ok, true); assert.equal(path.extname(attachmentPath), ''); assert.equal(added.reference.storedFile, 'original.png'); assert.equal(added.reference.hidden, true); assert.deepEqual(f.library.getReferenceImage(added.reference.id).bytes, fs.readFileSync(attachmentPath));
  const archived = f.library.maybeArchiveAcceptedWork(f.state); assert.equal(archived.ok, true); const id = archived.workId;
  f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '只借布局。' } } });
  assert.equal(f.library.findReferences({ query: '布局', purpose: ['layout'] }).total, 1);
  f.library.setReferenceFeedback(id, { verdict: 'not_helpful', reason: 'personalPreference' });
  assert.equal(f.library.findReferences({ query: '布局', purpose: ['layout'] }).total, 0, 'global negative pauses aspect-only local view');
  assert.equal(f.library.findReferences({ query: '', purpose: ['layout'], pinnedIds: [id] }).total, 1, 'explicit current-task pin remains higher priority');
  f.library.setReferenceFeedback(id, { verdict: 'clear' });
  assert.equal(f.library.findReferences({ query: '布局', purpose: ['layout'] }).total, 1, 'clearing negative restores local view');
});

test('management is inaccessible while reference library is disabled, even if archived directories exist', (t) => {
  const f = fixture(t);
  const archived = f.library.maybeArchiveAcceptedWork(f.state);
  assert.equal(archived.ok, true);
  const id = archived.workId;
  const root = path.join(f.workspaceRoot, '.petitmaker-design', 'reference-library');
  f.store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  for (const action of [
    () => f.library.listReferences(),
    () => f.library.getReferenceImage(id),
    () => f.library.updateReference(id, { title: 'blocked' }),
    () => f.library.deleteReference(id, { confirmId: id }),
  ]) assert.throws(action, (e) => e.code === 'E_REFERENCE_DISABLED');
  assert.equal(fs.existsSync(path.join(root, 'works', id, 'manifest.json')), true, 'disabled calls leave files intact');
  f.store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  assert.equal(f.library.listReferences().total, 1);
});

test('reference profile blocks spatial misuse of illustration/screenshot, yet general lookup carries boundary and explicit user approval still works',t=>{const f=fixture(t);const a=f.library.addUserReference({filePath:f.conceptPath,title:'蓝发角色插画参考'});assert.equal(a.reference.referenceProfile.spatialTransfer,'unknown');const id=a.reference.id;const r=f.library.setReferenceProfile(id,{domain:'illustration',view:'non-spatial',confidence:'high',evidence:['角色与对话气泡'],source:'model-vision'});assert.equal(r.referenceProfile.spatialTransfer,'visual-only');assert.equal(r.referenceProfile.source,'model-vision');assert.equal(r.referenceProfile.userOverride,false);f.library.setReferenceApproval(id,{mode:'overall'});assert.equal(f.library.findReferences({query:'',purpose:['layout']}).total,0);assert.equal(f.library.findReferences({query:'',purpose:['furnitureDensity']}).total,0);assert.equal(f.library.findReferences({query:'',purpose:['palette']}).total,1);const general=f.library.findReferences({query:''});assert.equal(general.total,1);assert.equal(general.items[0].referenceProfile.usageBoundary.includes('仅视觉'),true);f.library.setReferenceProfile(id,{domain:'game-screenshot',confidence:'medium',source:'user-override'});assert.equal(f.library.findReferences({query:'',purpose:['layout']}).total,0,'perspective screenshot is inspiration not precise layout');assert.equal(f.library.findReferences({query:'',purpose:['materials']}).total,1);assert.equal(f.library.listReferences().items.find(x=>x.id===id).referenceProfile.userOverride,true);const s=f.library.listStarterReferences();assert.equal(s.items.every(x=>x.referenceProfile.spatialTransfer==='direct-game-blueprint'),true);});

test('custom aspect definitions are user-confirmed per asset, label persisted, retrieval works only for requested custom purpose',t=>{const f=fixture(t);const a=f.library.addUserReference({filePath:f.conceptPath,title:'角色插画配色参考'});const id=a.reference.id;f.library.setReferenceProfile(id,{domain:'illustration',confidence:'high'});const saved=f.library.setReferenceApproval(id,{mode:'aspectOnly',aspects:{palette:{approval:'positive',statement:'喜欢蓝紫与青色对比。'},motifRhythm:{approval:'positive',label:'装饰母题节奏',definition:'从参考中借用重复元素、节奏与排列密度，不复制具体角色。',statement:'喜欢气泡圆点的重复节奏。'},furnitureDensity:{approval:'negative',statement:'不与插画空间比较。'}}});assert.equal(saved.approvals.mode,'aspectOnly');assert.equal(saved.approvals.aspects.motifRhythm.label,'装饰母题节奏');const hit=f.library.findReferences({query:'',purpose:['motifRhythm']});assert.equal(hit.total,1);assert.equal(hit.items[0].referenceProfile.spatialTransfer,'visual-only');assert.equal(hit.items[0].purposeUse[0].allowed,true);assert.equal(hit.items[0].purposeUse[0].basis,'user-approved-aspect');assert.equal(hit.items[0].referenceCard.includes('装饰母题节奏'),true); const reg=f.library.listAspectDefinitions();assert.equal(reg.length,1);assert.equal(reg[0].id,'motifRhythm');assert.equal(reg[0].origin,'user-confirmed');assert.deepEqual(reg[0].appliesTo,['visual-only']);assert.equal(reg[0].definition.includes('重复元素'),true);assert.equal(f.library.findReferences({query:'',purpose:['layout']}).total,0);assert.equal(f.library.findReferences({query:'',purpose:['unknownBuiltinNope']}).total,0);assert.throws(()=>f.library.setReferenceApproval(id,{mode:'aspectOnly',aspects:{anotherCustom:{approval:'positive',statement:'无名称'}}}),/requires a short label/);});

test('completion queue offers one unreviewed asset, records skip, respects reviewed exclusion and never changes approvals',t=>{const f=fixture(t);const a=f.library.addUserReference({filePath:f.conceptPath,title:'已评价调色板'});f.library.setReferenceProfile(a.reference.id,{domain:'illustration',confidence:'high'});f.library.setReferenceApproval(a.reference.id,{mode:'aspectOnly',aspects:{palette:{approval:'positive',statement:'喜欢蓝紫与青色。'}}});const p2=path.join(f.root,'second-unreviewed.png');fs.writeFileSync(p2,Buffer.from('different unreviewed fixture bytes'));const b=f.library.addUserReference({filePath:p2,title:'待补完素材'});const got=f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']});assert.equal(got.ok,true);assert.equal(got.item.id,b.reference.id);assert.equal(got.item.status,'unreviewed');assert.equal(got.item.hidden,true);assert.deepEqual(got.item.suggestedAspects,[]);assert.equal(fs.existsSync(got.item.imageFile),true);assert.equal(f.library.findReferences({query:''}).items.some(x=>x.id===b.reference.id),false,'review offer does not restore visibility of offered unreviewed asset');const spec=f.library.nextReferenceCompletion({id:a.reference.id});assert.equal(spec.item.status,'reviewed');assert.equal(spec.item.existingAspects[0].statement,'喜欢蓝紫与青色。');const skipped=f.library.nextReferenceCompletion({action:'skip',id:b.reference.id});assert.equal(skipped.skipped,true);assert.equal(f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']}).exhausted,true);assert.equal(f.library.nextReferenceCompletion({mode:'random',kinds:['user-references'],includeSkipped:true}).item.id,b.reference.id);assert.equal(f.library.listReferences().items.find(x=>x.id===b.reference.id).hidden,true);});

test('completion random no longer repeats a sole offered unreviewed asset; explicit id/includeSkipped remain deliberate revisit paths (L-005)',t=>{
  const f=fixture(t);const p=path.join(f.root,'l005-only.png');fs.writeFileSync(p,Buffer.from('L005 sole unreviewed bytes'));const id=f.library.addUserReference({filePath:p,title:'L005 单独待补完'}).reference.id;
  const first=f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']});assert.equal(first.item.id,id);
  const second=f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']});assert.equal(second.ok,true);assert.equal(second.exhausted,true);assert.equal(second.item,null);assert.equal(second.reason,'only_offered_candidate');assert.match(second.note,/不会自动重复推荐/);
  const explicit=f.library.nextReferenceCompletion({mode:'specified',id,kinds:['user-references']});assert.equal(explicit.item.id,id);assert.equal(explicit.mode,'specified');
  assert.equal(f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']}).reason,'only_offered_candidate');
  assert.equal(f.library.nextReferenceCompletion({mode:'random',kinds:['user-references'],includeSkipped:true}).item.id,id,'explicit includeSkipped deliberately reopens');
});

test('completion random rotates least-offered assets and breaks equal-count ties away from the immediately previous offer',t=>{
  const f=fixture(t);const mk=(n)=>{const p=path.join(f.root,'l005-rotate-'+n+'.png');fs.writeFileSync(p,Buffer.from('L005 rotation fixture '+n));return f.library.addUserReference({filePath:p,title:'L005 轮换 '+n}).reference.id;};const a=mk('a'),b=mk('b');
  const first=f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']});const second=f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']});assert.notEqual(second.item.id,first.item.id);assert.deepEqual([first.item.id,second.item.id].sort(),[a,b].sort());
  const third=f.library.nextReferenceCompletion({mode:'random',kinds:['user-references']});assert.equal(third.item.id,first.item.id,'with both offered once, tie-break must avoid immediately repeating second');assert.notEqual(third.item.id,second.item.id);
});

test('model observation is only a source-labelled draft: does not unhide, approve, rank or appear in retrieval cards',t=>{const f=fixture(t);const a=f.library.addUserReference({filePath:f.conceptPath,title:'观察草稿测试'});const id=a.reference.id;const d=f.library.setReferenceObservation(id,{claims:['画面以暖白色与绿色为主。','没有可辨认的地图结构。'],confidence:'medium',model:'test-vision'});assert.equal(d.ok,true);assert.equal(d.modelObservation.status,'modelObservationDraft');assert.equal(d.modelObservation.claims.length,2);const item=f.library.listReferences().items.find(x=>x.id===id);assert.equal(item.hidden,true);assert.equal(item.approvals,null);assert.equal(item.modelObservation.confidence,'medium');assert.equal(f.library.findReferences({query:''}).total,0);assert.throws(()=>f.library.setReferenceObservation(id,{claims:['a\nb']}),/single-line/);assert.throws(()=>f.library.setReferenceObservation(id,{claims:['x'],confidence:'certain'}),/confidence/);f.library.setReferenceApproval(id,{mode:'overall'});const visible=f.library.findReferences({query:''});assert.equal(visible.total,1);assert.equal(JSON.stringify(visible).includes('modelObservationDraft'),false,'draft is not auto-injected into retrieval');assert.equal(JSON.stringify(visible).includes('没有可辨认的地图结构'),false);});

test('brief candidate review returns at most three local relevant stored candidates with images but never approves or unhides them',t=>{const f=fixture(t);let mkN=0;const mk=(title,note)=>{const fp=path.join(f.root,`candidate-${++mkN}.png`);fs.writeFileSync(fp,Buffer.concat([f.conceptBytes,Buffer.from(`${title}-${mkN}`)]));return f.library.addUserReference({filePath:fp,title,note}).reference.id;};const a=mk('暖色迎宾入口一','暖砂色低维护迎宾花境，入口疏朗，少用零碎植物');const b=mk('暖色迎宾入口二','暖色迎宾花门与蜜金长椅，入口简洁，低维护');const c=mk('冷色亲水庭','清冷蓝色水景与池塘桥');const d=mk('暖色树下座位','暖棕安静休憩角，暖色花境与长椅');const before=JSON.stringify(f.library.listReferences());const r=f.library.reviewReferenceCandidates({brief:'想要暖色的迎宾入口，低维护，疏朗一些',limit:3});assert.equal(r.ok,true);assert.equal(r.mode,'candidate-review');assert.equal(r.returned,r.items.length);assert.equal(r.returned<=3,true);assert.equal(r.returned>=1,true);assert.equal(r.noWrites,true);for(const it of r.items){assert.equal(it.candidateStatus,'candidate-review');assert.equal(it.notUserApproved,true);assert.equal(it.hidden,true);assert.equal(it.approvals,null);assert.equal(it.imageExists,true);assert.equal(it.imageAttached,undefined);}assert.equal(r.items.some(x=>x.id===a||x.id===b||x.id===d),true);assert.equal(JSON.stringify(f.library.listReferences()),before,'review must not write hidden/approvals/feedback/skip state');assert.equal(f.library.findReferences({query:''}).total,0,'candidates remain hidden for ordinary retrieval');assert.equal(f.library.reviewReferenceCandidates({brief:'完全没有任何相关的词语xyzzy'}).returned,0);{const capped=f.library.reviewReferenceCandidates({brief:'暖色入口',limit:99});assert.equal(capped.returned<=3&&capped.returned>=1,true);}assert.throws(()=>f.library.reviewReferenceCandidates({brief:''}),/1–500/);});

test('candidate review does not reward negated properties or rank cold/high-maintenance conflicts as strong matches',t=>{const f=fixture(t);let mkN=0;const mk=(title,note)=>{const fp=path.join(f.root,`candidate-${++mkN}.png`);fs.writeFileSync(fp,Buffer.concat([f.conceptBytes,Buffer.from(`${title}-${mkN}`)]));return f.library.addUserReference({filePath:fp,title,note}).reference.id;};const warm=mk('暖色休憩角','蜜金暖色长椅与低维护花境，入口疏朗留白');const neg=mk('冷色几何庭','冷色几何花园不主打暖色或自然疏朗，布局满铺');const high=mk('暖色繁花境','暖色迎宾花境但需要更多维护，种植较密集');const r=f.library.reviewReferenceCandidates({brief:'暖色、低维护、入口疏朗的小花园',limit:3});assert.equal(r.items[0].id,warm);assert.equal(r.items.some(x=>x.id===neg),false,'negated warm/sparse and cold conflict must not surface');if(r.items.some(x=>x.id===high)){assert.equal(r.items.find(x=>x.id===high).candidateReview.rank>1,true);assert.equal(r.items.find(x=>x.id===high).candidateReview.relevanceScore<r.items[0].candidateReview.relevanceScore,true);}assert.equal(r.items.every(x=>x.candidateReview.limitations.some(l=>l.includes('否定'))),true);});

test('candidate review regression set: warm/sparse, cool-water and quiet-seat needs retrieve expected families without cross-family domination',t=>{const f=fixture(t);let n=0;const add=(title,note,tags)=>{const fp=path.join(f.root,`eval-ref-${++n}.png`);fs.writeFileSync(fp,Buffer.concat([f.conceptBytes,Buffer.from(`${title}-${n}`)]));const id=f.library.addUserReference({filePath:fp,title,note}).reference.id;if(tags)f.library.updateReference(id,{tags});return id;};const bench=add('暖色长椅休憩角','蜜金暖色长椅与低维护花境，入口疏朗留白',['暖色','低维护']);const cafe=add('暖砂咖啡露台','暖木色桌椅的规整露台，低维护但较密集，入口轴线清晰',['暖色','入口']);const bee=add('暖色迎宾蜂蝶花境','暖色迎宾花境但需要更多维护，花甸密集',['暖色','迎宾']);const cold=add('冷色几何庭','冷色几何花园，不主打暖色或自然疏朗，满铺',['冷色']);const waterfall=add('清泉叠水庭','蓝白色叠水瀑布与水景池塘',['水景']);const bridge=add('木桥跨溪','水景溪流与木桥，桥面通行',['水景','木桥']);const quiet=add('宁静树下长椅','安静休憩角，树下长椅适合停留',['安静','长椅']);const lantern=add('暖光夜庭','夜间灯笼与暖光夜色步道',['夜间','灯笼']);const a=f.library.reviewReferenceCandidates({brief:'暖色、低维护、入口疏朗',limit:3});assert.equal(a.items[0].id,bench);assert.equal(a.items.some(x=>x.id===cold),false);assert.equal(a.items.some(x=>x.id===waterfall||x.id===bridge),false);const b=f.library.reviewReferenceCandidates({brief:'水景、池塘、木桥',limit:3});assert.equal(b.items.some(x=>x.id===waterfall||x.id===bridge),true);assert.equal(b.items.some(x=>x.id===bench||x.id===cafe||x.id===bee),false);const c=f.library.reviewReferenceCandidates({brief:'安静、休憩、树下座位',limit:3});assert.equal(c.items.some(x=>x.id===quiet),true);assert.equal(c.items[0].id,quiet);assert.equal(f.library.reviewReferenceCandidates({brief:'完全无关的量子火箭xyzzy',limit:3}).returned,0);const d=f.library.reviewReferenceCandidates({brief:'夜间灯笼暖光',limit:3});assert.equal(d.items.some(x=>x.id===lantern),true);assert.equal(JSON.stringify(f.library.listReferences()).includes('candidateReview'),false,'review output must not persist into library');});

test('user-managed global aspect vocabulary keeps canonical id on rename, forwards future aliases, preserves old evidence and blocks disabled for new approvals',t=>{const f=fixture(t);const id=f.library.addUserReference({filePath:f.conceptPath,title:'词表管理测试',note:'测试'});const refId=id.reference.id;const first=f.library.setReferenceApproval(refId,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',statement:'重复的圆点形成轻快节奏',label:'图案节奏',definition:'铺装/花带中重复母题的节律'}}});assert.ok(first.approvals.aspects.motifRhythm);let defs=f.library.listAspectDefinitions();assert.equal(defs.length,1);assert.deepEqual(defs[0].aliases,[]);assert.equal(defs[0].status,'active');f.library.manageAspectDefinition({id:'motifRhythm',action:'rename',label:'纹样节律',definition:'铺装/花带中重复母题的节奏感'});assert.deepEqual(f.library.manageAspectDefinition({id:'motifRhythm',action:'addAlias',alias:'flowerPattern'}).definition.aliases,['flowerPattern']);assert.throws(()=>f.library.manageAspectDefinition({id:'motifRhythm',action:'addAlias',alias:'palette'}),/custom aspect|built-in/);assert.throws(()=>f.library.setReferenceApproval(refId,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',statement:'规范键',label:'纹样节律'},flowerPattern:{approval:'negative',statement:'同义冲突',label:'别名'}}}),e=>e.code==='E_ASPECT_ALIAS_COLLISION');const second=f.library.setReferenceApproval(refId,{mode:'aspectOnly',aspects:{flowerPattern:{approval:'positive',statement:'通过别名提交的新陈述',label:'旧标签'}}});assert.equal(second.ok,true);assert.ok(second.approvals.aspects.motifRhythm);assert.equal(second.approvals.aspects.flowerPattern,undefined);assert.equal(second.approvals.aspects.motifRhythm.label,'纹样节律','alias should forward to canonical id and prefer current global label');f.library.manageAspectDefinition({id:'motifRhythm',action:'removeAlias',alias:'flowerPattern'});const third=f.library.setReferenceApproval(refId,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',statement:'重命名后旧ID仍可更新',label:'旧标签'}}});assert.ok(third.approvals.aspects.motifRhythm);assert.equal(third.approvals.aspects.motifRhythm.label,'纹样节律','canonical missing label fills current global preferred label');f.library.manageAspectDefinition({id:'motifRhythm',action:'disable'});assert.equal(f.library.listAspectDefinitions()[0].status,'disabled');assert.throws(()=>f.library.setReferenceApproval(refId,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',statement:'停用后禁止新写入',label:'纹样节律'}}}),e=>e.code==='E_ASPECT_DISABLED');const listed=f.library.listReferences().items.find(x=>x.id===refId);assert.equal(listed.approvals.aspects.motifRhythm.statement,'重命名后旧ID仍可更新','old approval stays readable while disabled');f.library.manageAspectDefinition({id:'motifRhythm',action:'enable'});const fourth=f.library.setReferenceApproval(refId,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',statement:'重新启用后可明确使用',label:'纹样节律'}}});assert.equal(fourth.ok,true);const log=f.library.listAspectDefinitions()[0].changeLog;assert.deepEqual(log.map(x=>x.action),['rename','addAlias','removeAlias','disable','enable']);assert.equal(log.every(x=>x.actor==='user-confirmed'),true);});

test('observation draft cache uses image bytes model and prompt version, reuses without write and regenerates only when inputs change',t=>{const f=fixture(t);const id=f.library.addUserReference({filePath:f.conceptPath,title:'观察缓存测试'}).reference.id;const base={claims:['暖色与绿色为主'],confidence:'medium',model:'vision-a'};const a=f.library.setReferenceObservation(id,base);assert.equal(a.cache.hit,false);assert.equal(a.cache.promptVersion,'obs-v1');assert.equal(a.modelObservation.imageSha256,a.cache.imageSha256);f.setNow(new Date(Date.now()+3600000));const b=f.library.setReferenceObservation(id,{...base,claims:['不应改写已有草稿']});assert.equal(b.cache.hit,true);assert.equal(b.cache.key,a.cache.key);assert.equal(b.modelObservation.createdAt,a.modelObservation.createdAt);assert.deepEqual(b.modelObservation.claims,['暖色与绿色为主']);const c=f.library.setReferenceObservation(id,{...base,model:'vision-b'});assert.equal(c.cache.hit,false);assert.notEqual(c.cache.key,a.cache.key);const d=f.library.setReferenceObservation(id,{...base,promptVersion:'obs-v2'});assert.equal(d.cache.hit,false);assert.equal(d.modelObservation.promptVersion,'obs-v2');const e=f.library.setReferenceObservation(id,{...base,regenerate:true});assert.equal(e.cache.hit,false);assert.equal(e.modelObservation.promptVersion,'obs-v1');const listed=f.library.listReferences().items.find(x=>x.id===id);assert.equal(listed.hidden,true);assert.equal(listed.approvals,null);assert.equal(listed.modelObservation.status,'modelObservationDraft');});

test('natural-language alternate aspect names require confirmed maintenance, forward exact wording to canonical id but never auto-merge a different near label',t=>{const f=fixture(t);const id=f.library.addUserReference({filePath:f.conceptPath,title:'自然别称测试'}).reference.id;f.library.setReferenceApproval(id,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',label:'纹样节律',definition:'重复节奏',statement:'喜欢纹样节律'}}});const d=f.library.manageAspectDefinition({id:'motifRhythm',action:'addAlternate',alias:'图案节奏'});assert.deepEqual(d.definition.alternateNames,['图案节奏']);assert.throws(()=>f.library.manageAspectDefinition({id:'motifRhythm',action:'addAlternate',alias:'图案节奏'}),/already exists/);const viaNatural=f.library.setReferenceApproval(id,{mode:'aspectOnly',aspects:{patternCadence:{approval:'positive',label:'图案节奏',statement:'用自然叫法确认的新陈述'}}});assert.equal(viaNatural.approvals.aspects.motifRhythm.statement,'用自然叫法确认的新陈述');assert.equal(viaNatural.approvals.aspects.patternCadence,undefined,'exact confirmed alternate wording forwards to canonical');const near=f.library.setReferenceApproval(id,{mode:'aspectOnly',aspects:{plantLayers:{approval:'positive',label:'植物层次',definition:'高低错落',statement:'喜欢植物层次'}}});assert.ok(near.approvals.aspects.plantLayers,'non-identical near label stays separate until user confirms merge');const removed=f.library.manageAspectDefinition({id:'motifRhythm',action:'removeAlternate',alias:'图案节奏'});assert.deepEqual(removed.definition.alternateNames,[]);assert.equal(removed.definition.changeLog.at(-1).action,'removeAlternate');});

test('aspect duplicate suggestions are read-only human-confirmation candidates and never auto-merge',t=>{const f=fixture(t);const id=f.library.addUserReference({filePath:f.conceptPath,title:'重复候选测试'}).reference.id;f.library.setReferenceApproval(id,{mode:'aspectOnly',aspects:{motifRhythm:{approval:'positive',label:'纹样节律',definition:'铺装或花带中重复图案形成的节奏感',statement:'喜欢'}}});const before=JSON.stringify(f.library.listAspectDefinitions());const exact=f.library.suggestAspectMatches({label:'纹样节律'});assert.equal(exact.suggestions[0].id,'motifRhythm');assert.equal(exact.suggestions[0].score>=0.7,true);assert.equal(exact.suggestions[0].reasons.includes('与已有显示名称完全相同'),true);assert.equal(exact.suggestions[0].requiresUserConfirmation,true);assert.equal(exact.suggestions[0].autoMerge,false);const diff=f.library.suggestAspectMatches({label:'家具承重能力',definition:'家具能否支撑相邻物品'});assert.equal(diff.suggestions.some(x=>x.id==='motifRhythm'),false);assert.equal(JSON.stringify(f.library.listAspectDefinitions()),before,'suggestions must not write definitions');assert.equal(f.library.listAspectDefinitions().length,1);});
