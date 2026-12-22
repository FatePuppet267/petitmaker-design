import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { ReferenceSettingsStore } from '../lib/reference-settings.mjs';
import { ReferenceLibrary } from '../lib/reference-library.mjs';
import { ReferenceExperienceStore } from '../lib/reference-experience.mjs';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const MOTIF = { approval: 'positive', label: '纹样节律', definition: '铺装或花带中重复图案形成的节奏感', statement: '喜欢重复纹样形成的节奏' };
const PATTERN = { approval: 'positive', label: '纹样节奏', definition: '铺装或花带里重复纹样的节奏感', statement: '喜欢重复纹样形成的节奏' };
const ORNAMENT = { approval: 'positive', label: '纹样韵律', definition: '铺装或花带中反复纹样的节律', statement: '喜欢纹样韵律' };

function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(target);
      else if (entry.isFile()) out[path.relative(root, target).replaceAll('\\', '/')] = sha256(fs.readFileSync(target));
    }
  };
  walk(root);
  return out;
}
function changed(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter((key) => before[key] !== after[key]);
}

function setup(t, { second = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-natural-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, 'workspace');
  const settingsDir = path.join(root, 'home', 'petitmaker-design');
  const dataDir = path.join(root, 'data');
  const libraryDir = path.join(root, 'maps');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'updates', 'catalog'), { recursive: true });
  // Prevent the workflow wrapper's background catalog refresh from touching the
  // filesystem during these pure local tests.
  fs.writeFileSync(path.join(dataDir, 'updates', 'catalog', 'wiki-refresh-state.json'), JSON.stringify({ ok: true, state: 'ready', nextCheckAfter: new Date(Date.now() + 86400000).toISOString() }));
  const store = new ReferenceSettingsStore({ settingsDir, workspaceRoot });
  store.write({ allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: '' });
  fs.writeFileSync(path.join(settingsDir, 'capability-settings.json'), JSON.stringify({ schemaVersion: 1, experienceMemory: 'off', crossSessionTaskMemory: 'manual', profileAspectCompletion: 'manual' }, null, 2) + '\n');
  const library = new ReferenceLibrary({ store });
  library.ensureOnToolCall();
  const imagePath = path.join(root, 'fixture.png');
  fs.writeFileSync(imagePath, Buffer.from('fixture image bytes for natural aspect confirmation tests'));
  const added = library.addUserReference({ filePath: imagePath, title: '自然叫法验收素材' });
  const refId = added.reference.id;
  const seedAspects = second ? { motifRhythm: MOTIF, patternCadence: { ...PATTERN, statement: '已有的纹样节奏评价' } } : { motifRhythm: MOTIF };
  library.setReferenceApproval(refId, { mode: 'aspectOnly', aspects: seedAspects });
  library.updateReference(refId, { hidden: true });
  const metaPath = path.join(workspaceRoot, '.petitmaker-design', 'reference-library', 'user-references', refId, 'metadata.json');
  const definitionsPath = path.join(workspaceRoot, '.petitmaker-design', 'reference-library', 'indexes', 'aspect-definitions.json');
  const experience = new ReferenceExperienceStore({ file: path.join(settingsDir, 'reference-experience.json') });
  const proposed = experience.propose({ statement: '喜欢疏朗的休息角落', scope: '花园', sourceIds: [refId] });
  experience.confirm(proposed.card.id);
  fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'projects', 'sentinel-project.json'), JSON.stringify({ id: 'sentinel-project', usedReferenceIds: [refId], pinnedReferences: [{ id: refId }] }, null, 2));
  const tools = new Map();
  const disposers = [];
  const ctx = {
    tools: { register: (tool) => { tools.set(tool.name, tool); } },
    systemPrompt: { section: () => {} },
    effect: (fn) => disposers.push(fn),
    get: (name) => name === 'workingDirectory' ? { defaultDirectory: workspaceRoot } : undefined,
    webServer: { register: () => () => {} },
  };
  apply(ctx, { dataDir, libraryDir, referenceSettingsDir: settingsDir, workspaceRoot, browserPath: path.join(root, 'missing-edge.exe') });
  t.after(async () => {
    for (const fn of disposers.reverse()) {
      try { const cleanup = fn(); if (typeof cleanup === 'function') await cleanup(); } catch { /* best effort */ }
    }
  });
  const tool = (name) => {
    const found = tools.get(name);
    assert.ok(found, `tool ${name} must be registered`);
    return found;
  };
  const userEvents = [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我明确确认：这个判断和叫法以后也这样用。' }] } }];
  const call = (name, args) => { let payload = args; if (name === 'pm_reference_approval' && args && (args.mode !== undefined || args.confirmNaturalAlias !== undefined) && args.userConfirmationQuote === undefined) payload = { ...args, userConfirmationQuote: '我明确确认' }; return tool(name).execute(payload, { agent: { id: 'test-session', session: { readEvents: async () => userEvents } } }); };
  const readMeta = () => JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const readDefsFile = () => JSON.parse(fs.readFileSync(definitionsPath, 'utf8'));
  return { root, workspaceRoot, settingsDir, dataDir, store, library, refId, metaPath, definitionsPath, tool, call, readMeta, readDefsFile, snapshot: () => snapshot(root) };
}

test('near-new aspect first call is a read-only gate: multiple candidates returned, approvals/vocabulary/hidden/experience/use byte-identical', async (t) => {
  const f = setup(t, { second: true });
  const before = f.snapshot();
  const result = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'rhythmMeter', ...ORNAMENT }] });
  assert.equal(result.ok, false);
  assert.equal(result.saved, false);
  assert.equal(result.requiresUserClarification, true);
  assert.equal(result.pendingAspect.proposedId, 'rhythmMeter');
  assert.equal(result.pendingAspect.proposedLabel, '纹样韵律');
  const ids = result.suggestions.map((x) => x.id);
  assert.ok(ids.includes('motifRhythm'));
  assert.ok(ids.includes('patternCadence'));
  assert.ok(result.suggestions.length >= 2, 'the loosened threshold must be able to return multiple candidates');
  for (const candidate of result.suggestions) {
    assert.equal(candidate.requiresUserConfirmation, true);
    assert.equal(candidate.autoMerge, false);
    assert.equal(typeof candidate.score, 'number');
  }
  assert.deepEqual(changed(before, f.snapshot()), [], 'a gated call must not change any file byte');
  assert.equal(f.library.listAspectDefinitions().length, 2);
  const meta = f.readMeta();
  assert.equal(meta.hidden, true);
  assert.deepEqual(Object.keys(meta.approvals.aspects).sort(), ['motifRhythm', 'patternCadence']);
  assert.equal(meta.approvals.aspects.motifRhythm.statement, MOTIF.statement);
});

test('only explicit boolean true opens the gate: omitted, false and string markers stay read-only', async (t) => {
  const f = setup(t);
  const scenarios = [
    { aspects: [{ aspect: 'patternCadence', ...PATTERN }] },
    { aspects: [{ aspect: 'patternCadence', ...PATTERN, aspectDistinctConfirmed: false }] },
    { aspects: [{ aspect: 'patternCadence', ...PATTERN, aspectDistinctConfirmed: 'true' }] },
    { aspects: [{ aspect: 'patternCadence', ...PATTERN, aspectDistinctConfirmed: 1 }] },
    { aspectDistinctConfirmed: false, aspects: [{ aspect: 'patternCadence', ...PATTERN }] },
    { aspectDistinctConfirmed: 'true', aspects: [{ aspect: 'patternCadence', ...PATTERN }] },
  ];
  for (const scenario of scenarios) {
    const before = f.snapshot();
    const result = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', ...scenario });
    assert.equal(result.ok, false, JSON.stringify(scenario));
    assert.equal(result.saved, false);
    assert.equal(result.requiresUserClarification, true);
    assert.equal(result.suggestions[0].id, 'motifRhythm');
    assert.deepEqual(changed(before, f.snapshot()), [], `no write for ${JSON.stringify(scenario)}`);
  }
  assert.equal(f.library.listAspectDefinitions().length, 1);
  assert.equal(f.readMeta().hidden, true);
});

test('top-level aspectDistinctConfirmed:true creates the new aspect and approval, and never adds a permanent alias', async (t) => {
  const f = setup(t);
  const gated = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', ...PATTERN }] });
  assert.equal(gated.saved, false);
  const saved = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspectDistinctConfirmed: true, aspects: [{ aspect: 'patternCadence', ...PATTERN }] });
  assert.equal(saved.ok, true);
  assert.equal(saved.mode, 'aspectOnly');
  assert.ok(saved.aspects.some((x) => x.aspect === 'patternCadence' && x.label === '纹样节奏'));
  const defs = f.library.listAspectDefinitions();
  assert.deepEqual(defs.map((x) => x.id).sort(), ['motifRhythm', 'patternCadence']);
  const made = defs.find((x) => x.id === 'patternCadence');
  assert.deepEqual(made.alternateNames, []);
  assert.deepEqual(made.alternateConfirmations, []);
  const meta = f.readMeta();
  assert.equal(meta.hidden, false);
  assert.ok(meta.approvals.aspects.patternCadence);
  assert.equal(meta.approvals.aspects.patternCadence.label, '纹样节奏');
});

test('entry-level aspectDistinctConfirmed:true works and the marker is not persisted as approval evidence', async (t) => {
  const f = setup(t);
  const gated = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', ...PATTERN }] });
  assert.equal(gated.saved, false);
  const saved = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', ...PATTERN, aspectDistinctConfirmed: true }] });
  assert.equal(saved.ok, true);
  assert.ok(saved.aspects.some((x) => x.aspect === 'patternCadence'));
  const meta = f.readMeta();
  assert.ok(meta.approvals.aspects.patternCadence);
  assert.equal(meta.approvals.aspects.patternCadence.statement, PATTERN.statement);
  assert.equal(Object.hasOwn(meta.approvals.aspects.patternCadence, 'aspectDistinctConfirmed'), false);
  assert.deepEqual(f.library.listAspectDefinitions().find((x) => x.id === 'patternCadence').alternateNames, []);
});

test('a mixed batch is atomic: one entry-level confirmation cannot let another unconfirmed near aspect through', async (t) => {
  const f = setup(t);
  const before = f.snapshot();
  const result = await f.call('pm_reference_approval', {
    id: f.refId,
    mode: 'aspectOnly',
    aspects: [
      { aspect: 'patternCadence', ...PATTERN, aspectDistinctConfirmed: true },
      { aspect: 'rhythmOrnament', ...ORNAMENT },
    ],
  });
  assert.equal(result.ok, false);
  assert.equal(result.saved, false);
  assert.equal(result.requiresUserClarification, true);
  assert.equal(result.pendingAspect.proposedId, 'rhythmOrnament');
  assert.ok(result.suggestions.some((x) => x.id === 'motifRhythm'));
  assert.deepEqual(changed(before, f.snapshot()), [], 'the confirmed entry must not be half-written');
  assert.equal(f.library.listAspectDefinitions().length, 1);
  assert.equal(f.readMeta().hidden, true);
  assert.equal(f.readMeta().approvals.aspects.patternCadence, undefined);
});

test('same-aspect answer records only on the existing canonical id: no new definition and no permanent natural alias', async (t) => {
  const f = setup(t);
  const gated = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', ...PATTERN }] });
  assert.equal(gated.saved, false);
  const before = f.snapshot();
  const result = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'motifRhythm', approval: 'positive', statement: '这次就用它记录：喜欢纹样节奏' }] });
  assert.equal(result.ok, true);
  assert.equal(result.aspects.length, 1);
  assert.equal(result.aspects[0].aspect, 'motifRhythm');
  assert.equal(result.aspects[0].label, '纹样节律');
  const defs = f.library.listAspectDefinitions();
  assert.equal(defs.length, 1);
  assert.equal(defs[0].id, 'motifRhythm');
  assert.deepEqual(defs[0].alternateNames, []);
  assert.deepEqual(defs[0].alternateConfirmations, []);
  const meta = f.readMeta();
  assert.equal(meta.approvals.aspects.patternCadence, undefined);
  assert.equal(meta.approvals.aspects.motifRhythm.label, '纹样节律');
  assert.equal(meta.approvals.aspects.motifRhythm.statement, '这次就用它记录：喜欢纹样节奏');
  const after = f.snapshot();
  const diff = changed(before, after);
  assert.ok(diff.some((x) => x.endsWith('/aspect-definitions.json') === false), 'approval metadata should change');
  const stored = f.readDefsFile().definitions.find((x) => x.id === 'motifRhythm');
  assert.deepEqual(stored.alternateNames, [], 'approval on the canonical id must not add a permanent alias');
  assert.deepEqual(stored.alternateConfirmations, []);
  const events = f.library.readReferenceEvents({ id: f.refId });
  assert.ok(events.some((e) => e.type === 'approval' && Array.isArray(e.previousAspects) && e.previousAspects.some((a) => a.aspect === 'motifRhythm')), 'append-only old approval evidence is retained');
});

test('confirmNaturalAlias is a reachable standalone schema action and changes only the vocabulary file with source/time metadata', async (t) => {
  const f = setup(t);
  const tool = f.tool('pm_reference_approval');
  assert.ok(tool.parameters.properties.confirmNaturalAlias, 'top-level confirmNaturalAlias must be exposed to the model');
  assert.ok(tool.parameters.properties.aspectDistinctConfirmed, 'top-level aspectDistinctConfirmed must be exposed to the model');
  assert.equal(tool.parameters.properties.aspects.items.properties.confirmNaturalAlias, undefined, 'nested misplacement would be unreachable with required aspect/approval');
  assert.equal((tool.parameters.required || []).includes('id'), false);
  assert.equal((tool.parameters.required || []).includes('mode'), false);
  const before = f.snapshot();
  const metaBefore = fs.readFileSync(f.metaPath);
  const result = await f.call('pm_reference_approval', { confirmNaturalAlias: { aspect: 'motifRhythm', alias: '纹样节奏' } });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'confirmNaturalAlias');
  assert.equal(result.aliasConfirmed, true);
  assert.equal(result.aspect, 'motifRhythm');
  assert.equal(result.alias, '纹样节奏');
  assert.deepEqual(result.alternateNames, ['纹样节奏']);
  assert.equal(result.confirmation.source, 'conversation');
  assert.equal(result.confirmation.actor, 'user-confirmed');
  assert.match(result.confirmation.confirmedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(changed(before, f.snapshot()), ['workspace/.petitmaker-design/reference-library/indexes/aspect-definitions.json'], 'only the vocabulary definition file may change');
  assert.deepEqual(fs.readFileSync(f.metaPath), metaBefore, 'approval, hidden state, feedback and old evidence metadata must stay byte-identical');
  const defs = f.library.listAspectDefinitions();
  assert.equal(defs.length, 1);
  assert.deepEqual(defs[0].alternateNames, ['纹样节奏']);
  assert.deepEqual(defs[0].alternateConfirmations, [{ alias: '纹样节奏', confirmedAt: result.confirmation.confirmedAt, actor: 'user-confirmed', source: 'conversation' }]);
});

test('confirmNaturalAlias cannot be combined with approval/profile/observation fields, and an exact confirmed alias forwards future approvals', async (t) => {
  const f = setup(t);
  for (const payload of [
    { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', ...PATTERN }], confirmNaturalAlias: { aspect: 'motifRhythm', alias: '纹样节奏' } },
    { id: f.refId, mode: 'aspectOnly', confirmNaturalAlias: { aspect: 'motifRhythm', alias: '纹样节奏' } },
    { id: f.refId, aspectDistinctConfirmed: true, confirmNaturalAlias: { aspect: 'motifRhythm', alias: '纹样节奏' } },
  ]) {
    const before = f.snapshot();
    await assert.rejects(() => f.call('pm_reference_approval', payload), /standalone action/);
    assert.deepEqual(changed(before, f.snapshot()), [], 'rejected combined payloads must not write anything');
  }
  const added = await f.call('pm_reference_approval', { confirmNaturalAlias: { aspect: 'motifRhythm', alias: '纹样节奏' } });
  assert.equal(added.aliasConfirmed, true);
  const vocabularyBeforeForward = f.library.listAspectDefinitions();
  const forwarded = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', approval: 'positive', label: '纹样节奏', statement: '用已确认自然叫法提交' }] });
  assert.equal(forwarded.ok, true);
  assert.equal(forwarded.aspects.length, 1);
  assert.equal(forwarded.aspects[0].aspect, 'motifRhythm');
  assert.equal(forwarded.aspects[0].label, '纹样节律');
  const defs = f.library.listAspectDefinitions();
  assert.equal(defs.length, 1);
  assert.deepEqual(defs[0].alternateNames, ['纹样节奏']);
  const meta = f.readMeta();
  assert.equal(meta.approvals.aspects.patternCadence, undefined);
  assert.equal(meta.approvals.aspects.motifRhythm.statement, '用已确认自然叫法提交');
  assert.deepEqual(f.library.listAspectDefinitions()[0].alternateNames, vocabularyBeforeForward[0].alternateNames, 'forwarding must not add or change permanent aliases');
  assert.deepEqual(f.library.listAspectDefinitions()[0].alternateConfirmations, vocabularyBeforeForward[0].alternateConfirmations, 'forwarding must not change alias confirmation metadata');
  const removed = f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'removeAlternate', alias: '纹样节奏' });
  assert.deepEqual(removed.definition.alternateNames, []);
  assert.deepEqual(removed.definition.alternateConfirmations, []);
  const beforeGate = f.snapshot();
  const gated = await f.call('pm_reference_approval', { id: f.refId, mode: 'aspectOnly', aspects: [{ aspect: 'patternCadence', approval: 'positive', label: '纹样节奏', statement: '移除后不应再自动转发' }] });
  assert.equal(gated.ok, false);
  assert.equal(gated.saved, false);
  assert.deepEqual(changed(beforeGate, f.snapshot()), []);
});

test('vocabulary rules reject duplicate, conflicting and malformed natural names without changing a byte', async (t) => {
  const f = setup(t, { second: true });
  const reject = (fn, code, pattern) => {
    const before = f.snapshot();
    assert.throws(fn, (error) => error?.code === code && (!pattern || pattern.test(String(error.message))));
    assert.deepEqual(changed(before, f.snapshot()), [], `rejected operation ${code} must not change any file`);
  };
  reject(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: '纹样节律' }), 'E_ASPECT_ALTERNATE', /preferred display name/);
  reject(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: '纹样节奏' }), 'E_ASPECT_ALTERNATE_CONFLICT', /preferred display name of another/);
  reject(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: 'patternCadence' }), 'E_ASPECT_ALTERNATE_CONFLICT', /internal canonical id or alias/);
  for (const bad of ['', '   ', 'a'.repeat(25), '第一行\n第二行']) reject(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: bad }), 'E_ASPECT_ALTERNATE', /1–24 single-line/);
  reject(() => f.library.manageAspectDefinition({ id: 'missingAspect', action: 'addAlternate', alias: '合法叫法' }), 'E_ASPECT_DEFINITION_NOT_FOUND');
  const added = f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: '图案节奏' });
  assert.deepEqual(added.definition.alternateNames, ['图案节奏']);
  assert.equal(added.definition.alternateConfirmations[0].source, 'settings');
  reject(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: '图案节奏' }), 'E_ASPECT_ALTERNATE', /already exists/);
  reject(() => f.library.manageAspectDefinition({ id: 'patternCadence', action: 'addAlternate', alias: '图案节奏' }), 'E_ASPECT_ALTERNATE_CONFLICT', /confirmed natural alternate name of another/);
  f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: 'cadencePattern' });
  reject(() => f.library.manageAspectDefinition({ id: 'patternCadence', action: 'addAlias', alias: 'cadencePattern' }), 'E_ASPECT_ALIAS_CONFLICT', /natural alternate name/);
  reject(() => f.library.manageAspectDefinition({ id: 'patternCadence', action: 'rename', label: '图案节奏' }), 'E_ASPECT_LABEL_CONFLICT', /collides/);
  reject(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'rename', label: '纹样节奏' }), 'E_ASPECT_LABEL_CONFLICT', /collides/);
  const beforeConflict = f.snapshot();
  await assert.rejects(() => f.call('pm_reference_approval', { confirmNaturalAlias: { aspect: 'patternCadence', alias: '纹样节律' } }), (error) => error?.code === 'E_ASPECT_ALTERNATE_CONFLICT');
  await assert.rejects(() => f.call('pm_reference_approval', { confirmNaturalAlias: { aspect: 'motifRhythm', alias: '图案节奏' } }), (error) => error?.code === 'E_ASPECT_ALTERNATE');
  assert.deepEqual(changed(beforeConflict, f.snapshot()), [], 'rejected confirmNaturalAlias calls must not change any file');
});

test('natural-name limits, confirmation metadata removal and legacy source/time derivation follow the vocabulary rules', async (t) => {
  const f = setup(t);
  for (let i = 0; i < 15; i++) f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: `自然叫法${String(i).padStart(2, '0')}` });
  const sixteenth = f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: 'z'.repeat(24) });
  assert.equal(sixteenth.definition.alternateNames.length, 16);
  const before = f.snapshot();
  assert.throws(() => f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'addAlternate', alias: '第十七条自然叫法' }), (error) => error?.code === 'E_ASPECT_ALTERNATE_LIMIT');
  assert.deepEqual(changed(before, f.snapshot()), []);
  const removed = f.library.manageAspectDefinition({ id: 'motifRhythm', action: 'removeAlternate', alias: '自然叫法00' });
  assert.equal(removed.definition.alternateNames.length, 15);
  assert.equal(removed.definition.alternateConfirmations.length, 15);
  assert.equal(removed.definition.alternateConfirmations.some((c) => c.alias === '自然叫法00'), false);
  assert.deepEqual(removed.definition.changeLog.at(-1).action, 'removeAlternate');
  assert.equal(removed.definition.changeLog.at(-1).actor, 'user-confirmed');
  // Simulate a definition written before alternateConfirmations existed: the
  // display metadata is derived from the append-only changeLog instead of invented.
  const stored = f.readDefsFile();
  delete stored.definitions[0].alternateConfirmations;
  fs.writeFileSync(f.definitionsPath, JSON.stringify(stored, null, 2) + '\n');
  const legacy = f.library.listAspectDefinitions()[0].alternateConfirmations;
  assert.equal(legacy.length, 15);
  const sample = legacy.find((c) => c.alias === '自然叫法01');
  assert.equal(sample.source, 'legacy-record');
  assert.match(sample.confirmedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(sample.actor, 'user-confirmed');
});

test('approval action validates required id/mode after the schema relaxation, while profile-only still works', async (t) => {
  const f = setup(t);
  const before = f.snapshot();
  await assert.rejects(() => f.call('pm_reference_approval', {}), /id is required/);
  await assert.rejects(() => f.call('pm_reference_approval', { id: f.refId }), /mode is required/);
  assert.deepEqual(changed(before, f.snapshot()), []);
  const profiled = await f.call('pm_reference_approval', { id: f.refId, profile: { domain: 'illustration', view: 'non-spatial', confidence: 'high', evidence: ['角色与对话气泡'], source: 'model-vision' } });
  assert.equal(profiled.ok, true);
  assert.equal(profiled.referenceProfile.domain, 'illustration');
  assert.equal(profiled.referenceProfile.spatialTransfer, 'visual-only');
});
