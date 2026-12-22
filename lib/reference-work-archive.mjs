/**
 * Archive an explicitly accepted work as local reference material.
 *
 * Only structured, user-visible design records are written here. No hidden
 * reasoning, absolute project paths, API configuration or map internals are
 * copied. Every image/save copy is verified against the hash already recorded
 * by the workflow before it can become visible in works/.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REFERENCE_WORK_SCHEMA_VERSION = 1;
export const REFERENCE_WORK_KIND = 'accepted-work';

function sha256Buffer(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function readVerified(file, expectedSha, label) {
  if (typeof file !== 'string' || !file) throw new Error(`accepted work is missing ${label} path`);
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (error) { throw new Error(`${label} cannot be read: ${error?.message || error}`); }
  if (sha256Buffer(bytes) !== expectedSha) throw new Error(`${label} hash does not match the accepted final candidate`);
  return bytes;
}
function writeBuffer(file, bytes) { fs.writeFileSync(file, bytes, { flag: 'wx' }); }
function writeText(file, text) { fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' }); }
function safeText(value) { return typeof value === 'string' ? value : ''; }
function list(value) { return Array.isArray(value) ? value.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []; }
function nowString(clock) { return clock().toISOString(); }

/** Stable work id: same project and final save candidate => same directory. */
export function referenceWorkId(projectId, saveHash) {
  return 'work-' + crypto.createHash('sha256').update(`${projectId}\0${saveHash}`).digest('hex').slice(0, 16);
}

/** Whitelist visible design text; deliberately drop model/hidden/internal evidence paths. */
export function visibleDesignRecord(state) {
  const c = state.concept || {};
  const p = state.plan || {};
  const zones = Array.isArray(c.zones) ? c.zones : [];
  return {
    theme: safeText(state.theme), style: safeText(state.style), userBrief: safeText(state.extra),
    concept: state.concept ? {
      title: safeText(c.title), theme: safeText(c.theme), style: safeText(c.style), notes: safeText(c.notes),
      approved: c.approved === true, zones: zones.map((z) => ({
        id: z.id, name: z.name, theme: z.theme, role: z.role, bounds: z.bounds, color: z.color,
        style: z.style, palette: z.palette, materials: z.materials, keyElements: z.keyElements, density: z.density, motifs: z.motifs,
      })),
      routes: c.routes || [], nodes: c.nodes || [],
    } : null,
    plan: state.plan ? {
      title: safeText(p.title), theme: safeText(p.theme), style: safeText(p.style),
      tileZones: p.tileZones || {}, tileBriefs: p.tileBriefs || {}, terrainGoals: p.terrainGoals || {},
      routes: p.routes || [], focal: p.focal || [], requirements: p.requirements || [],
    } : null,
    outcome: {
      saveHash: state.final.saveHash,
      preflightVersion: state.final.preflightVersion || null,
      areaAudit: state.final.areaAudit || null,
      acceptedAt: state.userReview?.at || null,
      userFeedback: safeText(state.userReview?.notes),
    },
  };
}

/**
 * Compact retrieval card, not a copy of the full design record. The card is a
 * deterministic extract from visible approved fields (no extra model call).
 * The rich design.json stays cold on disk for evidence/on-demand inspection.
 */
export const REFERENCE_CARD_MAX_CHARS = 650;
function cleanInline(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
function clipText(value, max) {
  const chars = [...cleanInline(value)];
  if (chars.length <= max) return chars.join('');
  const cut = chars.slice(0, max - 1).join('');
  const boundary = Math.max(...['。', '；', '！', '？', '，', '、', '：', ';', ',', '.', ' '].map((p) => cut.lastIndexOf(p)));
  return (boundary >= Math.floor(max * 0.55) ? cut.slice(0, boundary + 1) : cut).trim() + '…';
}
function leadingSentences(value, max) {
  const text = cleanInline(value);
  if ([...text].length <= max) return text;
  const pieces = text.match(/[^。！？；!?;]+[。！？；!?;]?/g) || [text];
  let out = '';
  for (const piece of pieces) {
    if ([...out + piece].length > max) break;
    out += piece;
  }
  // If only a very short opening sentence fits, a clipped first max chars is
  // more informative than dropping the substance of the next sentence.
  return [...out.trim()].length >= Math.floor(max * 0.55) ? out.trim() : clipText(text, max);
}
function clipCard(text, max) {
  const chars = [...text];
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join('').trimEnd();
  return cut + '…';
}
export function buildReferenceCard({ manifest = {}, design = {} }) {
  const c = design.concept || {};
  const title = clipText(manifest.title || c.title || design.theme || '已验收设计', 50);
  const theme = clipText(design.theme || manifest.theme || '未填写', 30);
  const style = clipText(design.style || manifest.style || '未填写', 50);
  const lines = [`# ${title} · 核心参考卡`, '', `主题：${theme}｜风格：${style}`];
  const gist = leadingSentences(c.notes || c.style || '', 150);
  if (gist) lines.push(`核心思路：${gist}`);
  const zones = Array.isArray(c.zones) ? c.zones.slice(0, 5) : [];
  if (zones.length) {
    lines.push('', '关键分区：');
    for (const z of zones) {
      const name = clipText(z.name || z.id || '未命名分区', 16);
      const role = clipText(z.role || z.theme || z.style || '', 32);
      lines.push(`- ${name}${role ? '：' + role : ''}`);
    }
  }
  const feedback = clipText(design.outcome?.userFeedback || '', 60);
  if (feedback) lines.push('', `用户认可：${feedback}`);
  return clipCard(lines.join('\n'), REFERENCE_CARD_MAX_CHARS);
}

/** Concise design-notes.md; full structured fields remain cold in design.json. */
export function renderDesignNotes({ manifest, design }) {
  const card = buildReferenceCard({ manifest, design });
  return `${card}\n\n> 核心检索卡（最多650字符）；配色、材质、完整总平与逐块记录保存在 design.json，仅在明确需要细节时查阅。\n`;
}

/**
 * @param {{state:any, libraryRoot:string, usedReferences?:any[], clock?:()=>Date}} input
 */
export function archiveAcceptedWork({ state, libraryRoot, usedReferences = [], clock = () => new Date() }) {
  if (!state || state.userReview?.accepted !== true) throw new Error('only an explicitly accepted work may be archived');
  if (!state.finalized || !state.final || !state.review) throw new Error('the accepted work must be finalized with its final evidence');
  if (state.userReview.saveHash !== state.final.saveHash || state.review.saveHash !== state.final.saveHash || state.finalized.saveHash !== state.final.saveHash) throw new Error('acceptance, finalization, review and final save hashes do not match');
  const saveBytes = readVerified(state.final.savePath, state.final.saveHash, 'final save');
  const previewBytes = readVerified(state.review.shotPath, state.review.shotSha256, 'real 3D preview');
  if (!state.review.areaAuditPreviewPath || !state.review.areaAuditPreviewSha256) throw new Error('the accepted work is missing its exact area-audit preview');
  const auditBytes = readVerified(state.review.areaAuditPreviewPath, state.review.areaAuditPreviewSha256, 'area-audit preview');
  let conceptBytes = null;
  if (state.concept?.approved && typeof state.concept.imagePath === 'string') { try { conceptBytes = fs.readFileSync(state.concept.imagePath); } catch { conceptBytes = null; } }
  const workId = referenceWorkId(state.id, state.final.saveHash);
  const worksDir = path.join(libraryRoot, 'works');
  fs.mkdirSync(worksDir, { recursive: true });
  const finalDir = path.join(worksDir, workId);
  const manifestFile = path.join(finalDir, 'manifest.json');
  if (fs.existsSync(finalDir)) {
    let existing = null;
    try { existing = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { existing = null; }
    if (!existing || existing.kind !== REFERENCE_WORK_KIND || existing.workId !== workId || existing.projectId !== state.id || existing.saveHash !== state.final.saveHash) {
      throw new Error(`work archive ${workId} already exists with unexpected content; refusing to overwrite it`);
    }
    return { ok: true, deduplicated: true, workId, manifestPath: manifestFile, manifest: existing };
  }
  const design = visibleDesignRecord(state);
  const designBytes = Buffer.from(JSON.stringify(design, null, 2) + '\n', 'utf8');
  const archivedAt = nowString(clock);
  const usedRefs = usedReferences.map((ref) => ({ kind: ref.kind, id: ref.id, ...(ref.title ? { title: ref.title } : {}), ...(ref.sha256 ? { sha256: ref.sha256 } : {}), ...(ref.workId ? { workId: ref.workId } : {}) }));
  const manifest = {
    schemaVersion: REFERENCE_WORK_SCHEMA_VERSION, kind: REFERENCE_WORK_KIND, workId, projectId: state.id,
    title: safeText(state.concept?.title || state.plan?.title || state.theme || state.id),
    theme: safeText(state.theme || state.concept?.theme), style: safeText(state.style || state.concept?.style),
    saveHash: state.final.saveHash, finalizedAt: state.finalized.finalizedAt || null,
    acceptedAt: state.userReview.at || null, archivedAt, archivedBy: 'explicit-user-acceptance',
    outcome: { areaAudit: state.final.areaAudit || null, preflightVersion: state.final.preflightVersion || null },
    artifacts: {
      preview3d: { file: 'preview-3d.png', sha256: state.review.shotSha256, bytes: previewBytes.length },
      areaAudit: { file: 'area-audit.png', sha256: state.review.areaAuditPreviewSha256, bytes: auditBytes.length },
      finalSave: { file: 'final-save.json', sha256: state.final.saveHash, bytes: saveBytes.length },
      design: { file: 'design.json', sha256: sha256Buffer(designBytes), bytes: designBytes.length },
      ...(conceptBytes ? { concept: { file: 'concept.png', sha256: sha256Buffer(conceptBytes), bytes: conceptBytes.length } } : {}),
    },
    usedReferences: usedRefs,
    notes: 'Visible approved design records only; no hidden reasoning, absolute local paths or API configuration.',
    // Refs are private-by-default. A newly accepted work is archived but is
    // excluded from retrieval until the user reviews it and explicitly
    // restores it in the reference-library management panel.
    overrides: { hidden: true, updatedAt: archivedAt },
  };
  manifest.referenceCard = buildReferenceCard({ manifest, design });
  manifest.referenceCardVersion = 1;
  manifest.referenceCardChars = [...manifest.referenceCard].length;
  const notes = renderDesignNotes({ manifest, design });
  manifest.artifacts.designNotes = { file: 'design-notes.md', sha256: sha256Buffer(Buffer.from(notes, 'utf8')), bytes: Buffer.byteLength(notes, 'utf8') };
  const staging = path.join(worksDir, `.staging-${workId}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(staging);
  try {
    writeBuffer(path.join(staging, 'final-save.json'), saveBytes);
    writeBuffer(path.join(staging, 'preview-3d.png'), previewBytes);
    writeBuffer(path.join(staging, 'area-audit.png'), auditBytes);
    if (conceptBytes) writeBuffer(path.join(staging, 'concept.png'), conceptBytes);
    writeBuffer(path.join(staging, 'design.json'), designBytes);
    writeText(path.join(staging, 'design-notes.md'), notes);
    writeText(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    // Manifest is written inside staging too; directory rename publishes all
    // files as one unit on the same volume.
    fs.renameSync(staging, finalDir);
    return { ok: true, deduplicated: false, workId, manifestPath: manifestFile, manifest };
  } catch (error) {
    try { if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true }); } catch { /* own staging only */ }
    throw error;
  }
}
