import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReferenceSettingsStore } from '../lib/reference-settings.mjs';
import { ReferenceLibrary } from '../lib/reference-library.mjs';
import { CapabilitySettingsStore } from '../lib/capability-settings.mjs';
import { encodePng } from '../lib/local-vision.mjs';

function snapshot(dir) {
  const out = {};
  const walk = (d, rel = '') => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; const p = path.join(d, e.name); if (e.isDirectory()) walk(p, r); else if (e.isFile()) out[r] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } };
  walk(dir); return out;
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-ref-cap-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, 'workspace'); fs.mkdirSync(workspaceRoot);
  const settingsDir = path.join(root, 'home', 'petitmaker-design');
  const store = new ReferenceSettingsStore({ settingsDir, workspaceRoot });
  store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  const capabilityStore = new CapabilitySettingsStore({ settingsDir });
  const library = new ReferenceLibrary({ store, capabilityStore, clock: () => new Date('2026-12-21T02:00:00.000Z') });
  const image = path.join(root, 'fixture.png'); fs.writeFileSync(image, encodePng({ width: 2, height: 2, rgba: Buffer.alloc(16, 160) }));
  const libraryRoot = store.resolve(store.read()).path;
  return { root, settingsDir, store, capabilityStore, library, image, libraryRoot };
}

test('profile/aspect/completion capability defaults off; derived writes and completion refuse, built-in reference approval still works', (t) => {
  const f = fixture(t);
  assert.equal(f.capabilityStore.read().profileAspectCompletion, 'off');
  const added = f.library.addUserReference({ filePath: f.image, title: '默认关闭测试参考' });
  assert.equal(added.ok, true); assert.equal(added.reference.referenceProfile.domain, 'unknown', 'adding a base reference without a profile still works while derived capability is off');
  const id = added.reference.id;
  const metaFile = path.join(f.libraryRoot, 'user-references', id, 'metadata.json');
  const before = fs.readFileSync(metaFile);
  for (const call of [
    () => f.library.setReferenceProfile(id, { domain: 'illustration', view: 'non-spatial', confidence: 'high', evidence: ['角色立绘，非地图'] }),
    () => f.library.setReferenceObservation(id, { claims: ['画面以蓝白配色为主'], confidence: 'medium', model: 'fixture', promptVersion: 'obs-v1' }),
    () => f.library.manageAspectDefinition({ id: 'plantLayering', action: 'rename', label: '新名字' }),
    () => f.library.suggestAspectMatches({ label: '植物层次' }),
    () => f.library.nextReferenceCompletion({ action: 'next', mode: 'specified', id }),
    () => f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '布局可参考' }, plantLayering: { approval: 'positive', statement: '植物层次很好', label: '植物层次', definition: '高低与花期形成的层次' } } }),
  ]) assert.throws(call, (error) => error.code === 'E_CAPABILITY_DISABLED');
  assert.deepEqual(fs.readFileSync(metaFile), before, 'blocked calls must not partially change metadata');
  assert.equal(fs.existsSync(path.join(f.libraryRoot, 'indexes', 'completion-state.json')), false, 'blocked completion must not create queue state');
  const builtin = f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '布局可参考' } } });
  assert.equal(builtin.ok, true, 'basic built-in aspect approval remains part of the reference-storage core'); assert.equal(builtin.reference.hidden, false);
});

test('adding with a profile is rejected before archive when off; manual enables profile/draft/custom aspect/completion, then off stops writes without deleting data', (t) => {
  const f = fixture(t);
  assert.throws(() => f.library.addUserReference({ filePath: f.image, title: '未授权画像', profile: { domain: 'illustration', view: 'non-spatial', confidence: 'high', evidence: ['插画'] } }), (error) => error.code === 'E_CAPABILITY_DISABLED');
  assert.equal(fs.existsSync(path.join(f.libraryRoot, 'user-references')) && fs.readdirSync(path.join(f.libraryRoot, 'user-references')).some((name) => name.startsWith('ur-')), false, 'rejected profile add must not archive a partial reference');
  f.capabilityStore.write({ profileAspectCompletion: 'manual' });
  const added = f.library.addUserReference({ filePath: f.image, title: '人工开启后的参考', profile: { domain: 'illustration', view: 'non-spatial', confidence: 'high', evidence: ['角色插画'] } }); const id = added.reference.id;
  assert.equal(added.reference.referenceProfile.domain, 'illustration'); assert.equal(added.reference.referenceProfile.spatialTransfer, 'visual-only');
  assert.equal(f.library.setReferenceObservation(id, { claims: ['以大色块为主'], confidence: 'medium', model: 'fixture', promptVersion: 'obs-v1' }).ok, true);
  const custom = f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { palette: { approval: 'positive', statement: '配色清亮' }, plantLayering: { approval: 'positive', statement: '植物高低错落', label: '植物层次', definition: '植物高低与花期形成的层次' } } });
  assert.equal(custom.ok, true); const offered = f.library.nextReferenceCompletion({ action: 'next', mode: 'specified', id }); assert.equal(offered.ok, true); assert.equal(offered.item.id, id);
  const refRoot = f.libraryRoot; const metaFile = path.join(refRoot, 'user-references', id, 'metadata.json'); const defsFile = path.join(refRoot, 'indexes', 'aspect-definitions.json'); const completionFile = path.join(refRoot, 'indexes', 'completion-state.json');
  const beforeMeta = fs.readFileSync(metaFile), beforeDefs = fs.readFileSync(defsFile), beforeCompletion = fs.readFileSync(completionFile);
  f.capabilityStore.write({ profileAspectCompletion: 'off' });
  for (const call of [
    () => f.library.setReferenceProfile(id, { domain: 'graphic-design', view: 'non-spatial', confidence: 'high', evidence: ['海报'] }),
    () => f.library.setReferenceObservation(id, { claims: ['新观察'], confidence: 'low', model: 'fixture', promptVersion: 'obs-v2', regenerate: true }),
    () => f.library.manageAspectDefinition({ id: 'plantLayering', action: 'rename', label: '不应写入' }),
    () => f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { plantLayering: { approval: 'positive', statement: '不应写入', label: '植物层次' } } }),
    () => f.library.nextReferenceCompletion({ action: 'skip', id }),
  ]) assert.throws(call, (error) => error.code === 'E_CAPABILITY_DISABLED');
  assert.deepEqual(fs.readFileSync(metaFile), beforeMeta); assert.deepEqual(fs.readFileSync(defsFile), beforeDefs); assert.deepEqual(fs.readFileSync(completionFile), beforeCompletion);
  const retained = f.library.listReferences().items.find((item) => item.id === id); assert.equal(retained.referenceProfile.domain, 'illustration'); assert.equal(retained.approvals.mode, 'aspectOnly'); assert.ok(retained.approvals.aspects.plantLayering);
  f.capabilityStore.write({ profileAspectCompletion: 'assisted' }); assert.equal(f.capabilityStore.profileAspectAccess().level, 'assisted');
});

test('corrupt profile/aspect capability settings fail closed and leave existing approved metadata untouched', (t) => {
  const f = fixture(t); f.capabilityStore.write({ profileAspectCompletion: 'manual' });
  const added = f.library.addUserReference({ filePath: f.image, title: '损坏设置测试', profile: { domain: 'illustration', view: 'non-spatial', confidence: 'high', evidence: ['插画'] } }); const id = added.reference.id;
  assert.equal(f.library.setReferenceApproval(id, { mode: 'aspectOnly', aspects: { layout: { approval: 'positive', statement: '布局可参考' } } }).ok, true);
  const refRoot = f.libraryRoot; const snapshotBefore = snapshot(refRoot);
  fs.writeFileSync(f.capabilityStore.file, '{broken json');
  for (const call of [
    () => f.library.setReferenceProfile(id, { domain: 'graphic-design', confidence: 'high', evidence: ['海报'] }),
    () => f.library.setReferenceObservation(id, { claims: ['观察'], confidence: 'low', model: 'fixture' }),
    () => f.library.manageAspectDefinition({ id: 'plantLayering', action: 'rename', label: '新名字' }),
    () => f.library.nextReferenceCompletion({ action: 'specified', id }),
  ]) assert.throws(call, (error) => error.code === 'E_CAPABILITY_CORRUPT');
  assert.deepEqual(snapshot(refRoot), snapshotBefore, 'corrupt capability setting must not alter derived or approved reference data');
  const retained = f.library.listReferences().items.find((item) => item.id === id); assert.equal(retained.hidden, false); assert.equal(retained.approvals.mode, 'aspectOnly');
});

test('profile update and observation draft write only derived metadata and never grant approvals or visibility by themselves', (t) => {
  const f = fixture(t); f.capabilityStore.write({ profileAspectCompletion: 'assisted' });
  const added = f.library.addUserReference({ filePath: f.image, title: '仅草稿测试' }); const id = added.reference.id; const metaFile = path.join(f.libraryRoot, 'user-references', id, 'metadata.json');
  const profile = f.library.setReferenceProfile(id, { domain: 'real-landscape', confidence: 'medium', evidence: ['真实庭园照片'] }); assert.equal(profile.ok, true);
  const draft = f.library.setReferenceObservation(id, { claims: ['有石径与高低花境'], confidence: 'medium', model: 'fixture', promptVersion: 'obs-v1' }); assert.equal(draft.ok, true); assert.equal(draft.modelObservation.status, 'modelObservationDraft');
  const m = JSON.parse(fs.readFileSync(metaFile, 'utf8')); assert.equal(m.referenceProfile.domain, 'real-landscape'); assert.equal(m.hidden, true); assert.equal(m.approvals, undefined); assert.equal(m.modelObservation.status, 'modelObservationDraft');
});

test('candidateReview is a separate manual-only disclosure gate: profile manual does not enable it; candidates stay unapproved/read-only and corrupt fails closed', (t) => {
  const f = fixture(t);
  const added = f.library.addUserReference({ filePath: f.image, title: '暖木花园休憩参考', note: '暖色木平台与疏朗植物搭配的休憩花园' }); const id = added.reference.id;
  const metaFile = path.join(f.libraryRoot, 'user-references', id, 'metadata.json'); const beforeMeta = fs.readFileSync(metaFile);
  f.capabilityStore.write({ ...f.capabilityStore.read(), profileAspectCompletion: 'manual' });
  assert.equal(f.capabilityStore.profileAspectAccess().ok, true); assert.equal(f.capabilityStore.candidateReviewAccess().ok, false, 'profile/dynamic capability must not enable candidate review');
  assert.throws(() => f.library.reviewReferenceCandidates({ brief: '暖木花园休憩参考，暖色木平台疏朗' }), (error) => error.code === 'E_CAPABILITY_DISABLED');
  assert.deepEqual(fs.readFileSync(metaFile), beforeMeta);
  f.capabilityStore.write({ ...f.capabilityStore.read(), candidateReview: 'manual' });
  assert.equal(f.capabilityStore.read().profileAspectCompletion, 'manual', 'enabling candidateReview must preserve other capability levels');
  const reviewed = f.library.reviewReferenceCandidates({ brief: '暖木花园休憩参考，暖色木平台疏朗' });
  assert.equal(reviewed.ok, true); assert.equal(reviewed.mode, 'candidate-review'); assert.ok(reviewed.returned >= 1); const first = reviewed.items[0];
  assert.equal(first.candidateStatus, 'candidate-review'); assert.equal(first.notUserApproved, true); assert.equal(first.hidden, true); assert.equal(first.imageExists, true); assert.equal(reviewed.noWrites, true);
  assert.deepEqual(fs.readFileSync(metaFile), beforeMeta, 'candidate review must not change hidden/approval metadata');
  // Reverse independence: turning profile/dynamic metadata off must not disable a separately manual candidate review.
  f.capabilityStore.write({ ...f.capabilityStore.read(), profileAspectCompletion: 'off', candidateReview: 'manual' });
  assert.throws(() => f.library.setReferenceProfile(id, { domain: 'real-landscape', confidence: 'medium', evidence: ['庭园'] }), (error) => error.code === 'E_CAPABILITY_DISABLED');
  assert.equal(f.library.reviewReferenceCandidates({ brief: '暖木花园休憩参考，暖色木平台疏朗' }).ok, true, 'candidateReview stays usable when profile metadata capability is off');
  fs.writeFileSync(f.capabilityStore.file, '{broken json');
  assert.throws(() => f.library.reviewReferenceCandidates({ brief: '暖木花园休憩参考，暖色木平台疏朗' }), (error) => error.code === 'E_CAPABILITY_CORRUPT');
  assert.deepEqual(fs.readFileSync(metaFile), beforeMeta);
});
