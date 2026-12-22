import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReferenceSettingsStore, ReferenceSettingsError } from '../lib/reference-settings.mjs';
import { ReferenceLibrary, ReferenceLibraryError, STARTER_PACK_NOT_PROVISIONED } from '../lib/reference-library.mjs';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-reference-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, 'workspace');
  const settingsDir = path.join(root, 'home', 'petitmaker-design');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const store = new ReferenceSettingsStore({ settingsDir, workspaceRoot });
  const library = new ReferenceLibrary({ store });
  const defaultRoot = path.join(workspaceRoot, '.petitmaker-design', 'reference-library');
  return { root, workspaceRoot, settingsDir, store, library, defaultRoot };
}

test('reference settings default off, live under one shared dir, and never touch the library before an allowed tool call', (t) => {
  const { root, workspaceRoot, settingsDir, store, library, defaultRoot } = setup(t);
  assert.deepEqual(store.read(), { allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.equal(store.settingsFile, path.join(settingsDir, 'reference-settings.json'));
  const view = store.view();
  assert.equal(view.ok, true);
  assert.equal(view.settings.allowReferenceLibrary, false);
  assert.equal(view.effectivePath, defaultRoot);
  assert.equal(view.defaultPath, defaultRoot);
  assert.equal(view.isDefaultPath, true);
  assert.equal(view.insideWorkspace, true);

  const status = library.status();
  assert.equal(status.enabled, false);
  assert.equal(status.state, 'disabled');
  assert.equal(status.initialized, false);
  assert.equal(fs.existsSync(defaultRoot), false);
  assert.deepEqual(library.ensureOnToolCall(), { enabled: false, initialized: false });
  assert.equal(fs.existsSync(defaultRoot), false);
  assert.equal(fs.existsSync(path.join(root, 'home')), false);
});

test('settings validate types and path safety, persist atomically for both rows, and fail closed when corrupt', (t) => {
  const { root, workspaceRoot, settingsDir, store, defaultRoot } = setup(t);
  assert.throws(() => store.write({ allowReferenceLibrary: 'yes' }), (e) => e instanceof ReferenceSettingsError && e.code === 'E_SETTINGS_TYPE');
  assert.throws(() => store.write({ allowReferenceLibrary: true, mystery: true }), (e) => e.code === 'E_SETTINGS_FIELD');
  assert.throws(() => store.write({ allowReferenceLibrary: true, referenceLibraryPath: '..\\outside' }), (e) => e.code === 'E_SETTINGS_OUTSIDE');
  assert.throws(() => store.write({ allowReferenceLibrary: true, referenceLibraryPath: workspaceRoot }), (e) => e.code === 'E_SETTINGS_ROOT');
  assert.throws(() => store.write({ allowReferenceLibrary: true, referenceLibraryPath: path.parse(workspaceRoot).root }), (e) => e.code === 'E_SETTINGS_ROOT');
  const aFile = path.join(workspaceRoot, 'not-a-directory');
  fs.writeFileSync(aFile, 'x');
  assert.throws(() => store.write({ allowReferenceLibrary: true, referenceLibraryPath: aFile }), (e) => e.code === 'E_SETTINGS_NOT_DIRECTORY');
  assert.equal(store.read().allowReferenceLibrary, false, 'rejected writes do not change settings');

  const saved = store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: 'refs/library' });
  assert.deepEqual(saved, { allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: 'refs/library' });
  const secondRow = new ReferenceSettingsStore({ settingsDir, workspaceRoot });
  assert.deepEqual(secondRow.read(), saved, 'a second plugin row sees the same host-owned file');
  assert.equal(secondRow.resolve().path, path.join(workspaceRoot, 'refs', 'library'));
  assert.equal(secondRow.resolve().insideWorkspace, true);
  assert.equal(fs.existsSync(path.join(workspaceRoot, 'refs', 'library')), false, 'saving settings alone does not initialize the library');
  assert.deepEqual(fs.readdirSync(settingsDir), ['reference-settings.json'], 'atomic save leaves no temp file');

  const outside = path.join(root, 'outside-zone');
  assert.deepEqual(store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: outside }), { allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: outside });
  assert.equal(store.view().insideWorkspace, false);
  store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  assert.equal(store.read().autoUpdateReferenceLibrary, false, 'auto update is impossible without the master permission');

  fs.writeFileSync(store.settingsFile, '{ definitely not JSON');
  const broken = store.view();
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'E_SETTINGS_CORRUPT');
  assert.equal(broken.settings.allowReferenceLibrary, false);
  assert.equal(broken.settings.autoUpdateReferenceLibrary, false);
  assert.equal(broken.needsRepair, true);
  assert.equal(fs.existsSync(defaultRoot), false);
  // Saving a fresh valid form repairs it explicitly; mere reading never replaces it.
  store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.equal(store.view().ok, true);
});

test('next allowed tool call creates a versioned library with hidden authorized starter and repeats idempotently', (t) => {
  const { workspaceRoot, store, library, defaultRoot } = setup(t);
  store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true, referenceLibraryPath: '' });
  assert.equal(library.status().state, 'pending_initialization');
  assert.equal(fs.existsSync(defaultRoot), false);
  const first = library.ensureOnToolCall();
  assert.deepEqual(first, { enabled: true, initialized: true, created: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(defaultRoot, 'library.json'), 'utf8'));
  assert.equal(manifest.kind, 'petitmaker-design-reference-library');
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.starterPack.state, 'ready'); assert.equal(manifest.starterPack.records, 70); assert.equal(manifest.starterPack.previews, 70); assert.equal(manifest.starterPack.hiddenByDefault, true); assert.equal(manifest.starterPack.attribution, '内置蓝图与预览素材来自谷地工坊PetitMaker，版权归原作者所有');
  for (const name of ['blueprints', 'works', 'notes', 'user-references', 'indexes']) assert.equal(fs.statSync(path.join(defaultRoot, name)).isDirectory(), true);
  assert.deepEqual(fs.readdirSync(defaultRoot).sort(), ['blueprints', 'indexes', 'library.json', 'notes', 'user-references', 'works']);
  const ready = library.status();
  assert.equal(ready.initialized, true);
  assert.equal(ready.state, 'ready_with_starter_pack'); assert.equal(ready.starterPack.records, 70);
  assert.equal(ready.insideWorkspace, true);
  assert.equal(ready.autoUpdateRequested, true);
  assert.equal(ready.automaticWorkArchive.state, 'enabled_on_next_user_acceptance');
  assert.equal(ready.automaticWorkArchive.trigger, 'pm_record_user_review(accepted=true), after finalization and verified evidence');
  assert.deepEqual(ready.counts, { userReferences: 0, acceptedWorks: 0, notes: 0, blueprints: 70 });
  const originalText = fs.readFileSync(path.join(defaultRoot, 'library.json'), 'utf8');
  assert.deepEqual(library.ensureOnToolCall(), { enabled: true, initialized: true, created: false });
  assert.equal(fs.readFileSync(path.join(defaultRoot, 'library.json'), 'utf8'), originalText, 'repeat call does not rewrite manifest');

  const sentinel = path.join(defaultRoot, 'works', 'keep-me.txt');
  fs.writeFileSync(sentinel, 'existing user data');
  store.write({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  assert.equal(library.ensureOnToolCall().enabled, false);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'existing user data', 'disabling never deletes existing files');

  // A changed path gets its own initialization only after a later allowed call.
  store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: 'other/library' });
  assert.equal(fs.existsSync(path.join(workspaceRoot, 'other', 'library')), false);
  assert.equal(library.ensureOnToolCall().created, true);
  assert.equal(fs.existsSync(path.join(workspaceRoot, 'other', 'library', 'library.json')), true);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'existing user data', 'changing path leaves the old library untouched');
});

test('only an explicit user-request tool can archive a local image, with hash dedupe and no overwrite', (t) => {
  const { root, store, library, defaultRoot } = setup(t);
  const image = path.join(root, 'my-reference.png');
  const bytes = Buffer.from('not-a-real-png-but-this-unit-test-checks-file-archiving');
  fs.writeFileSync(image, bytes);
  assert.throws(() => library.addUserReference({ filePath: image }), (e) => e instanceof ReferenceLibraryError && e.code === 'E_REFERENCE_DISABLED');
  assert.equal(fs.existsSync(defaultRoot), false);
  store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  const added = library.addUserReference({ filePath: image, title: '我的植物墙参考', note: '用户明确要求加入' });
  assert.equal(added.ok, true);
  assert.equal(added.deduplicated, false);
  assert.equal(added.reference.kind, 'user-reference');
  assert.equal(added.reference.id, 'ur-' + crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16));
  assert.equal(added.reference.title, '我的植物墙参考');
  assert.equal(added.reference.originalFilename, 'my-reference.png');
  assert.equal(added.reference.localPath.workspaceRelative, null);
  assert.equal(added.reference.localPath.outsideWorkspace, true);
  assert.equal(added.reference.license.scope, 'local-reference-use-only');
  assert.equal(added.reference.license.redistribution, 'not-asserted');
  const refDir = path.join(defaultRoot, 'user-references', added.reference.id);
  assert.deepEqual(fs.readFileSync(path.join(refDir, 'original.png')), bytes);
  assert.equal(library.status().counts.userReferences, 1);

  const again = library.addUserReference({ filePath: image, title: '另一个标题应被去重忽略' });
  assert.equal(again.deduplicated, true);
  assert.equal(again.reference.title, '我的植物墙参考');
  assert.equal(library.status().counts.userReferences, 1);
  assert.equal(fs.readdirSync(path.join(defaultRoot, 'user-references')).some((name) => name.startsWith('.staging-')), false);

  const other = path.join(root, 'other-file.jpg');
  fs.writeFileSync(other, bytes);
  assert.equal(library.addUserReference({ filePath: other }).deduplicated, true, 'dedupe is by content hash, not filename');
  const txt = path.join(root, 'not-image.txt');
  fs.writeFileSync(txt, 'hello');
  assert.throws(() => library.addUserReference({ filePath: txt }), (e) => e.code === 'E_REFERENCE_TYPE');
  assert.throws(() => library.addUserReference({ filePath: 'relative.png' }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => library.addUserReference({ filePath: image, note: 'bad\ncontrol' }), (e) => e.code === 'E_REFERENCE_ARGUMENT');
  assert.throws(() => library.addUserReference({ filePath: path.join(root, 'missing.png') }), (e) => e.code === 'E_REFERENCE_SOURCE');
  assert.equal(fs.readFileSync(image).toString(), bytes.toString(), 'original supplied file is never changed');
});
