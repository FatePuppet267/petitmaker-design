/**
 * v0.2 work-session layer: a visible local map library, explicit start-of-work
 * choices, and a separate end-of-work save decision.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkflowEngine, sha256FileForPlugin, ensureProjectLifecycleWritable } from './workflow-engine.mjs';
import { MapLibrary } from './map-library.mjs';
import { baseFromInput } from '../engine/kit.mjs';
import { AreaSelectionStore } from './area-selection.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BLANK_HEXIA = path.join(HERE, '..', 'engine', 'data', 'blank-hexia.json');
const EDIT_LEVELS = ['advise_only', 'stage_confirm', 'scoped_auto'];
const SAVE_MODES = ['explicit_final', 'never'];

export const NEW_MAP_CHOICES = [
  {
    id: 'blank-hexia',
    name: '禾夏 · 平地空图',
    description: '官网“从平地开始”的官方存档：普通陆地平整，只保留不可动地标和地标占地的基底地形。',
  },
  { id: 'original-hexia', name: '禾夏 · 原有地形', description: '保留禾夏原始山海地貌的空设计底图。' },
  { id: 'original-tafa', name: '塔法 · 原有地形', description: '保留塔法原始地貌的空设计底图。' },
];

function tileCountFor(width, height, tileSize) {
  return Math.ceil(width / tileSize) * Math.ceil(height / tileSize);
}

function shapeOf(base) {
  return {
    width: base.width,
    height: base.height,
    fullArea: `0,0-${base.width - 1},${base.height - 1}`,
    tileCountAt32: tileCountFor(base.width, base.height, 32),
  };
}

function shapeOfChoice(choice) {
  try {
    const { base } = baseFromInput(choice.id === 'blank-hexia' ? { basePath: BLANK_HEXIA } : { mapId: choice.id.replace(/^original-/, '') });
    return shapeOf(base);
  } catch {
    return {};
  }
}

function areaSourceKey(choice, args = {}) {
  if (choice === 'library') return `library:${args.mapId || ''}`;
  if (choice === 'new') return `new:${args.newMapId || ''}`;
  if (choice === 'import') return `import:${path.resolve(String(args.filePath || ''))}`;
  return '';
}

export class LibraryWorkflow {
  constructor({ dataDir, libraryDir }) {
    this.dataDir = path.resolve(dataDir);
    this.libraryDir = path.resolve(libraryDir);
    this.engine = new WorkflowEngine(this.dataDir);
    this.library = new MapLibrary(this.libraryDir);
    this.selections = new AreaSelectionStore(this.dataDir);
  }

  /**
   * Ask the DSH Client half to show a drawable 2D map for this session.
   * No project is created and no area is chosen until the user confirms in the UI.
   */
  requestArea(sessionId, args = {}) {
    if (!sessionId) throw new Error('pm_request_area 必须在一个活动会话中调用。');
    if (args.purpose === 'revision') {
      const state = this.engine.load(args.projectId || null);
      if (!state.tiles?.some((t) => t.status === 'ok')) throw new Error('只有已经施工过图块的项目才能打开修订选区。');
      if (!state.workBase) throw new Error('项目缺少当前施工底图，不能打开修订选区。');
      const okTiles = state.tiles.filter((t) => t.status === 'ok');
      const boundsText = (t) => `${t.x1},${t.y1}-${t.x2},${t.y2}`;
      const last = Array.isArray(state.revisionHistory) && state.revisionHistory.length ? state.revisionHistory[state.revisionHistory.length - 1].revisedTileId : null;
      const focusTile = last ? state.tiles.find((t) => t.id === last) : null;
      const allowed = focusTile || { x1: Math.min(...okTiles.map((t) => t.x1)), y1: Math.min(...okTiles.map((t) => t.y1)), x2: Math.max(...okTiles.map((t) => t.x2)), y2: Math.max(...okTiles.map((t) => t.y2)) };
      const pad = Number(state.tileSize) || 16;
      const viewport = { x1: Math.max(0, allowed.x1 - pad), y1: Math.max(0, allowed.y1 - pad), x2: Math.min(state.workBase.width - 1, allowed.x2 + pad), y2: Math.min(state.workBase.height - 1, allowed.y2 + pad) };
      const allowedArea = boundsText(allowed), lastModifiedArea = focusTile ? boundsText(focusTile) : null;
      const record = this.selections.create(sessionId, { base: state.workBase, viewport, allowedArea, lastModifiedArea, tileSize: state.tileSize || 16, choice: 'revision', sourceKey: `revision:${state.id}`, name: `${state.plan?.title || state.concept?.title || state.theme || state.id} · 修订`, purpose: 'revision', projectId: state.id });
      return { ok: true, purpose: 'revision', projectId: state.id, selectionId: record.id, pending: true, map: { name: record.name, width: record.width, height: record.height, originX: record.originX, originY: record.originY, sourceWidth: record.sourceWidth, sourceHeight: record.sourceHeight, allowedArea, lastModifiedArea }, tileSizes: record.tileSizes, instruction: `修订选区地图已打开，底图为当前修改后的地图，视图只显示合法修订范围+周围${pad}格缓冲；合法范围 ${allowedArea}${lastModifiedArea ? `，上次修改范围 ${lastModifiedArea}（已高亮）` : ''}。请让用户只在这个已放大的局部内框选；不得调用 pm_start_work 或新建 projectId。确认后调用 pm_status({action:\"revision_plan\",projectId,selectionId})。` };
    }
    const choice = args.choice;
    if (!['new', 'library', 'import'].includes(choice)) {
      throw new Error('pm_request_area requires choice "new", "library", or "import". Ask the user for the map source first.');
    }
    let base;
    let name;
    if (choice === 'new') {
      if (!args.newMapId) throw new Error(`choice "new" requires newMapId. Choose one of: ${NEW_MAP_CHOICES.map((item) => item.id).join(', ')}`);
      const selected = NEW_MAP_CHOICES.find((item) => item.id === args.newMapId);
      if (!selected) throw new Error(`Unknown newMapId "${args.newMapId}".`);
      base = baseFromInput(selected.id === 'blank-hexia' ? { basePath: BLANK_HEXIA } : { mapId: selected.id.replace(/^original-/, '') }).base;
      name = selected.name;
    } else if (choice === 'library') {
      if (!args.mapId) throw new Error('choice "library" requires mapId from pm_library_list maps.');
      const selected = this.library.read(args.mapId);
      base = baseFromInput({ basePath: selected.path }).base;
      name = selected.entry.name;
    } else {
      if (!args.filePath) throw new Error('choice "import" requires filePath to an official .json save.');
      const file = path.resolve(String(args.filePath));
      if (!fs.existsSync(file)) throw new Error(`找不到要导入的存档：${file}`);
      base = baseFromInput({ basePath: file }).base;
      name = args.name || path.basename(file, path.extname(file));
    }
    const record = this.selections.create(sessionId, { base, choice, sourceKey: areaSourceKey(choice, args), name });
    return {
      ok: true,
      selectionId: record.id,
      pending: true,
      map: { name: record.name, width: record.width, height: record.height, fullArea: record.fullArea },
      tileSizes: record.tileSizes,
      instruction: 'The interactive 2D map is now shown in the conversation composer dock. Tell the user briefly to drag a rectangle on the map, choose a per-tile edge cap and press 确认选区. Actual cut lines are adapted later from the placeable surface. Do not call pm_start_work or ask the user to type coordinates. Wait for their next message after they confirm; it will contain this selectionId.',
    };
  }

  overview() {
    const { maps, warnings } = this.library.list();
    const drafts = this.engine.drafts();
    const mapsWithShape = maps.map((map) => {
      try {
        const { path: filePath } = this.library.read(map.id);
        return { ...map, ...shapeOf(baseFromInput({ basePath: filePath }).base) };
      } catch (error) {
        return { ...map, shapeError: String(error?.message || error).slice(0, 200) };
      }
    });
    return {
      ok: true,
      libraryDir: this.library.dir,
      maps: mapsWithShape,
      newMapChoices: NEW_MAP_CHOICES.map(({ id, name, description }) => ({ id, name, description, ...shapeOfChoice({ id }) })),
      drafts,
      warnings,
      instruction: 'Call this after the user has agreed to start, not during open-ended design discussion. Use maps/newMapChoices/drafts to let them choose a source. For the design range, call pm_request_area (choice plus newMapId/mapId/filePath) so the user can drag a rectangle and choose the per-tile size cap (tileSize) on a rendered 2D map; do not ask them to type coordinates. When their confirmation message arrives with a selectionId, pass that selectionId to pm_start_work along with the agreed theme/style/extra. New projects adapt cut lines from placeable same-surface regions while respecting that cap. Then call pm_propose_concept before any plan/catalog/tile work: show the rendered concept image, let the user confirm or request changes, and only call pm_approve_concept after explicit approval. A whole map can be large: maps include width, height, fullArea and tileCountAt32; never silently choose the whole map.',
    };
  }

  async startWork(args = {}) {
    const choice = args.choice;
    if (!choice) throw new Error('pm_start_work requires choice: "library", "new", "import", or "resume".');
    if (choice === 'resume') {
      const projectId = args.projectId || this.engine.activeId();
      if (!projectId) throw new Error('没有可恢复的未完成草稿。请从 pm_library_list 的 maps 或 newMapChoices 中选一个开始。');
      const status = this.engine.activate(projectId);
      return { ok: true, resumed: true, ...status };
    }
    let effectiveArea = args.area;
    let effectiveTileSize = args.tileSize;
    let selection = null;
    if (args.selectionId) {
      if (!args.sessionId) throw new Error('selectionId can only be used from the conversation that opened the 2D picker.');
        selection = this.selections.get(args.sessionId, args.selectionId);
        if (!selection) throw new Error('这次 2D 选区请求不存在、已过期或属于另一个会话；请让 Agent 重新调用 pm_request_area。');
        if (selection.purpose === 'revision') throw new Error('这是同项目修订选区，不能交给 pm_start_work 开新任务；请用 pm_status({action:"revision_plan", projectId, selectionId})。');
      if (!selection.area || !selection.tileSize) throw new Error('用户还没有在 2D 地图上确认选区，稍候再试。');
      if (selection.sourceKey !== areaSourceKey(choice, args)) throw new Error('这个选区来自另一张地图/来源；地图来源变化后请重新调用 pm_request_area 让用户选择范围。');
      effectiveArea = selection.area;
      effectiveTileSize = selection.tileSize;
    } else {
      if (args.area === undefined || args.area === null || (typeof args.area === 'string' && !args.area.trim())) {
        throw new Error('pm_start_work requires the user-chosen area for library/new/import. Use pm_request_area to let the user draw it in the 2D map, then pass its selectionId; or accept typed coordinates only when the user explicitly gives them. Do not silently default to the whole map.');
      }
      if (args.tileSize === undefined || args.tileSize === null || args.tileSize === '') {
        throw new Error('pm_start_work requires the user-chosen tileSize cap for library/new/import. Ask the user for the per-tile size cap (32 is recommended; 16 yields more, smaller tiles) and call again.');
      }
    }
    if (!EDIT_LEVELS.includes(args.editLevel)) throw new Error('pm_start_work requires the user\'s explicit editLevel: "advise_only" (只给建议不改), "stage_confirm" (每个阶段确认), or "scoped_auto" (仅按已批准范围自动修改). Ask the user before creating the task; do not silently choose an autonomous default.');
    if (!SAVE_MODES.includes(args.saveMode)) throw new Error('pm_start_work requires the user\'s explicit saveMode: "explicit_final" (完成成图后由用户最终验收再明确选择是否保存) or "never" (只看成图、不写地图库). Ask the user; do not choose a save policy for them.');
    const common = {
      area: effectiveArea,
      tileSize: effectiveTileSize,
      theme: args.theme,
      style: args.style,
      extra: args.extra,
      projectId: args.projectId,
      layoutMode: args.layoutMode,
      editAuthorization: {
        editLevel: args.editLevel, saveMode: args.saveMode, grantedAt: new Date().toISOString(), grantedBy: 'user-recorded',
        note: typeof args.authorizationNote === 'string' ? args.authorizationNote.trim() : '',
      },
    };
    let openArgs;
    let libraryMeta;
    let importedEntry = null;
    if (choice === 'library') {
      if (!args.mapId) throw new Error('choice "library" requires mapId from pm_library_list maps.');
      const selected = this.library.read(args.mapId);
      openArgs = { ...common, basePath: selected.path };
      libraryMeta = { kind: 'library', entryId: selected.entry.id, name: selected.entry.name, sourceHash: selected.entry.hash };
    } else if (choice === 'import') {
      if (!args.filePath) throw new Error('choice "import" requires filePath to an official .json save.');
      importedEntry = this.library.importFile(args.filePath, args.name || null, args.description || '');
      const selected = this.library.read(importedEntry.id);
      openArgs = { ...common, basePath: selected.path };
      libraryMeta = { kind: 'library', entryId: importedEntry.id, name: importedEntry.name, sourceHash: importedEntry.hash };
    } else if (choice === 'new') {
      if (!args.newMapId) throw new Error(`choice "new" requires newMapId. Choose one of: ${NEW_MAP_CHOICES.map((item) => item.id).join(', ')}`);
      const selected = NEW_MAP_CHOICES.find((item) => item.id === args.newMapId);
      if (!selected) throw new Error(`Unknown newMapId "${args.newMapId}". Choose one of: ${NEW_MAP_CHOICES.map((item) => item.id).join(', ')}`);
      if (selected.id === 'blank-hexia') {
        openArgs = { ...common, basePath: BLANK_HEXIA };
        libraryMeta = { kind: 'new', name: selected.name, entryId: null, sourceHash: null, newMapId: selected.id };
      } else if (selected.id === 'original-hexia') {
        openArgs = { ...common, mapId: 'hexia' };
        libraryMeta = { kind: 'new', name: selected.name, entryId: null, sourceHash: null, newMapId: selected.id };
      } else if (selected.id === 'original-tafa') {
        openArgs = { ...common, mapId: 'tafa' };
        libraryMeta = { kind: 'new', name: selected.name, entryId: null, sourceHash: null, newMapId: selected.id };
      } else {
        throw new Error('Unsupported new map choice: ' + selected.id);
      }
    } else {
      throw new Error('Unknown choice. Use "library", "new", "import", or "resume".');
    }
    const opened = this.engine.open(openArgs);
    const state = this.engine.load(opened.projectId);
    state.library = libraryMeta;
    state.libraryDecision = null;
    if (choice !== 'resume' && ['guided','assisted','delegated'].includes(args.autonomyLevel)) state.creationAutonomy = { level: args.autonomyLevel, source: args.autonomySource === 'explicit_user_grant' ? 'explicit_user_grant' : 'setting', recordedAt: new Date().toISOString() };
    if (choice !== 'resume' && typeof args.terrainEditingAllowed === 'boolean') state.terrainEditingAllowed = args.terrainEditingAllowed;
    if (choice !== 'resume' && args.terrainEditingAllowed === false) state.terrain = false;
    if (choice === 'new') {
      const selected = NEW_MAP_CHOICES.find((item) => item.id === args.newMapId);
      if (selected) state.base.label = selected.name;
    }
    this.engine.save(state);
    if (selection) this.selections.remove(args.sessionId, selection.id);
    const status = this.engine.status(state.id);
    return { ok: true, importedEntry, ...status, ...(state.creationAutonomy ? { creationAutonomy: state.creationAutonomy } : {}), ...(typeof state.terrainEditingAllowed === 'boolean' ? { terrainEditingAllowed: state.terrainEditingAllowed } : {}), libraryDir: this.library.dir };
  }

  /** The user-facing end decision. It is the only operation that writes the library file. */
  saveWork(args = {}) {
    const decision = args.decision;
    if (!['overwrite', 'save_as', 'discard'].includes(decision)) throw new Error('pm_save_work requires decision: "overwrite", "save_as", or "discard".');
    const state = this.engine.load(args.projectId || null);
    ensureProjectLifecycleWritable(state, 'pm_save_work');
    if (state.authorization?.saveMode === 'never' && decision !== 'discard') {
      const error = new Error('当前项目的保存授权是 saveMode:"never"（只看成图、不写地图库）；pm_save_work 的 overwrite/save_as 被禁止。不要写库；除非用户之后明确用 pm_edit_authorization 重新授权保存策略。');
      error.code = 'E_SAVE_MODE_NEVER';
      throw error;
    }
    if (state.phase === 'closed') throw new Error('这个工作会话已经结束。调用 pm_library_list 开始新任务。');
    if (!state.finalized) throw new Error('还没有完成设计并通过最终评审；先依次完成 pm_final_check、pm_preview_3d、pm_record_review、pm_finalize。');
    if (!state.userReview || state.userReview.saveHash !== state.final.saveHash) {
      throw new Error('还没有记录用户对成图的确认。先把真实 3D 截图直接展示给用户；用户明确接受后才调用 pm_record_user_review({accepted:true,notes:"..."})，再询问保存方式。');
    }
    if (state.userReview.accepted !== true) throw new Error('用户要求继续修改成图，不能用 pm_save_work 保存这个被拒绝的版本。');
    if (!fs.existsSync(state.final.savePath) || sha256FileForPlugin(state.final.savePath) !== state.final.saveHash) {
      throw new Error('最终候选文件丢失或已被改动，请重新运行 pm_final_check。');
    }
    const bytes = fs.readFileSync(state.final.savePath);
    let savedEntry = null;
    let libraryDecision;
    if (decision === 'overwrite') {
      if (!state.library || !state.library.entryId) throw new Error('这是新地图，还没有可覆盖的地图库条目；请选择 save_as（另存为新地图）或 discard（不保存）。');
      const result = this.library.overwrite(state.library.entryId, bytes, state.library.sourceHash);
      savedEntry = result.entry;
      libraryDecision = { decision, entryId: result.entry.id, name: result.entry.name, hash: result.entry.hash, backupPath: result.backupPath, savedAt: new Date().toISOString() };
    } else if (decision === 'save_as') {
      if (typeof args.name !== 'string' || !args.name.trim()) throw new Error('save_as requires a non-empty name for the new map.');
      savedEntry = this.library.saveAs(args.name, bytes, args.description || '');
      libraryDecision = { decision, entryId: savedEntry.id, name: savedEntry.name, hash: savedEntry.hash, savedAt: new Date().toISOString() };
    } else {
      libraryDecision = { decision: 'discard', savedAt: new Date().toISOString(), note: 'User chose not to save changes to the library.' };
    }
    state.libraryDecision = libraryDecision;
    if (Array.isArray(state.revisionHistory) && state.revisionHistory.length) {
      const latest = state.revisionHistory[state.revisionHistory.length - 1];
      state.libraryDecision.revision = { count: state.revisionHistory.length, revisedTileId: latest.revisedTileId || null, previousSaveHash: latest.previousFinal?.saveHash || null, previousLibraryEntryId: latest.previousLibraryEntryId || null, note: '保存的是重新验收后的修订版本；旧候选与旧报告指针保留在 revisionHistory，不视为沿用旧验收。' };
    }
    state.phase = 'closed';
    state.closedAt = new Date().toISOString();
    this.engine.save(state);
    this.engine.clearActive(state.id);
    return {
      ok: true,
      projectId: state.id,
      decision,
      savedEntry,
      libraryDecision,
      final: state.final,
      review: state.review,
      nextAction: 'Work session closed. Call pm_library_list before starting another task.',
    };
  }
}
