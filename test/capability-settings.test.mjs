import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { CapabilitySettingsStore, CREATION_AUTONOMY_LEVELS, EXPERIENCE_MEMORY_LEVELS, PROFILE_ASPECT_LEVELS, CANDIDATE_REVIEW_LEVELS, FILE_LIFECYCLE_LEVELS, validateCapabilitySettings } from '../lib/capability-settings.mjs';
import { CAPABILITY_MANIFEST, effectiveCapabilities } from '../lib/capability-registry.mjs';
function setup(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-capability-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return { dir, store: new CapabilitySettingsStore({ settingsDir: dir }) }; }

test('capability settings default derived/file-lifecycle capabilities off without creating files; explicit levels persist independently', (t) => {
  const { dir, store } = setup(t);
  assert.deepEqual(store.read(), { creationAutonomy: 'guided', experienceMemory: 'off', crossSessionTaskMemory: 'manual', profileAspectCompletion: 'off', candidateReview: 'off', fileLifecycle: 'off' });
  assert.deepEqual(CREATION_AUTONOMY_LEVELS, ['guided', 'assisted', 'delegated']);
  assert.throws(() => validateCapabilitySettings({ creationAutonomy: 'auto' }), (e) => e.code === 'E_CAPABILITY_SETTINGS');
  // Older persisted settings without creationAutonomy must read as conservative guided (not delegated/auto).
  fs.writeFileSync(store.file, JSON.stringify({ schemaVersion: 1, experienceMemory: 'off', crossSessionTaskMemory: 'manual', profileAspectCompletion: 'off', candidateReview: 'off', fileLifecycle: 'off' }));
  assert.equal(store.read().creationAutonomy, 'guided');
  fs.rmSync(store.file);
  for (const level of CREATION_AUTONOMY_LEVELS) { store.write({ ...store.read(), creationAutonomy: level }); assert.equal(store.read().creationAutonomy, level); assert.equal(store.read().experienceMemory, 'off', 'autonomy setting must not enable experience memory'); assert.equal(store.fileLifecycleAccess().ok, false, 'autonomy setting must not enable file lifecycle'); }
  fs.rmSync(store.file);
  assert.equal(store.crossSessionAccess().ok, true); assert.equal(store.profileAspectAccess().code, 'E_CAPABILITY_DISABLED'); assert.equal(store.candidateReviewAccess().code, 'E_CAPABILITY_DISABLED'); assert.equal(store.fileLifecycleAccess().code, 'E_FILE_LIFECYCLE_DISABLED'); assert.equal(fs.existsSync(store.file), false);
  assert.equal(store.experienceAccess().code, 'E_CAPABILITY_DISABLED');
  for (const level of EXPERIENCE_MEMORY_LEVELS.slice(1)) { store.write({ experienceMemory: level }); assert.equal(store.read().experienceMemory, level); assert.equal(store.experienceAccess().ok, true); assert.equal(store.profileAspectAccess().ok, false, 'experience write must not enable profile capability'); assert.equal(store.candidateReviewAccess().ok, false, 'experience write must not enable candidate review'); assert.equal(store.fileLifecycleAccess().ok, false, 'experience write must not enable file lifecycle'); }
  for (const level of PROFILE_ASPECT_LEVELS.slice(1)) { store.write({ profileAspectCompletion: level }); assert.equal(store.read().profileAspectCompletion, level); assert.equal(store.profileAspectAccess().ok, true); assert.equal(store.profileAspectAccess().level, level); assert.equal(store.candidateReviewAccess().ok, false, 'profile write must not enable candidate review'); assert.equal(store.fileLifecycleAccess().ok, false, 'profile write must not enable file lifecycle'); assert.equal(store.read().crossSessionTaskMemory, 'manual'); }
  for (const level of CANDIDATE_REVIEW_LEVELS.slice(1)) { store.write({ candidateReview: level }); assert.equal(store.read().candidateReview, level); assert.equal(store.candidateReviewAccess().ok, true); assert.equal(store.candidateReviewAccess().level, level); assert.equal(store.profileAspectAccess().ok, false, 'candidate review write must not enable profile capability'); assert.equal(store.fileLifecycleAccess().ok, false, 'candidate review write must not enable file lifecycle'); }
  for (const level of FILE_LIFECYCLE_LEVELS.slice(1)) { store.write({ fileLifecycle: level }); assert.equal(store.read().fileLifecycle, level); assert.equal(store.fileLifecycleAccess().ok, true); assert.equal(store.fileLifecycleAccess().level, level); assert.equal(store.profileAspectAccess().ok, false); assert.equal(store.candidateReviewAccess().ok, false); }
  assert.equal(fs.existsSync(path.join(dir, 'reference-settings.json')), false, 'capabilities do not create/read reference settings');
});

test('invalid/corrupt capability config fails closed and off never removes existing cards', (t) => {
  const { dir, store } = setup(t);
  assert.throws(() => validateCapabilitySettings({ experienceMemory: 'auto-confirm' }), /invalid experienceMemory/);
  assert.throws(() => validateCapabilitySettings({ profileAspectCompletion: 'automatic' }), /invalid profileAspectCompletion/);
  assert.throws(() => validateCapabilitySettings({ candidateReview: 'automatic' }), /invalid candidateReview/);
  assert.throws(() => validateCapabilitySettings({ fileLifecycle: 'automatic' }), /invalid fileLifecycle/);
  assert.throws(() => validateCapabilitySettings({ referenceLibrary: true }), /unknown capability/);
  const cards = path.join(dir, 'reference-experience.json'); fs.writeFileSync(cards, '{"schemaVersion":1,"cards":[{"id":"exp-keep"}]}'); const before = fs.readFileSync(cards);
  store.write({ experienceMemory: 'manual', profileAspectCompletion: 'assisted', candidateReview: 'manual', fileLifecycle: 'manual' }); assert.equal(store.profileAspectAccess().ok, true); assert.equal(store.candidateReviewAccess().ok, true); assert.equal(store.fileLifecycleAccess().ok, true);
  store.write({ experienceMemory: 'off', profileAspectCompletion: 'off', candidateReview: 'off', crossSessionTaskMemory: 'off', fileLifecycle: 'off' }); assert.equal(store.experienceAccess().ok, false); assert.equal(store.profileAspectAccess().ok, false); assert.equal(store.candidateReviewAccess().ok, false); assert.equal(store.fileLifecycleAccess().ok, false); assert.equal(store.crossSessionAccess().code, 'E_CAPABILITY_DISABLED');
  assert.throws(() => validateCapabilitySettings({ crossSessionTaskMemory: 'auto' }), /invalid crossSessionTaskMemory/); assert.deepEqual(fs.readFileSync(cards), before);
  fs.writeFileSync(store.file, 'not json'); assert.equal(store.experienceAccess().code, 'E_CAPABILITY_CORRUPT'); assert.equal(store.profileAspectAccess().ok, false); assert.equal(store.profileAspectAccess().code, 'E_CAPABILITY_CORRUPT'); assert.equal(store.candidateReviewAccess().ok, false); assert.equal(store.candidateReviewAccess().code, 'E_CAPABILITY_CORRUPT'); assert.equal(store.fileLifecycleAccess().ok, false); assert.equal(store.fileLifecycleAccess().code, 'E_CAPABILITY_CORRUPT'); assert.deepEqual(fs.readFileSync(cards), before);
});

test('capability inventory reports independent effective levels and does not present planned features as enforced', () => {
  const find = (ref, mem, id) => effectiveCapabilities(ref, mem).find((x) => x.id === id);
  assert.equal(find({ allowReferenceLibrary: false, autoUpdateReferenceLibrary: false }, { experienceMemory: 'assisted' }, 'experienceMemory').level, 'assisted');
  assert.equal(find({ allowReferenceLibrary: false }, { experienceMemory: 'assisted' }, 'referenceStorage').level, 'off');
  assert.equal(find({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false }, { experienceMemory: 'off' }, 'autoArchiveAccepted').level, 'off');
  assert.equal(find({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true }, { experienceMemory: 'off' }, 'autoArchiveAccepted').level, 'automatic-after-acceptance');
  const row = CAPABILITY_MANIFEST.find((x) => x.id === 'profileAspectCompletion'); assert.equal(row.planned, false); assert.equal(row.enforced, true); assert.equal(row.defaultEnabled, false);
  assert.equal(find({ allowReferenceLibrary: false }, { profileAspectCompletion: 'manual' }, 'profileAspectCompletion').level, 'off');
  assert.equal(find({ allowReferenceLibrary: false }, { profileAspectCompletion: 'manual' }, 'profileAspectCompletion').blockedByRequirement, true);
  assert.equal(find({ allowReferenceLibrary: true }, { profileAspectCompletion: 'manual' }, 'profileAspectCompletion').level, 'manual');
  assert.equal(find({ allowReferenceLibrary: true }, { profileAspectCompletion: 'assisted' }, 'profileAspectCompletion').level, 'assisted');
  assert.equal(find({ allowReferenceLibrary: true }, { profileAspectCompletion: 'off' }, 'profileAspectCompletion').level, 'off');
  const cand = CAPABILITY_MANIFEST.find((x) => x.id === 'candidateReview'); assert.equal(cand.planned, false); assert.equal(cand.enforced, true); assert.equal(cand.defaultEnabled, false); assert.deepEqual(cand.levels, ['off', 'manual']);
  assert.equal(find({ allowReferenceLibrary: false }, { candidateReview: 'manual' }, 'candidateReview').level, 'off');
  assert.equal(find({ allowReferenceLibrary: false }, { candidateReview: 'manual' }, 'candidateReview').blockedByRequirement, true);
  assert.equal(find({ allowReferenceLibrary: true }, { candidateReview: 'manual' }, 'candidateReview').level, 'manual');
  assert.equal(find({ allowReferenceLibrary: true }, { candidateReview: 'off' }, 'candidateReview').level, 'off');
  const files = CAPABILITY_MANIFEST.find((x) => x.id === 'fileLifecycle'); assert.equal(files.planned, false); assert.equal(files.enforced, true); assert.equal(files.defaultEnabled, false); assert.deepEqual(files.levels, ['off', 'manual', 'auto_safe']);
  assert.equal(find({ allowReferenceLibrary: false }, { fileLifecycle: 'manual' }, 'fileLifecycle').level, 'manual', 'file lifecycle is independent of reference library');
  assert.equal(find({ allowReferenceLibrary: false }, { fileLifecycle: 'off' }, 'fileLifecycle').level, 'off');
  for (const planned of CAPABILITY_MANIFEST.filter((x) => x.planned)) { assert.equal(planned.enforced, false); assert.equal(find({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: true }, { experienceMemory: 'proactive' }, planned.id).level, 'not-implemented'); }
});
