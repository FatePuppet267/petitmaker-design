/** Periodic maintenance reminder. Computes a candidate preview and throttles prompts; never deletes/moves files by itself. */
import fs from 'node:fs';
import path from 'node:path';
import { planStorageCleanup } from './storage-inventory.mjs';
const WEEK = 7 * 24 * 60 * 60 * 1000;
function stateFile(dataDir) { return path.join(path.resolve(dataDir), 'maintenance-state.json'); }
function readState(dataDir) { try { const s = JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8')); return s?.schemaVersion === 1 ? s : { schemaVersion: 1, lastAskedAt: null }; } catch { return { schemaVersion: 1, lastAskedAt: null }; } }

/** Low-level harnesses omit capabilityStore; every real plugin route passes the store. */
export function fileLifecycleAccess(capabilityStore) {
  if (!capabilityStore || typeof capabilityStore.fileLifecycleAccess !== 'function') return { ok: true, level: 'legacy-unharnessed' };
  try { const access = capabilityStore.fileLifecycleAccess(); if (!access?.ok) return { ok: false, code: access?.code || 'E_FILE_LIFECYCLE_DISABLED', error: access?.error || '文件维护能力已关闭。' }; return access; }
  catch (error) { return { ok: false, code: error?.code || 'E_CAPABILITY_READ', error: '文件维护设置不可读，已按关闭处理；已有回收站未被改动。' }; }
}
export function assertFileLifecycleAccess(capabilityStore, action = '本地文件维护操作') {
  const access = fileLifecycleAccess(capabilityStore);
  if (!access.ok) throw Object.assign(new Error(`${action}被“本地文件维护与回收站”能力门禁拒绝：${access.error}`), { code: access.code || 'E_FILE_LIFECYCLE_DISABLED' });
  return access;
}

export function maintenanceReminder({ dataDir, referenceRoot = null, now = new Date(), intervalMs = WEEK, capabilityStore = null } = {}) {
  if (!dataDir) throw Object.assign(new Error('dataDir is required'), { code: 'E_STORAGE_ARGUMENT' });
  const access = fileLifecycleAccess(capabilityStore);
  if (!access.ok) return { ok: true, enabled: false, readOnly: true, deleted: 0, moved: 0, due: false, throttled: false, lastAskedAt: null, nextEligibleAt: null, candidateFiles: 0, candidateBytes: 0, batches: [], browser: null, preview: [], note: '文件维护能力已关闭：不扫描缓存/暂存、不写提醒节流；已有回收站仍可在回收站区域校验恢复。' };
  const at = now instanceof Date ? now : new Date(now); if (Number.isNaN(at.getTime())) throw Object.assign(new Error('invalid now'), { code: 'E_STORAGE_ARGUMENT' });
  const plan = planStorageCleanup({ dataDir, referenceRoot }); const state = readState(dataDir); const last = state.lastAskedAt ? new Date(state.lastAskedAt).getTime() : 0; const elapsed = last ? at.getTime() - last : Infinity; const due = plan.candidates.length > 0 && elapsed >= intervalMs;
  return { ok: true, enabled: true, readOnly: true, deleted: 0, moved: 0, due, throttled: plan.candidates.length > 0 && !due, lastAskedAt: state.lastAskedAt || null, nextEligibleAt: last && plan.candidates.length ? new Date(last + intervalMs).toISOString() : null, candidateFiles: plan.candidates.length, candidateBytes: plan.totalCandidateBytes, batches: plan.batches, browser: plan.browser, preview: plan.candidates.slice(0, 30).map((x) => ({ relativePath: x.relativePath, bytes: x.bytes, cls: x.cls, requiresConfirmation: x.requiresConfirmation })), note: '到期只提示用户查看候选，不自动隔离或永久删除。用户未回答不算同意；标为 requiresConfirmation 的缓存尤其需要明确确认。' };
}
/** Call only when the prompt was actually shown to the user. Merely reading status never advances the throttle. */
export function recordMaintenancePrompt({ dataDir, now = new Date(), capabilityStore = null } = {}) {
  if (!dataDir) throw Object.assign(new Error('dataDir is required'), { code: 'E_STORAGE_ARGUMENT' });
  assertFileLifecycleAccess(capabilityStore, '记录文件维护提醒');
  const at = now instanceof Date ? now : new Date(now); if (Number.isNaN(at.getTime())) throw Object.assign(new Error('invalid now'), { code: 'E_STORAGE_ARGUMENT' }); const file = stateFile(dataDir), state = readState(dataDir); state.lastAskedAt = at.toISOString(); fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp-' + process.pid + '-' + Date.now(); fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' }); try { fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } return { ok: true, recordedAt: state.lastAskedAt, deleted: 0, moved: 0 };
}
