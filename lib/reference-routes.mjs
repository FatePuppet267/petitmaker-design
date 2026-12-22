/** Same-origin HTTP endpoints for the reference-library settings section. */

function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(value));
}

async function readJson(request, maxBytes = 32 * 1024) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return { error: 'request too large', status: 413 };
  }
  try { return { value: JSON.parse(text) }; } catch { return { error: 'invalid JSON', status: 400 }; }
}

function errorStatus(code) {
  if (code === 'E_REFERENCE_DISABLED') return 403;
  if (code === 'E_REFERENCE_NOT_FOUND' || code === 'E_REFERENCE_IMAGE') return 404;
  return 400;
}

  import { maintenanceReminder, recordMaintenancePrompt, assertFileLifecycleAccess } from './storage-maintenance.mjs';
import { listQuarantine, restoreQuarantine, purgeQuarantine, runAutoSafeMaintenance } from './storage-recycle.mjs';
import { planStorageCleanup } from './storage-inventory.mjs';
import { quarantineFiles } from './storage-recycle.mjs';
export function registerReferenceRoutes(webServer, { store, library, capabilityStore, experienceStore = null, maintenanceRoots = null }) {
  const disposers = [];
  const readReferenceSettings = () => { try { return store.read(); } catch { return {}; } };
  const maintenanceView = () => { if (!maintenanceRoots?.dataDir) return null; try { const autoSafe = runAutoSafeMaintenance({ root: maintenanceRoots.dataDir, referenceRoot: maintenanceRoots.referenceRoot || null, capabilityStore }); const reminder = maintenanceReminder({ dataDir: maintenanceRoots.dataDir, referenceRoot: maintenanceRoots.referenceRoot || null, capabilityStore }); return { ...reminder, ...(autoSafe.ran ? { autoSafe, lastAutoSafeAt: autoSafe.at } : {}) }; } catch (e) { return { ok: false, readOnly: true, error: String(e?.message || e), due: false }; } };
  const quarantineView = () => { if (!maintenanceRoots?.dataDir) return []; try { return listQuarantine(maintenanceRoots.dataDir).map((m) => ({ batchId: m.batchId, createdAt: m.createdAt, reason: m.reason, entries: m.entries.map((e) => ({ relativePath: e.relativePath, bytes: e.bytes, storageClass: e.storageClass })), totalBytes: m.entries.reduce((n, e) => n + e.bytes, 0) })); } catch { return []; } };
  const experienceView = () => {
    if (!experienceStore) return { ok: false, available: false, enabled: false, cards: [] };
    let all; try { all = experienceStore.list(); } catch (e) { return { ok: false, available: true, enabled: false, cards: [], error: String(e?.message || e), code: e?.code || 'E_EXPERIENCE_READ' }; }
    const access = capabilityStore?.experienceAccess ? capabilityStore.experienceAccess() : { ok: true, level: 'manual' };
    if (!access.ok) return { ok: true, available: true, enabled: false, level: null, cards: [], storedCount: all.length, note: '经验记忆当前关闭或不可读：已有本地卡片保留，但不在设置页展开、不提供给模型；开启后可查看/确认/停用/删除。' };
    return { ok: true, available: true, enabled: true, level: access.level, cards: all.map((c) => ({ id: c.id, status: c.status, statement: c.statement, scope: c.scope || '', sourceIds: c.sourceIds || [], createdAt: c.createdAt || null, updatedAt: c.updatedAt || null, confirmedAt: c.confirmedAt || null, disabledAt: c.disabledAt || null })) };
  };
  const snapshot = () => ({ settingsView: store.view(), library: library.status({ initialize: false }), capabilities: capabilityStore?.view?.(readReferenceSettings()) || null, experience: experienceView(), maintenance: maintenanceView(), quarantine: quarantineView() });
  if (experienceStore) disposers.push(webServer.register({ kind: 'exact', path: '/petitmaker-design/api/experience-cards', handler: async (req, res) => {
    if (req.method === 'GET') { sendJson(res, 200, { ok: true, experience: experienceView() }); return; }
    if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'GET, POST'); res.end(); return; }
    const parsed = await readJson(req); if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
    if (!['propose', 'edit', 'confirm', 'disable', 'delete'].includes(parsed.value?.action)) { sendJson(res, 400, { ok: false, error: 'Only explicit experience card propose/edit/confirm/disable/delete is supported.' }); return; }
    const access = capabilityStore?.experienceAccess ? capabilityStore.experienceAccess() : { ok: true };
    if (!access.ok) { sendJson(res, 403, { ok: false, code: access.code || 'E_CAPABILITY_DISABLED', error: access.error || '经验记忆已关闭；未改动任何卡片。', experience: experienceView() }); return; }
    try {
      if (parsed.value.action === 'propose') {
        if (typeof parsed.value.statement !== 'string' || typeof (parsed.value.scope ?? '') !== 'string') { sendJson(res, 400, { ok: false, code: 'E_EXPERIENCE_ARGUMENT', error: 'propose requires statement text and optional scope text.' }); return; }
        const proposed = experienceStore.propose({ statement: parsed.value.statement, scope: parsed.value.scope ?? '' });
        sendJson(res, 200, { ok: true, action: 'propose', duplicate: proposed.duplicate === true, card: proposed.card, experience: experienceView(), capabilities: capabilityStore?.view?.(readReferenceSettings()) || null });
        return;
      }
      if (typeof parsed.value?.id !== 'string' || !/^exp-[a-f0-9]{12}$/.test(parsed.value.id)) { sendJson(res, 400, { ok: false, error: 'confirm/disable/delete requires a valid card id.' }); return; }
      if (parsed.value.action === 'edit') {
        if (typeof parsed.value.statement !== 'string' || typeof (parsed.value.scope ?? '') !== 'string') { sendJson(res, 400, { ok: false, code: 'E_EXPERIENCE_ARGUMENT', error: 'edit requires statement text and optional scope text.' }); return; }
        const edited = experienceStore.updateCandidate(parsed.value.id, { statement: parsed.value.statement, scope: parsed.value.scope ?? '' });
        sendJson(res, 200, { ok: true, action: 'edit', card: edited.card, experience: experienceView(), capabilities: capabilityStore?.view?.(readReferenceSettings()) || null });
        return;
      }
      let result;
      if (parsed.value.action === 'delete') {
        if (parsed.value.confirmed !== true) { sendJson(res, 400, { ok: false, code: 'E_EXPERIENCE_DELETE_CONFIRM_REQUIRED', error: 'delete requires confirmed:true (second explicit confirmation); no card was removed.' }); return; }
        const existing = experienceStore.list().find((card) => card.id === parsed.value.id);
        if (!existing) { sendJson(res, 404, { ok: false, code: 'E_EXPERIENCE_NOT_FOUND', error: '没有这张经验卡', experience: experienceView() }); return; }
        if (existing.status !== 'disabled') { sendJson(res, 400, { ok: false, code: 'E_EXPERIENCE_DISABLE_FIRST', error: '只有已停用的经验卡可以永久删除；请先停用，再次确认后再删除。未改动任何卡片。', experience: experienceView() }); return; }
        result = experienceStore.remove(parsed.value.id);
      } else result = parsed.value.action === 'confirm' ? experienceStore.confirm(parsed.value.id) : experienceStore.disable(parsed.value.id);
      sendJson(res, 200, { ok: true, action: parsed.value.action, deleted: result.deleted === true, card: result.card, experience: experienceView(), capabilities: capabilityStore?.view?.(readReferenceSettings()) || null });
    } catch (e) { sendJson(res, e?.code === 'E_EXPERIENCE_NOT_FOUND' ? 404 : e?.code === 'E_EXPERIENCE_DUPLICATE' ? 409 : 400, { ok: false, code: e?.code || 'E_EXPERIENCE_ACTION', error: String(e?.message || e), experience: experienceView() }); }
  } }));
  if (maintenanceRoots?.dataDir) disposers.push(webServer.register({ kind: 'exact', path: '/petitmaker-design/api/storage-quarantine', handler: async (req, res) => {
    if (req.method === 'GET') { sendJson(res, 200, { ok: true, quarantine: quarantineView() }); return; }
    if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'GET, POST'); res.end(); return; }
    const parsed = await readJson(req); if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
    if (!['restore','quarantine-safe','purge'].includes(parsed.value?.action)) { sendJson(res, 400, { ok: false, error: 'Only explicit restore, confirmed quarantine-safe or strongly confirmed expired purge are supported.' }); return; }
    try {
      if (parsed.value.action === 'restore') { const result = restoreQuarantine({ root: maintenanceRoots.dataDir, batchId: parsed.value.batchId }); sendJson(res, 200, { ...result, quarantine: quarantineView() }); return; }
      if (parsed.value.action === 'purge') { if (parsed.value.confirmed !== true) { sendJson(res, 400, { ok: false, error: 'purge requires explicit confirmed:true' }); return; } const result = purgeQuarantine({ root: maintenanceRoots.dataDir, batchId: parsed.value.batchId, confirmBatchId: parsed.value.confirmBatchId, capabilityStore }); sendJson(res, 200, { ...result, quarantine: quarantineView() }); return; }
      if (parsed.value.confirmed !== true) { sendJson(res, 400, { ok: false, error: 'quarantine-safe requires explicit confirmed:true from the user action; no files changed.' }); return; }
      assertFileLifecycleAccess(capabilityStore, '将缓存/暂存移入回收站');
      const plan = planStorageCleanup({ dataDir: maintenanceRoots.dataDir, referenceRoot: maintenanceRoots.referenceRoot }); if (!plan.candidates.length) { sendJson(res, 200, { ok: true, moved: 0, note: 'No safe candidates; nothing moved.', quarantine: quarantineView(), maintenance: maintenanceView() }); return; }
      const result = quarantineFiles({ root: maintenanceRoots.dataDir, relativePaths: plan.candidates.map((x) => x.relativePath), reason: 'user-confirmed maintenance action (recoverable)', capabilityStore }); sendJson(res, 200, { ...result, quarantine: quarantineView(), maintenance: maintenanceView() });
    } catch (e) { sendJson(res, 400, { ok: false, code: e?.code || 'E_STORAGE_RESTORE', error: String(e?.message || e), quarantine: quarantineView() }); }
  } }));
  if (maintenanceRoots?.dataDir) disposers.push(webServer.register({ kind: 'exact', path: '/petitmaker-design/api/storage-maintenance', handler: async (req, res) => {
    if (req.method === 'GET') { sendJson(res, 200, { ok: true, maintenance: maintenanceView() }); return; }
    if (req.method !== 'PUT') { res.statusCode = 405; res.setHeader('allow', 'GET, PUT'); res.end(); return; }
    const parsed = await readJson(req); if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
    if (parsed.value?.shown !== true) { sendJson(res, 400, { ok: false, error: 'Only {"shown":true} is accepted; maintenance endpoint never deletes or moves files.' }); return; }
    try { recordMaintenancePrompt({ dataDir: maintenanceRoots.dataDir, capabilityStore }); sendJson(res, 200, { ok: true, acknowledged: true, maintenance: maintenanceView() }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e?.message || e) }); }
  } }));
  if (capabilityStore) disposers.push(webServer.register({
    kind: 'exact', path: '/petitmaker-design/api/capability-settings',
    handler: async (req, res) => {
      if (req.method === 'GET') { sendJson(res, 200, { ok: true, capabilities: capabilityStore.view(readReferenceSettings()) }); return; }
      if (req.method !== 'PUT') { res.statusCode = 405; res.setHeader('allow', 'GET, PUT'); res.end(); return; }
      const parsed = await readJson(req); if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try { capabilityStore.write(parsed.value); sendJson(res, 200, { ok: true, saved: true, capabilities: capabilityStore.view(readReferenceSettings()) }); }
      catch (error) { sendJson(res, 400, { ok: false, saved: false, error: String(error?.message || error), code: error?.code || 'E_CAPABILITY_SETTINGS', capabilities: capabilityStore.view(readReferenceSettings()) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-settings',
    handler: async (req, res) => {
      if (req.method === 'GET') { sendJson(res, 200, snapshot()); return; }
      if (req.method !== 'PUT') {
        res.statusCode = 405; res.setHeader('allow', 'GET, PUT'); res.end(); return;
      }
      const parsed = await readJson(req);
      if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try {
        store.write(parsed.value);
        sendJson(res, 200, { ok: true, saved: true, ...snapshot() });
      } catch (error) {
        sendJson(res, 400, { ok: false, saved: false, error: String(error?.message || error), code: error?.code || 'E_SETTINGS', ...snapshot() });
      }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-status',
    handler: async (req, res) => {
      if (req.method !== 'GET') {
        res.statusCode = 405; res.setHeader('allow', 'GET'); res.end(); return;
      }
      sendJson(res, 200, library.status({ initialize: false }));
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-items',
    handler: async (req, res) => {
      if (req.method !== 'GET') { res.statusCode = 405; res.setHeader('allow', 'GET'); res.end(); return; }
    try { sendJson(res, 200, { ...library.listReferences(), starterItems: library.listStarterReferences().items }); }
      catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-image',
    handler: async (req, res) => {
      if (req.method !== 'GET') { res.statusCode = 405; res.setHeader('allow', 'GET'); res.end(); return; }
      try {
        const image = library.getReferenceImage(new URL(req.url, 'http://localhost').searchParams.get('id') || '');
        res.statusCode = 200;
        res.setHeader('content-type', image.mediaType);
        res.setHeader('content-length', String(image.bytes.length));
        res.setHeader('cache-control', 'private, no-store');
        res.setHeader('x-content-type-options', 'nosniff');
        res.end(image.bytes);
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({ kind: 'exact', path: '/petitmaker-design/api/reference-aspect-definitions', handler: async (req, res) => {
    if (!['GET', 'POST'].includes(req.method)) { res.statusCode = 405; res.setHeader('allow', 'GET, POST'); res.end(); return; }
    try { if (req.method === 'GET') { sendJson(res, 200, { ok: true, definitions: library.listAspectDefinitions() }); return; } const parsed = await readJson(req); if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; } const value = parsed.value || {}; const out = library.manageAspectDefinition(value); sendJson(res, 200, { ...out, definitions: library.listAspectDefinitions() }); } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_ASPECT', error: String(error?.message || error) }); }
  } }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-update',
    handler: async (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'POST'); res.end(); return; }
      const parsed = await readJson(req);
      if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try {
        const { id, ...patch } = parsed.value || {};
        sendJson(res, 200, library.updateReference(id, patch));
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-delete',
    handler: async (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'POST'); res.end(); return; }
      const parsed = await readJson(req);
      if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try {
        const { id, confirmId } = parsed.value || {};
        sendJson(res, 200, library.deleteReference(id, { confirmId }));
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-feedback',
    handler: async (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'POST'); res.end(); return; }
      const parsed = await readJson(req);
      if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try {
        const { id, verdict, reason, projectId } = parsed.value || {};
        sendJson(res, 200, library.setReferenceFeedback(id, { verdict, reason, projectId }));
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-approval',
    handler: async (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'POST'); res.end(); return; }
      const parsed = await readJson(req);
      if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try { const { id, mode, aspects } = parsed.value || {}; sendJson(res, 200, library.setReferenceApproval(id, { mode, aspects })); }
      catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-events',
    handler: async (req, res) => {
      if (req.method !== 'GET') { res.statusCode = 405; res.setHeader('allow', 'GET'); res.end(); return; }
      try {
        if (!library.store.read().allowReferenceLibrary) { sendJson(res, 403, { ok: false, code: 'E_REFERENCE_DISABLED', error: '参考库未开启。' }); return; }
        const query = new URL(req.url, 'http://localhost').searchParams;
        const id = /^(work|ur)-[a-f0-9]{16}$/.test(String(query.get('id') || '')) ? query.get('id') : null;
        sendJson(res, 200, { ok: true, events: library.readReferenceEvents({ id, limit: Number(query.get('limit')) || 100 }) });
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-suggestions',
    handler: async (req, res) => {
      if (req.method !== 'GET') { res.statusCode = 405; res.setHeader('allow', 'GET'); res.end(); return; }
      try {
        if (!library.store.read().allowReferenceLibrary) { sendJson(res, 403, { ok: false, code: 'E_REFERENCE_DISABLED', error: '参考库未开启。' }); return; }
        const id = new URL(req.url, 'http://localhost').searchParams.get('id') || '';
        sendJson(res, 200, library.suggestReferenceAspects(id));
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE_SUGGESTIONS', error: String(error?.message || error) }); }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/reference-crop',
    handler: async (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.setHeader('allow', 'POST'); res.end(); return; }
      const parsed = await readJson(req);
      if (parsed.error) { sendJson(res, parsed.status, { ok: false, error: parsed.error }); return; }
      try {
        const { id, aspect, x1, y1, x2, y2, statement } = parsed.value || {};
        sendJson(res, 200, library.saveApprovedCrop(id, { aspect, x1, y1, x2, y2, statement }));
      } catch (error) { sendJson(res, errorStatus(error?.code), { ok: false, code: error?.code || 'E_REFERENCE_CROP', error: String(error?.message || error) }); }
    },
  }));
  return () => { for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* unload best effort */ } } };
}
