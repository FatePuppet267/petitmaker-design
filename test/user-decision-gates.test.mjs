import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { CapabilitySettingsStore, DEFAULT_CAPABILITY_SETTINGS } from '../lib/capability-settings.mjs';
import { ReferenceExperienceStore } from '../lib/reference-experience.mjs';
import { ReferenceLibrary } from '../lib/reference-library.mjs';
import { ReferenceSettingsStore, DEFAULT_REFERENCE_SETTINGS } from '../lib/reference-settings.mjs';
import { WorkflowEngine } from '../lib/workflow-engine.mjs';
import { LibraryWorkflow } from '../lib/library-workflow.mjs';

test('host user-attribution gates: model cannot confirm/disable experience cards; save decision requires a literal latest-user quote', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-user-decision-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data'), libraryDir = path.join(root, 'maps'), referenceSettingsDir = path.join(root, 'settings'), workspaceRoot = path.join(root, 'workspace');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const caps = new CapabilitySettingsStore({ settingsDir: referenceSettingsDir });
  caps.write({ ...DEFAULT_CAPABILITY_SETTINGS, experienceMemory: 'manual' });
  const expFile = path.join(referenceSettingsDir, 'reference-experience.json');
  const exp = new ReferenceExperienceStore({ file: expFile });
  const candidate = exp.propose({ statement: '做花园时优先考虑低维护暖色植物。', scope: '花园设计' }).card;
  const active = exp.propose({ statement: '安静座位应远离主要穿行动线。', scope: '休憩区' }).card;
  exp.confirm(active.id);
  const beforeExp = fs.readFileSync(expFile);
  const engine = new WorkflowEngine(dataDir);
  engine.open({ mapId: 'hexia', area: '20,104-51,119', tileSize: 16, projectId: 'decision-gate-test', theme: '决策归因测试', style: '自然' });
  const tools = new Map();
  const promptSections = [];
  const ctx = { tools: { register: (tool) => tools.set(tool.name, tool) }, systemPrompt: { section: (s) => promptSections.push(s) }, effect: () => {}, get: () => undefined, webServer: { register: () => () => {} } };
  apply(ctx, { dataDir, libraryDir, referenceSettingsDir, workspaceRoot, browserPath: path.join(root, 'missing-browser.exe') });

  const expTool = tools.get('pm_experience_card');
  assert.ok(expTool);
  assert.deepEqual(expTool.parameters.properties.action.enum, ['propose', 'list']);
  await assert.rejects(() => expTool.execute({ action: 'confirm', id: candidate.id }, {}), (e) => e.code === 'E_EXPERIENCE_USER_ACTION_REQUIRED');
  await assert.rejects(() => expTool.execute({ action: 'disable', id: active.id }, {}), (e) => e.code === 'E_EXPERIENCE_USER_ACTION_REQUIRED');
  assert.equal(fs.readFileSync(expFile).equals(beforeExp), true, 'rejected model confirm/disable must leave experience bytes unchanged');
  assert.equal(exp.list().find((c) => c.id === candidate.id).status, 'candidate');
  assert.equal(exp.list().find((c) => c.id === active.id).status, 'active');

  const saveTool = tools.get('pm_save_work');
  assert.ok(saveTool);
  assert.ok(saveTool.parameters.properties.userDecisionQuote);
  assert.ok(saveTool.parameters.required.includes('userDecisionQuote'));
  const realEvents = [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '很满意，就这版。另存为我的新花园。' }] } }];
  const exec = { agent: { session: { readEvents: async () => realEvents } } };
  await assert.rejects(() => saveTool.execute({ projectId: 'decision-gate-test', decision: 'save_as', name: '新花园' }, exec), (e) => e.code === 'E_SAVE_USER_DECISION_REQUIRED');
  await assert.rejects(() => saveTool.execute({ projectId: 'decision-gate-test', decision: 'save_as', name: '新花园', userDecisionQuote: '我没有说过这句' }, exec), (e) => e.code === 'E_SAVE_USER_DECISION_QUOTE_MISMATCH');
  // A real literal fragment passes the host quote gate; it then reaches the existing workflow gate (unfinalized project) rather than failing our new gate.
  let reached = null;
  try { await saveTool.execute({ projectId: 'decision-gate-test', decision: 'save_as', name: '新花园', userDecisionQuote: '另存为我的新花园' }, exec); }
  catch (e) { reached = e.code || e.message; }
  assert.notEqual(reached, 'E_SAVE_USER_DECISION_REQUIRED');
  assert.notEqual(reached, 'E_SAVE_USER_DECISION_QUOTE_MISMATCH');
  assert.equal(fs.existsSync(path.join(libraryDir, '新花园.json')), false, 'quote gate test must not write a library map');

  // F-03/F-04: same host-attributed user quote gate protects reference approval/alias and authorization/approval/lifecycle handlers.
  const gateCases = [
    ['pm_reference_approval', { id: 'ur-0000000000000000', mode: 'overall' }, 'E_REFERENCE_USER_CONFIRMATION_REQUIRED', 'E_REFERENCE_USER_CONFIRMATION_MISMATCH'],
    ['pm_approve_concept', { projectId: 'decision-gate-test' }, 'E_APPROVE_CONCEPT_USER_CONFIRMATION_REQUIRED', 'E_APPROVE_CONCEPT_USER_CONFIRMATION_MISMATCH'],
    ['pm_approve_plan', { projectId: 'decision-gate-test' }, 'E_APPROVE_PLAN_USER_CONFIRMATION_REQUIRED', 'E_APPROVE_PLAN_USER_CONFIRMATION_MISMATCH'],
    ['pm_edit_authorization', { projectId: 'decision-gate-test', action: 'grant', editLevel: 'advise_only', saveMode: 'never', note: '只聊' }, 'E_AUTHORIZATION_USER_CONFIRMATION_REQUIRED', 'E_AUTHORIZATION_USER_CONFIRMATION_MISMATCH'],
    ['pm_project_lifecycle', { projectId: 'decision-gate-test', action: 'pause', note: '暂停' }, 'E_LIFECYCLE_USER_CONFIRMATION_REQUIRED', 'E_LIFECYCLE_USER_CONFIRMATION_MISMATCH'],
    ['pm_start_work', { choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,119', tileSize: 16, editLevel: 'advise_only', saveMode: 'never', theme: '测试' }, 'E_START_USER_AUTHORIZATION_REQUIRED', 'E_START_USER_AUTHORIZATION_MISMATCH'],
  ];
  for (const [name, args, requiredCode, mismatchCode] of gateCases) {
    const gatedTool = tools.get(name);
    assert.ok(gatedTool, `tool ${name} must be present`);
    const quoteField = name === 'pm_start_work' ? 'userAuthorizationQuote' : 'userConfirmationQuote';
    assert.ok(gatedTool.parameters.properties[quoteField], `${name} must expose ${quoteField} in schema`);
    if (!['pm_reference_approval', 'pm_approve_concept', 'pm_approve_plan'].includes(name)) assert.ok(gatedTool.parameters.required.includes(quoteField), `${name} must require quote in schema`);
    await assert.rejects(() => gatedTool.execute({ ...args }, exec), (e) => e.code === requiredCode, `${name} missing quote must reject`);
    await assert.rejects(() => gatedTool.execute({ ...args, [name === 'pm_start_work' ? 'userAuthorizationQuote' : 'userConfirmationQuote']: '不是用户说过的这句话' }, exec), (e) => e.code === mismatchCode, `${name} invented quote must reject`);
  }
  // Valid quote passes the attribution gate and reaches the pre-existing domain gate (no state was created for the new task).
  let afterValid = null;
  try { await tools.get('pm_approve_concept').execute({ projectId: 'decision-gate-test', userConfirmationQuote: '另存为我的新花园' }, exec); }
  catch (e) { afterValid = e.code || e.message; }
  assert.notEqual(afterValid, 'E_APPROVE_CONCEPT_USER_CONFIRMATION_REQUIRED');
  assert.notEqual(afterValid, 'E_APPROVE_CONCEPT_USER_CONFIRMATION_MISMATCH');

  // Guided autonomy is enforced: even with a valid start quote, model-chosen area/tileSize without the user's registered 2D selectionId is rejected.
  await assert.rejects(() => tools.get('pm_start_work').execute({ choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,119', tileSize: 16, editLevel: 'scoped_auto', saveMode: 'explicit_final', theme: '测试', userAuthorizationQuote: '另存为我的新花园' }, exec), (e) => e.code === 'E_TERRAIN_PERMISSION_REQUIRED');
  await assert.rejects(() => tools.get('pm_start_work').execute({ choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,119', tileSize: 16, editLevel: 'scoped_auto', saveMode: 'explicit_final', theme: '测试', terrainEditingAllowed: true, userAuthorizationQuote: '另存为我的新花园' }, exec), (e) => e.code === 'E_GUIDED_USER_SELECTION_REQUIRED');
  assert.ok(tools.get('pm_start_work').parameters.properties.terrainEditingAllowed, 'terrain permission boolean must be exposed');

  // Terrain permission is copied into the engine's existing terrainAllowed flag: false selects flat-only parsing/validation; true keeps rich terrain design.
  const wf = new LibraryWorkflow({ dataDir: path.join(root, 'terrain-wf-data'), libraryDir: path.join(root, 'terrain-wf-maps') });
  const flat = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,119', tileSize: 16, theme: '平地测试', style: '自然', editLevel: 'stage_confirm', saveMode: 'never', terrainEditingAllowed: false, autonomyLevel: 'guided' });
  const flatState = wf.engine.load(flat.projectId); assert.equal(flatState.terrainEditingAllowed, false); assert.equal(flatState.terrain, false, 'terrainEditingAllowed=false must disable terrain parsing/validation for flat-only designs');
  const rich = await wf.startWork({ choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,119', tileSize: 16, theme: '地形测试', style: '自然', editLevel: 'stage_confirm', saveMode: 'never', terrainEditingAllowed: true, autonomyLevel: 'guided' });
  const richState = wf.engine.load(rich.projectId); assert.equal(richState.terrainEditingAllowed, true); assert.equal(richState.terrain, true, 'terrainEditingAllowed=true keeps the existing positive terrain-design requirement flag');

  // Delegated preset is an explicit persistent task-level autonomy choice: only then may concept approval happen without a fresh per-step user quote,
  // and it is audited as delegated_auto (never as user self-approval). A default/guided task without the quote is rejected above.
  engine.open({ mapId: 'hexia', area: '20,104-51,119', tileSize: 16, projectId: 'delegated-autonomy-test', theme: '委托测试', style: '自然' });
  const ds = engine.load('delegated-autonomy-test'); ds.phase = 'concept-review'; ds.concept = { title: '委托内部草稿', approved: false, zones: [] }; ds.creationAutonomy = { level: 'delegated', source: 'setting', recordedAt: new Date().toISOString() }; engine.save(ds);
  const delegatedApprove = await tools.get('pm_approve_concept').execute({ projectId: 'delegated-autonomy-test' }, exec);
  assert.equal(delegatedApprove.ok, true);
  const dsAfter = engine.load('delegated-autonomy-test'); assert.equal(dsAfter.concept.approved, true); assert.equal(dsAfter.concept.approvalBasis, 'delegated_auto'); assert.equal(dsAfter.concept.approvedBy, 'autonomy_preset');

  // F-05/F-06: reference use is purpose-bound; experience sourceIds must be actually used by the current project.
  caps.write({ ...DEFAULT_CAPABILITY_SETTINGS, experienceMemory: 'manual', profileAspectCompletion: 'manual', candidateReview: 'manual' });
  const refStore = new ReferenceSettingsStore({ settingsDir: referenceSettingsDir, workspaceRoot });
  refStore.write({ ...DEFAULT_REFERENCE_SETTINGS, allowReferenceLibrary: true, autoUpdateReferenceLibrary: false, referenceLibraryPath: path.join(root, 'reference-library') });
  const library = new ReferenceLibrary({ store: refStore, capabilityStore: caps });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const imagePath = path.join(root, 'tiny-ref.png'); fs.writeFileSync(imagePath, png);
  const added = library.addUserReference({ filePath: imagePath, title: '花园实景参考', note: '测试图' });
  const refId = added.reference.id;
  library.setReferenceProfile(refId, { domain: 'real-landscape', view: 'perspective', confidence: 'high', evidence: ['测试用可见事实'] });
  library.setReferenceApproval(refId, { mode: 'overall' });
  const useTool = tools.get('pm_reference_use'); assert.ok(useTool);
  assert.ok(useTool.parameters.properties.purposes, 'pm_reference_use must expose required purposes');
  assert.ok(useTool.parameters.required.includes('purposes'));
  const projectBefore = fs.readFileSync(engine.statePath('decision-gate-test'), 'utf8');
  await assert.rejects(() => useTool.execute({ projectId: 'decision-gate-test', ids: [refId], purposes: ['layout'], note: '想借完整布局' }, {}), (e) => e.code === 'E_REFERENCE_PURPOSE_BOUNDARY');
  assert.equal(fs.readFileSync(engine.statePath('decision-gate-test'), 'utf8'), projectBefore, 'over-boundary purpose rejection must not mutate project');
  const used = await useTool.execute({ projectId: 'decision-gate-test', ids: [refId], purposes: ['palette'], note: '只借配色' }, {});
  assert.equal(used.ok, true); assert.deepEqual(used.purposes, ['palette']);
  const afterUse = engine.load('decision-gate-test'); assert.ok(afterUse.usedReferenceIds.includes(refId)); assert.deepEqual(afterUse.referenceUsage.lastPurposes, ['palette']);
  await assert.rejects(() => expTool.execute({ action: 'propose', statement: '没有实际采用来源的经验原则', scope: '测试', sourceIds: ['ur-0000000000000000'] }, {}), (e) => e.code === 'E_EXPERIENCE_SOURCE_NOT_USED');
  const linked = await expTool.execute({ action: 'propose', statement: '这个花园的配色偏暖且柔和。', scope: '配色', sourceIds: [refId] }, {});
  assert.equal(linked.ok, true); assert.ok(linked.card.sourceIds.includes(refId));

  // Real sessions must read pm_start_guide (current autonomy) before pm_start_work; library overview exposes the same reminder.
  const guideTool = tools.get('pm_start_guide'); assert.ok(guideTool);
  // Model-facing tool output is lossless compact JSON, not whitespace-heavy pretty JSON.
  assert.equal(guideTool.output.render({}, { a: 1, b: [2, 3] })[0].text, '{"a":1,"b":[2,3]}', 'lossless compact JSON');
  assert.equal(tools.get('pm_catalog').output.render({}, { ok: true, items: [{ id: 'x' }] })[0].text, '{"ok":true,"items":[{"id":"x"}]}', 'pm_catalog must keep its own required output renderer, compactly');
  const sidExec = { agent: { id: 'guide-required-session', session: exec.agent.session } };
  const libOverview = await tools.get('pm_library_list').execute({}, sidExec); assert.equal(libOverview.startGuideRequired, true);
  const startArgs = { choice: 'new', newMapId: 'blank-hexia', area: '20,104-51,119', tileSize: 16, editLevel: 'scoped_auto', saveMode: 'explicit_final', theme: '测试', terrainEditingAllowed: true, userAuthorizationQuote: '另存为我的新花园' };
  await assert.rejects(() => tools.get('pm_start_work').execute(startArgs, sidExec), (e) => e.code === 'E_START_GUIDE_REQUIRED');
  const gRead = await guideTool.execute({}, sidExec); assert.equal(gRead.creationAutonomy, 'guided');
  assert.equal((await tools.get('pm_library_list').execute({}, sidExec)).startGuideRequired, false);
  await assert.rejects(() => tools.get('pm_start_work').execute(startArgs, sidExec), (e) => e.code === 'E_GUIDED_USER_SELECTION_REQUIRED');
  // Read-only start guide exposes current autonomy and required user steps without changing anything.
  const gBefore = fs.readFileSync(path.join(referenceSettingsDir, 'capability-settings.json'), 'utf8');
  const g1 = await guideTool.execute({}, {}); assert.equal(g1.ok, true); assert.equal(g1.creationAutonomy, 'guided'); assert.ok(g1.nextUserActions.some((s) => s.includes('selectionId'))); assert.ok(g1.nextUserActions.some((s) => s.includes('地形'))); assert.ok(g1.forbidden.some((s) => s.includes('不能自动保存'))); assert.equal(fs.readFileSync(path.join(referenceSettingsDir, 'capability-settings.json'), 'utf8'), gBefore, 'start guide must be read-only');
  caps.write({ ...caps.read(), creationAutonomy: 'delegated' });
  const g2 = await guideTool.execute({}, {}); assert.equal(g2.creationAutonomy, 'delegated'); assert.ok(JSON.stringify(g2).includes('delegated_auto')); assert.ok(g2.forbidden.some((s) => s.includes('仍不能自动保存')));

  // Dynamic prompt section reads current autonomy on every assembly; switching settings changes the same live section without new tools.
  const wfSection = promptSections.find((s) => s.name === 'petitmaker-design:workflow'); assert.equal(typeof wfSection.text, 'function');
  caps.write({ ...caps.read(), creationAutonomy: 'guided' }); let dyn = wfSection.text({}); assert.ok(dyn.includes('AUTHORITATIVE CURRENT SETTING FOR THIS REQUEST')); assert.ok(dyn.includes('按步骤协作')); assert.ok(!dyn.includes('给我推荐】。你可以'));
  caps.write({ ...caps.read(), creationAutonomy: 'assisted' }); dyn = wfSection.text({}); assert.ok(dyn.includes('给我推荐')); assert.ok(dyn.includes('必须先由用户明确确认底图'));
  caps.write({ ...caps.read(), creationAutonomy: 'delegated' }); dyn = wfSection.text({}); assert.ok(dyn.includes('委托完成')); assert.ok(dyn.includes('delegated_auto')); assert.ok(dyn.includes('仍不能自动保存'));
  assert.equal(typeof wfSection.text, 'function', 'dynamic section must remain a function for next-request settings changes');
  const idxText = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  assert.ok(idxText.includes('point the user to the host-rendered 「谷地设计师 · 真实预览图」 gallery panel')); assert.ok(idxText.includes('Do NOT author Markdown image links or paste local absolute paths')); assert.ok(!idxText.includes('directly in your visible reply as Markdown images'));
  for (const marker of ['use the returned userSummary/userSummaryPath for the default visible reply', 'Explicitly label the model self-review as 模型自检', 'terrainEditingAllowed=false (state.terrain=false) the design uses the EXISTING terrain only', 'Existing highland terraces shown as digits 1–8 are not all forbidden', 'When terrainEditingAllowed=true, the quality gates remain', 'first call read-only pm_start_guide']) assert.ok(idxText.includes(marker), 'missing prompt contract: ' + marker);
});
