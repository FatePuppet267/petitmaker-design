/**
 * Headless design workflow used by the DSH tools.
 *
 * It ports the pure parts of the 0.9.8 design-kit's big-map flow (plan,
 * per-tile validation, merge, full-map requirements and the official preflight)
 * to plain Node. There is no DOM code here and no browser dependency.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  Core, CATALOG, BY_ID, CATS, CAT_NAMES, RULES, BASELINE,
  CHUNK_SIZE, CHUNK_LOAD_LIMIT, MIN_TERRAIN_CHANGE, BEACH_RULE, BIG_KINDS,
  cloneBase, baseFromInput, preflightSave, buildSaveWithFootprints, MAPS,
} from '../engine/kit.mjs';
import { renderConceptPreview } from './concept-render.mjs';
import { renderAreaAuditPreview } from './area-audit-render.mjs';

const TERRAIN_ACTION_RE = /(削平|削低|削出|削成|抬高|抬成|抬出|垫高|堆高|堆出|堆成|堆山|堆坡|堆台|堆叠|挖出|挖成|挖建|挖筑|挖水池|挖水塘|挖池塘|填平|填高|填低|下沉|下挖|下凹|降低|加高|平整|修整|改造|重塑|调整|切出|切开|开凿|凿出|塑成|塑造|雕出|雕琢|筑成|筑起|造出|做成|做台地|做坡|做水池|做水景|做山|做台|改成|改为|调整为|设置为|开辟|辟出|起坡|筑台)/;
const TERRAIN_ACTION_COMBINATION_RE = /(挖|堆|填|削|抬|凿|切|做|造|筑|垫|塑|雕|辟)[^，。；;|]{0,12}(台地|坡道|坡|山体|山|水池|水塘|池塘|水面|水景|沟|台阶|梯田|平台|平地|地形)/;
const PREFLIGHT_RULE_LABELS = {
  'V-PLACE-TRAIT': '摆放条件不满足（地形/水面/高度/占地等）',
  'V-PLACE-OVERLAP': '与已有物件重叠或间距不合规',
  'V-PLACE-COATED': '铺装/种植叠放不合规',
  'V-PLACE-DOOR': '门阶净空不合规',
  'V-PLACE-MAX': '同类物件数量超限',
  'V-PLACE-BLOCK': '被物件挡住，不能这样改地形',
  'V-ZONE-01': '物件类型不能在当前区域摆放',
  'V-GROUND-LOCK': '地面被固定，不能修改',
  'V-LOCK-01': '地形层被锁定',
  'V-LOCK-02': '物件是锁定物件',
  'V-MTN-01': '山体高度超出限制',
  'V-MTN-02': '山体悬空或缺少支撑',
  'V-MTN-03': '山体缺少下层支撑',
  'V-WTR-01': '水面悬空或缺少支撑',
  'V-WTR-02': '水体没有围合',
  'V-WTR-03': '瀑布相邻高度不一致',
  'V-CUT-01': '切角与其他地形冲突',
  'V-CHUNK-01': '区块载荷超过 10000',
  'V-FARM-01': '农田上的物件不合规',
  'V-FARM-02': '作物必须种在农田上',
  'V-PLANET-01': '星球规则限制',
  landmark: '与地标占地重叠',
};
export const WORKFLOW_STATE_VERSION = 2;

const CONCEPT_ZONE_COLORS = ['#e4a75c', '#70bba0', '#7aa8df', '#d38db7', '#c5bd60', '#c58a70', '#81b7b3', '#af9bd6'];

export function tileBoundsText(tile) {
  return `${tile.x1},${tile.y1}-${tile.x2},${tile.y2}`;
}
export function chunkLabel(cx, cy) {
  return String.fromCharCode(65 + (cy % 26)) + (cx + 1);
}
export function chunkKeyAt(x, y) {
  return `${Math.floor(x / CHUNK_SIZE)},${Math.floor(y / CHUNK_SIZE)}`;
}
export function chunksOfRect(x, y, w, h) {
  const keys = new Set();
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) keys.add(chunkKeyAt(x + dx, y + dy));
  return keys;
}
export function blankTileLimit(total) {
  return Math.floor((Number(total) || 0) / 5);
}
export function planTileIsBlank(kind, brief) {
  const k = kind || '';
  const b = brief || '';
  if (/留白|空置|不设计|不做设计/.test(k)) return true;
  return /不放(?:任何)?物件/.test(b) && /不改地形|不新增地形|原地形|原样保留|保留原样/.test(b);
}
export function tileIsBlank(tile) {
  return !!tile && planTileIsBlank(tile.kind, tile.brief);
}
export function terrainGoalHasAction(goal) {
  const text = String(goal || '').replace(/(?:不|无|未|勿|别|禁止|避免|无需|不必|不要|不得)[^，。；;|]{0,8}(?:改|改造|调整|动|碰|变|新增|做|进行|设|塑造|堆|挖|填|削|抬|切|凿|形成)[^，。；;|]*/g, '');
  return TERRAIN_ACTION_RE.test(text) || TERRAIN_ACTION_COMBINATION_RE.test(text);
}
export function tileEditableLandCount(state, tile) {
  if (!state.base || !state.base.zones || !tile) return 0;
  let count = 0;
  for (let y = tile.y1; y <= tile.y2; y++) {
    for (let x = tile.x1; x <= tile.x2; x++) {
      if (state.base.zones[y * state.base.width + x] === 2) count++;
    }
  }
  return count;
}
export function tileTerrainRequiresChange(state, tile) {
  return !!(state.terrain && tile && !tileIsBlank(tile) && tileEditableLandCount(state, tile) > 0
    && terrainGoalHasAction(tile.terrainGoal || ''));
}
export function countTileTerrainChanges(state, beforeTokens, afterTokens, tile) {
  let changed = 0;
  for (let y = tile.y1; y <= tile.y2; y++) {
    for (let x = tile.x1; x <= tile.x2; x++) {
      const index = y * state.base.width + x;
      if ((beforeTokens[index] || null) !== (afterTokens[index] || null)) changed++;
    }
  }
  return changed;
}
function regularTileRects(area, tileSize) {
  const rects = [];
  let row = 0;
  for (let y = area.y1; y <= area.y2; y += tileSize) {
    let col = 0;
    for (let x = area.x1; x <= area.x2; x += tileSize) {
      rects.push({
        row, col,
        x1: x, y1: y,
        x2: Math.min(area.x2, x + tileSize - 1),
        y2: Math.min(area.y2, y + tileSize - 1),
      });
      col++;
    }
    row++;
  }
  return rects;
}
/**
 * Choose a small number of bands along one axis. The number of bands is the
 * minimum needed to keep every band <= tileSize; the cut positions are chosen
 * from the placement mask (usable cells) rather than blindly every tileSize.
 * Preference: cut across a low-usable seam, then balance usable cells per band.
 * This is a tiny deterministic dynamic program over band boundaries.
 */
function chooseUsableBands(counts, crossing, tileSize) {
  const length = counts.length;
  const bandCount = Math.ceil(length / tileSize);
  if (bandCount <= 1) return [0, length];
  const prefix = [0];
  for (const count of counts) prefix.push(prefix[prefix.length - 1] + count);
  const total = prefix[length];
  if (!total) return null;
  const target = total / bandCount;
  const bandCost = (a, b) => {
    const deviation = ((prefix[b] - prefix[a]) - target) / Math.max(1, target);
    return deviation * deviation;
  };
  // Crossing a dense connected surface is expensive; crossing a water/unusable
  // gap is free. One extra weight keeps natural separators useful without
  // accepting wildly lopsided bands.
  const cutCost = (boundary) => boundary < length ? crossing[boundary - 1] / Math.max(1, total) : 0;
  const INF = Number.POSITIVE_INFINITY;
  const dp = Array.from({ length: bandCount + 1 }, () => new Array(length + 1).fill(INF));
  const from = Array.from({ length: bandCount + 1 }, () => new Array(length + 1).fill(-1));
  dp[0][0] = 0;
  for (let k = 1; k <= bandCount; k++) {
    const minEnd = k;
    const maxEnd = Math.min(length - (bandCount - k), k * tileSize);
    for (let end = minEnd; end <= maxEnd; end++) {
      const lo = Math.max(k - 1, end - tileSize);
      let best = INF;
      let bestStart = -1;
      for (let start = lo; start < end; start++) {
        if (dp[k - 1][start] === INF) continue;
        const value = dp[k - 1][start] + bandCost(start, end) + cutCost(end);
        if (value < best - 1e-12) { best = value; bestStart = start; }
      }
      dp[k][end] = best;
      from[k][end] = bestStart;
    }
  }
  if (from[bandCount][length] < 0) return null;
  const boundaries = new Array(bandCount + 1);
  let end = length;
  for (let k = bandCount; k >= 1; k--) {
    boundaries[k] = end;
    end = from[k][end];
  }
  boundaries[0] = 0;
  return boundaries;
}
/**
 * Build an immutable, non-uniform tile grid from the actual placeable surface.
 * Rows and columns remain a rectangular topology (so neighbours, seams and
 * merges keep their old semantics), but cut lines may move: a dense lowland
 * area is divided into balanced usable workloads, while water/blocked gaps are
 * preferred as boundaries. No side exceeds the user's tileSize. Areas with no
 * usable ground keep the legacy grid.
 */
export function adaptiveTileLayout(base, area, tileSize) {
  const width = area.x2 - area.x1 + 1;
  const height = area.y2 - area.y1 + 1;
  const regular = regularTileRects(area, tileSize);
  const usable = new Uint8Array(width * height);
  let total = 0;
  for (let y = area.y1; y <= area.y2; y++) for (let x = area.x1; x <= area.x2; x++) {
    const index = y * base.width + x;
    if (base.zones && base.zones[index] !== 2) continue;
    const parsed = Core.parseToken(base.tokens?.[index]);
    if (parsed?.type === 2) continue;
    usable[(y - area.y1) * width + (x - area.x1)] = 1;
    total++;
  }
  if (!total) return { version: 1, algorithm: 'fixed-no-usable-ground', targetTileSize: tileSize, rects: regular };
  const rowCounts = new Array(height).fill(0);
  const colCounts = new Array(width).fill(0);
  const rowCrossing = new Array(Math.max(0, height - 1)).fill(0);
  const colCrossing = new Array(Math.max(0, width - 1)).fill(0);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (usable[y * width + x]) { rowCounts[y]++; colCounts[x]++; }
    if (x + 1 < width && usable[y * width + x] && usable[y * width + x + 1]) colCrossing[x]++;
    if (y + 1 < height && usable[y * width + x] && usable[(y + 1) * width + x]) rowCrossing[y]++;
  }
  const rowBands = chooseUsableBands(rowCounts, rowCrossing, tileSize);
  const colBands = chooseUsableBands(colCounts, colCrossing, tileSize);
  if (!rowBands || !colBands) return { version: 1, algorithm: 'fixed-fallback', targetTileSize: tileSize, rects: regular };
  const rects = [];
  for (let row = 0; row < rowBands.length - 1; row++) for (let col = 0; col < colBands.length - 1; col++) {
    rects.push({
      row, col,
      x1: area.x1 + colBands[col], y1: area.y1 + rowBands[row],
      x2: area.x1 + colBands[col + 1] - 1, y2: area.y1 + rowBands[row + 1] - 1,
    });
  }
  return {
    version: 1,
    algorithm: 'usable-connectivity-bands',
    targetTileSize: tileSize,
    rowBands,
    colBands,
    usableCells: total,
    rects,
  };
}
export function buildTileGrid(area, tileSize, plan = null, layout = null) {
  const specs = Array.isArray(layout?.rects) && layout.rects.length ? layout.rects : regularTileRects(area, tileSize);
  const tiles = specs.map((spec, index) => {
    const id = `T${index + 1}`;
    return {
      id, row: spec.row, col: spec.col,
      x1: spec.x1, y1: spec.y1, x2: spec.x2, y2: spec.y2,
      kind: plan?.tiles?.[id] || '',
      brief: plan?.tileBriefs?.[id] || '',
      terrainGoal: plan?.terrainGoals?.[id] || '',
      terrainChanged: 0, status: 'pending', warnings: [], objects: 0,
      zoneId: plan?.tileZones?.[id]?.zoneId || '',
      zoneRole: plan?.tileZones?.[id]?.role || '',
      usedCatalogIds: [],
      reply: '', issues: [],
    };
  });
  for (const tile of tiles) tile.cols = Math.max(...tiles.filter((other) => other.row === tile.row).map((other) => other.col)) + 1;
  return tiles;
}
export function neighborKind(tiles, tile, dc, dr) {
  const other = tiles.find((entry) => entry.row === tile.row + dr && entry.col === tile.col + dc);
  return other ? other.kind || '未指定' : '边界外';
}
export function landmarkLabel(id) {
  if (id === '__plaza__') return '中央广场';
  if (id === 'facility-station') return '邻友车站';
  return id;
}
export function landmarkSummary(base, area) {
  const list = (base.landmarks || []).filter((landmark) => {
    const x = Math.floor(Number(landmark.x));
    const y = Math.floor(Number(landmark.y));
    const w = Math.ceil(Number(landmark.width) || 1);
    const h = Math.ceil(Number(landmark.height) || 1);
    return x <= area.x2 && y <= area.y2 && x + w - 1 >= area.x1 && y + h - 1 >= area.y1;
  }).map((landmark) => {
    const x = Math.floor(Number(landmark.x));
    const y = Math.floor(Number(landmark.y));
    const w = Math.ceil(Number(landmark.width) || 1);
    const h = Math.ceil(Number(landmark.height) || 1);
    return `${landmarkLabel(landmark.id)}：x ${x}–${x + w - 1}，y ${y}–${y + h - 1}`;
  });
  return list.length ? list.join('；') : '本范围内没有固定地标';
}
export function availableCategoryText() {
  const counts = new Map();
  for (const item of CATALOG) counts.set(item.cat, (counts.get(item.cat) || 0) + 1);
  return CATS.filter((category) => counts.get(category)).map((category) => `${CAT_NAMES[category] || category} ${counts.get(category)}`).join('、');
}
/** A coarse overview of the terrain: one character per 8×8 block. */
export function coarseMapText(base, area) {
  const step = 8;
  const landmarkCells = new Set();
  for (const landmark of base.landmarks || []) {
    const lx = Math.floor(Number(landmark.x));
    const ly = Math.floor(Number(landmark.y));
    const lw = Math.ceil(Number(landmark.width) || 1);
    const lh = Math.ceil(Number(landmark.height) || 1);
    for (let dy = 0; dy < lh; dy++) for (let dx = 0; dx < lw; dx++) landmarkCells.add(`${lx + dx},${ly + dy}`);
  }
  const lines = [];
  for (let y0 = area.y1; y0 <= area.y2; y0 += step) {
    let row = '';
    for (let x0 = area.x1; x0 <= area.x2; x0 += step) {
      let sea = 0; let beach = 0; let water = 0; let hill = 0; let flat = 0; let landmark = 0; let total = 0;
      for (let y = y0; y < Math.min(area.y2 + 1, y0 + step); y++) {
        for (let x = x0; x < Math.min(area.x2 + 1, x0 + step); x++) {
          total++;
          if (landmarkCells.has(`${x},${y}`)) { landmark++; continue; }
          const index = y * base.width + x;
          const zone = base.zones ? base.zones[index] : 2;
          if (zone === 0 || zone === 4) { sea++; continue; }
          if (zone === 1) { beach++; continue; }
          const token = base.tokens[index];
          if (token && token[0] === 't' && token[1] === '2') water++;
          else if (token && token[0] === 't' && token[1] === '1') hill++;
          else flat++;
        }
      }
      if (!total) row += ' ';
      else if (landmark) row += 'o';
      else if (sea * 2 > total) row += '#';
      else if (beach * 2 > total) row += ',';
      else if (water) row += '~';
      else if (hill) row += '^';
      else row += '.';
    }
    lines.push('y=' + String(y0).padStart(3, ' ') + ' ' + row);
  }
  return lines.join('\n');
}
export function routeTouchesTile(route, tile) {
  for (let i = 0; i < route.points.length - 1; i++) {
    const a = route.points[i];
    const b = route.points[i + 1];
    const pad = Math.ceil(route.width / 2);
    const minX = Math.min(a.x, b.x) - pad;
    const maxX = Math.max(a.x, b.x) + pad;
    const minY = Math.min(a.y, b.y) - pad;
    const maxY = Math.max(a.y, b.y) + pad;
    if (maxX >= tile.x1 && minX <= tile.x2 && maxY >= tile.y1 && minY <= tile.y2) return true;
  }
  return false;
}
/** Rasterises the global routes into the corridor cells of one tile. */
export function routeCellsForTile(state, tile) {
  const cells = new Set();
  for (const route of state.plan?.routes || []) {
    if (!routeTouchesTile(route, tile)) continue;
    const half = Math.max(0, Math.floor(route.width / 2));
    for (let i = 0; i < route.points.length - 1; i++) {
      const a = route.points[i];
      const b = route.points[i + 1];
      const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
      for (let s = 0; s <= steps; s++) {
        const x = Math.round(a.x + (b.x - a.x) * s / steps);
        const y = Math.round(a.y + (b.y - a.y) * s / steps);
        for (let dy = -half; dy <= half; dy++) {
          for (let dx = -half; dx <= half; dx++) {
            const cx = x + dx;
            const cy = y + dy;
            if (cx >= tile.x1 && cx <= tile.x2 && cy >= tile.y1 && cy <= tile.y2) cells.add(`${cx},${cy}`);
          }
        }
      }
    }
  }
  return cells;
}
export function catalogLoad(id) {
  const item = BY_ID.get(id);
  return item ? Number(item.load) || 0 : 0;
}
export function baseLoadMap(base) {
  const map = new Map();
  for (const obj of base.objects || []) {
    if (!obj || !obj.catalogId) continue;
    const item = BY_ID.get(obj.catalogId);
    const load = item ? Number(item.load) || 0 : 0;
    if (!load) continue;
    for (const key of chunksOfRect(Number(obj.x), Number(obj.y), item ? item.w : 1, item ? item.h : 1)) {
      map.set(key, (map.get(key) || 0) + load);
    }
  }
  return map;
}
export function tileChunkInfo(tile, loadMap) {
  const keys = new Set();
  for (let y = tile.y1; y <= tile.y2; y++) for (let x = tile.x1; x <= tile.x2; x++) keys.add(chunkKeyAt(x, y));
  return [...keys].map((key) => {
    const [cx, cy] = key.split(',').map(Number);
    const load = loadMap.get(key) || 0;
    return { cx, cy, label: chunkLabel(cx, cy), load, left: CHUNK_LOAD_LIMIT - load };
  });
}
export function mapBlockedCells(state) {
  const blocked = new Set();
  for (const landmark of state.base.landmarks || []) {
    const lx = Math.floor(Number(landmark.x));
    const ly = Math.floor(Number(landmark.y));
    const lw = Math.ceil(Number(landmark.width) || 1);
    const lh = Math.ceil(Number(landmark.height) || 1);
    for (let dy = 0; dy < lh; dy++) for (let dx = 0; dx < lw; dx++) blocked.add(`${lx + dx},${ly + dy}`);
  }
  for (const obj of state.base.objects || []) {
    if (!obj || !obj.catalogId) continue;
    const item = BY_ID.get(obj.catalogId);
    const w = item ? item.w : 1;
    const h = item ? item.h : 1;
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) blocked.add(`${obj.x + dx},${obj.y + dy}`);
  }
  return blocked;
}
export function blockCenterBuildable(base, blocked, cx, cy) {
  if (cx < 0 || cy < 0 || cx >= base.width || cy >= base.height) return false;
  if (base.zones && base.zones[cy * base.width + cx] !== 2) return false;
  return !blocked.has(`${cx},${cy}`);
}
export function bigCoverageWarnings(state, tile, objects, baseObjects) {
  if (/留白|空地|open/i.test(tile.kind || '')) return [];
  const blocked = mapBlockedCells(state);
  const seen = new Set();
  for (const obj of baseObjects || []) if (obj) seen.add(`${Math.floor((obj.x + 0.5) / 8)},${Math.floor((obj.y + 0.5) / 8)}`);
  for (const obj of objects) seen.add(`${Math.floor((obj.x + 0.5) / 8)},${Math.floor((obj.y + 0.5) / 8)}`);
  const bx1 = Math.floor(tile.x1 / 8);
  const by1 = Math.floor(tile.y1 / 8);
  const bx2 = Math.floor(tile.x2 / 8);
  const by2 = Math.floor(tile.y2 / 8);
  let empty = 0;
  const samples = [];
  for (let by = by1; by <= by2; by++) {
    for (let bx = bx1; bx <= bx2; bx++) {
      const cx = bx * 8 + 4;
      const cy = by * 8 + 4;
      if (cx < tile.x1 || cx > tile.x2 || cy < tile.y1 || cy > tile.y2) continue;
      if (!blockCenterBuildable(state.base, blocked, cx, cy)) continue;
      if (!seen.has(`${bx},${by}`)) {
        empty++;
        if (samples.length < 3) samples.push(`${bx * 8},${by * 8}`);
      }
    }
  }
  if (!empty) return [];
  return [`本块有 ${empty} 个可建 8×8 子块没有任何物件，可能太空${samples.length ? `（如 ${samples.join('、')}）` : ''}`];
}

/* ── prompts ────────────────────────────────────────────────────────── */

function textList(value) {
  if (Array.isArray(value)) return value.map((entry) => String(entry).trim()).filter(Boolean).slice(0, 12);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}
function rectInsideArea(rect, area) {
  return rect.x1 >= area.x1 && rect.y1 >= area.y1 && rect.x2 <= area.x2 && rect.y2 <= area.y2;
}
function rectsOverlap(a, b) {
  return a.x1 <= b.x2 && a.x2 >= b.x1 && a.y1 <= b.y2 && a.y2 >= b.y1;
}
/** Count only terrain the engine can actually build on (zone=2). Sand/sea/water edges are not floor area. */
export function terrainCapacity(base, bounds) {
  let totalCells = 0, deployableCells = 0, blockedCells = 0;
  for (let y = bounds.y1; y <= bounds.y2; y++) for (let x = bounds.x1; x <= bounds.x2; x++) {
    totalCells++; if (base.zones && base.zones[y * base.width + x] === 2) deployableCells++;
  }
  return { totalCells, deployableCells, unavailableCells: totalCells - deployableCells, deployablePercent: totalCells ? Math.round(deployableCells * 100 / totalCells) : 0 };
}
/**
 * What a highland map can actually host, separate from the broad zone-2 budget.
 * In terrain glyphs, digits 1..8 are grassy terraces at their elevation, not
 * forbidden cliffs: any footprint whose cells all share the same token can
 * stand there. A null token (glyph '.') is lowland grass at elevation 0 and
 * remains usable; only water cells and non-zone-2 places are unusable for a
 * single ground object. Larger objects additionally need a contiguous equal-height
 * footprint. This reports single-cell surface availability without pretending
 * that every large catalog item fits on every terrace.
 */
export function groundSurfaceCapacity(base, bounds) {
  let totalCells = 0, groundCells = 0, waterCells = 0, emptyCells = 0, blockedZoneCells = 0, elevatedGroundCells = 0, flatGroundCells = 0;
  const byElevation = {};
  for (let y = bounds.y1; y <= bounds.y2; y++) for (let x = bounds.x1; x <= bounds.x2; x++) {
    totalCells++;
    const index = y * base.width + x;
    if (base.zones && base.zones[index] !== 2) { blockedZoneCells++; continue; }
    const parsed = Core.parseToken(base.tokens?.[index]);
    if (parsed?.type === 2) { waterCells++; continue; }
    groundCells++;
    if (!parsed) { flatGroundCells++; }
    if (parsed?.type === 1) elevatedGroundCells++;
    // A null token is the '.' lowland ground at elevation 0, NOT an unavailable hole.
    const key = String(parsed ? parsed.elevation : 0);
    byElevation[key] = (byElevation[key] || 0) + 1;
  }
  return { totalCells, groundCells, groundPercent: totalCells ? Math.round(groundCells * 1000 / totalCells) / 10 : 0, waterCells, emptyCells, blockedZoneCells, unavailableCells: totalCells - groundCells, elevatedGroundCells, flatGroundCells, byElevation };
}
export function highlandLegendText() {
  return '地形图例（重要）："."＝低地地面（包括内部 null/低地 token，高程0，可摆普通物件，绝不是空白不可用）；数字1–8＝草地/高台的高程（不是不可建山体），同高程连续格可摆普通物件，数字相同只看是否都在同一高度；字母a–j＝水域（不可摆普通陆面物件，也不能作为设计面积）；"o"＝地标/已有物件（不能压）；"#"＝海/边界、","＝沙滩（普通物件不能放）。高地可用率按实际地表算，不要把低地或高台误判成不可设计；只有水域/非可部署区/已被地标物件占用，以及跨不同高程或占地超出同高台面的部分才不可放。';
}
/** Read-only placement survey before planning: compact same-surface regions, no model call. */
export function placementSurvey(base, bounds, maxRegions = 8) {
  const w = bounds.x2 - bounds.x1 + 1, h = bounds.y2 - bounds.y1 + 1;
  const seen = new Uint8Array(w * h), regions = [];
  const keyAt = (x, y) => {
    const idx = y * base.width + x;
    if (base.zones && base.zones[idx] !== 2) return null;
    const token = base.tokens?.[idx];
    const parsed = Core.parseToken(token);
    if (parsed?.type === 2) return null;
    return { key: token == null ? 'flat' : String(token), elevation: parsed ? parsed.elevation : 0 };
  };
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
    const pos = yy * w + xx; if (seen[pos]) continue;
    const x = bounds.x1 + xx, y = bounds.y1 + yy; const start = keyAt(x, y);
    if (!start) { seen[pos] = 1; continue; }
    const stack = [[xx, yy]]; seen[pos] = 1; let cells = 0, x1 = x, x2 = x, y1 = y, y2 = y;
    while (stack.length) {
      const [cx, cy] = stack.pop(); const gx = bounds.x1 + cx, gy = bounds.y1 + cy; cells++;
      x1 = Math.min(x1, gx); x2 = Math.max(x2, gx); y1 = Math.min(y1, gy); y2 = Math.max(y2, gy);
      for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const np = ny * w + nx; if (seen[np]) continue;
        const k = keyAt(bounds.x1 + nx, bounds.y1 + ny); if (!k || k.key !== start.key) continue;
        seen[np] = 1; stack.push([nx, ny]);
      }
    }
    if (cells >= 2) regions.push({ terrain: start.key === 'flat' ? '.' : start.key, elevation: start.elevation, cells, x1, y1, x2, y2 });
  }
  regions.sort((a, b) => b.cells - a.cells);
  return { totalCells: w * h, groundCells: groundSurfaceCapacity(base, bounds).groundCells, regions: regions.slice(0, maxRegions), regionCount: regions.length };
}
export function placementSurveyText(survey) {
  if (!survey) return '';
  const regions = survey.regions.length ? survey.regions.map((r) => `${r.terrain}@${r.x1},${r.y1}-${r.x2},${r.y2}:${r.cells}格`).join('；') : '无≥2格连续同高程地面';
  return `可布置区域勘察（同高程四连通、zone2无水；只作分区参考，不替代实际占地校验）：共${survey.regionCount}片≥2格；最大${survey.regions[0]?.cells || 0}格；${regions}。请先据此安排主题区/桥坡节点与分块，尽量让连续可用区完整落在同一施工块，别把可用台地切碎后每块只摆一两件。`;
}
export function roadCrossingGuideText() {
  return '道路跨越水/断崖：普通花/帐篷/铺装只能整占地同高程陆地；桥用带waterSpan的bridge-*（1格宽bridge-plank或2格宽桥），须两端平坦同高、中间缺口3–6格全低于桥面；阶梯/坡道用ramp-*且目录全为heightDrop:1，只能连正好差1层崖，高台端与低层陆地剖面/宽度都匹配，低段水面不能支撑。先找合法桥位/崖口再连两侧路径，桥坡不要拆出连接路；本地简化校验不能担保，须官方预检/真3D确认。';
}
export function aestheticGuardrailText() {
  return '审美基础护栏：每主题区最多1个明确主焦景+至多2个次焦点；高低有层次（高骨架/中主体/低填充），同种植物成组/成片重复而非平均散点；主色约六成、辅色三成、点缀一成，重点区对比、过渡区收敛；留白要有用途（草坪/水面/铺装），边界要收口，路径有连贯方向与节点，避免把可摆格填满造成杂乱。';
}
/**
 * Host-side guard for premature "好的/收到，接下来会…" endings. The agent loop
 * invokes agent/turn-stopping before closing a turn; returning a reason here
 * lets the host steer one more model step without pretending to be the user.
 * Only already-authorized mechanical stages qualify. User checkpoints
 * (concept-review / final user review / save), pauses, revocations, explicit
 * stop requests, status questions and assistant questions are never bypassed.
 */
export function automaticContinuationReason(state, { latestUserText = '', lastAssistantText = '' } = {}) {
  if (!state || typeof state !== 'object') return null;
  if (projectLifecycleOf(state).status !== 'active') return null;
  const auth = normalizeAuthorization(state.authorization);
  if (auth.revokedAt || auth.editLevel === 'advise_only') return null;
  const userText = String(latestUserText || '').trim();
  const assistantText = String(lastAssistantText || '').trim();
  if (!userText) return null;
  // Never override explicit stop/pause or a status/progress question.
  if (/先停|先停下|停下|暂停|停止|不要继续|别继续|不要开始|别开始|先别|先不(?:做|要|用|继续)|暂不|暂时不|取消|算了|不用了|不需要|不做了|不继续|休息|够了|等等|等一下|先这样|先到这|到这里|不要了|stop|pause|cancel|wait|hold on|not now|never ?mind|don't continue|do not continue/i.test(userText)) return null;
  if (/[?？]\s*$|(?:吗|么|呢)\s*[。.!！~～]*$|进度|状态|做到哪|完成到哪|完成多少|做得怎样|怎么样了|情况如何|汇报|报告一下|看看.{0,8}(?:情况|做到|进度)|还有多少|需要多久|什么时候|是否|能不能|可不可以|要不要|\bprogress\b|\bstatus\b|how (?:is|is it|are things)|where are we|what(?:'s| is) next/i.test(userText)) return null;
  // If the assistant is genuinely asking the user something, let the turn close.
  if (/[?？]|是否|要不要|需要我|需要继续吗|请确认|请告诉我|等(?:你|您)(?:确认|决定|回复)|(?:你|您)希望|可以吗|好吗|行吗|要我/.test(assistantText)) return null;
  const strong = /开始|继续|接着|开工|施工|动手|推进|落实|往下做|下一步|做完|完成它|完成吧|执行|照做|就按|按这个|按此|干吧|来吧|往下|重做|go\s+ahead|continue|proceed|resume|carry\s+on|start/i;
  const weak = /^(?:好(?:的|吧|呀|啊)?|嗯+|可以|行(?:吧|啊|的)?|没问题|同意|确认|收到|知悉|ok(?:ay)?|yes|sure)[\s!！。.,，~～]*$/i;
  if (!strong.test(userText) && !weak.test(userText)) return null;
  if (state.phase === 'plan' && state.concept?.approved === true && !state.plan) return 'write_plan_after_concept_approval';
  if (state.phase === 'plan-review' && state.plan && state.planApproval?.approved !== true) return 'apply_user_plan_approval';
  if (!state.planApproval?.approved) return null;
  if (state.phase === 'tiles' || state.phase === 'tiles_ready' || state.phase === 'review_changes_requested') return 'finish_approved_tile_work';
  if (state.phase === 'final_ready' || state.phase === 'reviewed') return 'finish_final_verification';
  return null;
}
function conceptZoneSummary(zone) {
  const b = zone.bounds;
  const size = `${b.x2 - b.x1 + 1}×${b.y2 - b.y1 + 1}`;
  const style = [zone.theme, zone.style, zone.palette ? `配色：${zone.palette}` : '', zone.materials?.length ? `材料：${zone.materials.join('、')}` : '', zone.keyElements?.length ? `关键元素：${zone.keyElements.join('、')}` : '', zone.density ? `密度：${zone.density}` : '', zone.motifs?.length ? `母题：${zone.motifs.join('、')}` : ''].filter(Boolean).join('；');
  const cap = Number.isInteger(zone.deployableCells) ? `；部署容量 ${zone.deployableCells}/${zone.totalCells}` : '';
  return `${zone.id}「${zone.name}」范围 ${b.x1},${b.y1}-${b.x2},${b.y2}（外框${size}格${cap}）${style ? '：' + style : ''}`;
}

/**
 * Validate/normalize a theme-zone concept. Shapes are approximate rectangles
 * for v0.4; they are deliberately independent from the tile grid.
 */
function normalizeConcept(state, data = {}) {
  const errors = [];
  const warnings = [];
  if (!data || typeof data !== 'object') throw new Error('concept 必须是对象。');
  const zonesIn = Array.isArray(data.zones) ? data.zones : [];
  if (!zonesIn.length) throw new Error('concept.zones 至少需要一个主题区（Z1…）。');
  if (zonesIn.length > 12) throw new Error('concept.zones 最多 12 个主题区。');
  const zones = [];
  const ids = new Set();
  for (let i = 0; i < zonesIn.length; i++) {
    const input = zonesIn[i] || {};
    const id = String(input.id || `Z${i + 1}`).trim();
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(id)) errors.push(`主题区 id "${id}" 不合法（字母开头，最多 16 个字母数字/-/_）。`);
    if (ids.has(id)) errors.push(`主题区 id 重复：${id}`);
    ids.add(id);
    const name = String(input.name || '').trim();
    if (!name) errors.push(`主题区 ${id} 缺少 name。`);
    let bounds;
    try { bounds = parseArea(input.bounds, state.base.width, state.base.height); }
    catch (error) { errors.push(`主题区 ${id} 的 bounds 不合法：${error.message}`); continue; }
    if (!rectInsideArea(bounds, state.area)) { errors.push(`主题区 ${id} 的 bounds 超出设计区域；概念分区必须在选中的 area 内。`); continue; }
    const capacity = terrainCapacity(state.base, bounds);
    if (capacity.deployableCells === 0) errors.push(`主题区 ${id} 的 bounds 内没有可部署地面（${capacity.totalCells} 格全是沙滩/海/水等不可建范围）；不能把该区计入设计面积。`);
    else if (capacity.deployablePercent < 50) warnings.push(`主题区 ${id} 外框 ${capacity.totalCells} 格中仅 ${capacity.deployableCells} 格可部署（${capacity.deployablePercent}%）；请缩小 bounds 或按可部署地面重新分配功能／主题面积，不要把沙滩等计入可用面积。`);
    const requestedFunctional = input.functionalCells;
    if (!Number.isInteger(requestedFunctional) || requestedFunctional < 1) errors.push(`主题区 ${id} 必须声明正整数 functionalCells＝该区实际计入功能预算的可部署格数（本区可用上限 ${capacity.deployableCells}）；不能用外框面积或沙滩填充。`);
    else if (requestedFunctional > capacity.deployableCells) errors.push(`主题区 ${id} 声明 functionalCells=${requestedFunctional}，超过本区实际可部署上限 ${capacity.deployableCells}；请缩小功能预算／bounds，不能把沙滩、海或水计入面积。`);
    zones.push({
      id, name, theme: String(input.theme || '').trim(), role: String(input.role || '').trim(), bounds,
      color: /^#[0-9a-f]{3,8}$/i.test(String(input.color || '')) ? input.color : CONCEPT_ZONE_COLORS[i % CONCEPT_ZONE_COLORS.length],
      style: String(input.style || '').trim(), palette: String(input.palette || '').trim(),
      materials: textList(input.materials), keyElements: textList(input.keyElements),
      density: String(input.density || '').trim(), motifs: textList(input.motifs), ...capacity, functionalCells: Number.isInteger(requestedFunctional) && requestedFunctional > 0 ? requestedFunctional : null,
    });
  }
  for (let i = 0; i < zones.length; i++) for (let j = i + 1; j < zones.length; j++) {
    if (rectsOverlap(zones[i].bounds, zones[j].bounds)) warnings.push(`主题区 ${zones[i].id} 与 ${zones[j].id} 的范围有重叠；请确认是刻意的过渡/共享空间。`);
  }
  const routes = [];
  for (const input of Array.isArray(data.routes) ? data.routes : []) {
    const name = String(input?.name || '').trim();
    if (!name) { errors.push('每条路线都需要 name。'); continue; }
    const kind = ['main', 'secondary', 'path', 'water'].includes(input.kind) ? input.kind : 'path';
    const width = Number(input.width ?? 2);
    if (!Number.isFinite(width) || width < 1 || width > 12) errors.push(`路线 ${name} 的 width 必须在 1–12 格。`);
    const pts = Array.isArray(input.points) ? input.points : [];
    if (pts.length < 2) { errors.push(`路线 ${name} 至少需要两个点。`); continue; }
    const points = [];
    for (const raw of pts) {
      const x = Array.isArray(raw) ? Number(raw[0]) : Number(raw?.x);
      const y = Array.isArray(raw) ? Number(raw[1]) : Number(raw?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < state.area.x1 || x > state.area.x2 || y < state.area.y1 || y > state.area.y2) { errors.push(`路线 ${name} 的点超出 area；所有路线点必须落在设计区内。`); break; }
      points.push({ x, y });
    }
    if (points.length === pts.length) routes.push({ name, kind, width, points, color: /^#[0-9a-f]{3,8}$/i.test(String(input.color || '')) ? input.color : undefined });
  }
  const nodes = [];
  for (const input of Array.isArray(data.nodes) ? data.nodes : []) {
    const name = String(input?.name || '').trim();
    if (!name) { errors.push('每个节点都需要 name。'); continue; }
    const x = Number(input.x), y = Number(input.y), radius = Number(input.radius ?? 2.5);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < state.area.x1 || x > state.area.x2 || y < state.area.y1 || y > state.area.y2) { errors.push(`节点 ${name} 超出 area；必须落在设计区内。`); continue; }
    if (!Number.isFinite(radius) || radius <= 0 || radius > 20) { errors.push(`节点 ${name} 的 radius 不合法。`); continue; }
    nodes.push({ name, kind: String(input.kind || '').trim(), x, y, radius, color: /^#[0-9a-f]{3,8}$/i.test(String(input.color || '')) ? input.color : undefined });
  }
  const siteCapacity = terrainCapacity(state.base, state.area);
  const surfaceCapacity = groundSurfaceCapacity(state.base, state.area);
  const allocatedFunctional = zones.reduce((sum, zone) => sum + (zone.functionalCells || 0), 0);
  if (allocatedFunctional > siteCapacity.deployableCells) errors.push(`各区 functionalCells 合计 ${allocatedFunctional} 超过整个选区可部署上限 ${siteCapacity.deployableCells}。功能预算按互不重复的实际可用面积计，重叠/过渡/装饰不计第二份功能面积。`);
  if (errors.length) {
    const error = new Error('概念方案不合法：\n- ' + errors.join('\n- '));
    error.code = 'E_CONCEPT_INVALID';
    error.details = { errors: [...errors], warnings: [...warnings], siteCapacity, allocatedFunctional, zones: zones.map((z) => ({ id: z.id, name: z.name, bounds: z.bounds, functionalCells: z.functionalCells, deployableCells: z.deployableCells ?? null, totalCells: z.totalCells ?? null, deployablePercent: z.deployablePercent ?? null })) };
    throw error;
  }
  return {
    title: String(data.title || state.plan?.title || state.theme || '主题分区概念').trim(),
    theme: String(data.theme || state.theme || '').trim(), style: String(data.style || state.style || '').trim(),
    notes: String(data.notes || '').trim().slice(0, 4000), zones, routes, nodes, warnings, siteCapacity, surfaceCapacity,
  };
}

function conceptPromptText(state) {
  const concept = state.concept;
  if (!concept) return [];
  const lines = ['# 已获用户确认的主题分区概念（用户看着概念图确认的宏观框架）'];
  lines.push(`概念标题：${concept.title}；整体主题：${concept.theme || state.theme || '未定'}；整体风格：${concept.style || state.style || '未定'}`);
  if (concept.notes) lines.push(`用户确认的概念说明：${concept.notes}`);
  lines.push('主题区（可跨多个施工块；每区的大小来自概念设计，不要改成等大的块；同一 zone 的所有块必须共享它的风格契约）：');
  for (const zone of concept.zones) lines.push(`- ${conceptZoneSummary(zone)}${zone.role ? `；角色：${zone.role}` : ''}`);
  if (concept.routes?.length) lines.push(`路线骨架：${concept.routes.map((r) => `${r.name}（${r.kind}，宽${r.width}格，${r.points.length}点）`).join('；')}`);
  if (concept.nodes?.length) lines.push(`节点：${concept.nodes.map((n) => `${n.name}@${n.x},${n.y}`).join('；')}`);
  lines.push('要求：把每个施工块归入一个主要主题区；同一主题区的多个块用同一套配色、材料、植物/花草、密度与关键元素，只做局部变化。块的边界不改变主题区边界。');
  return lines;
}

/** Unique catalog ids actually used by one accepted tile reply. */
function tileUsedCatalogIds(state, tile) {
  if (!tile || !tile.reply) return [];
  const parsed = Core.parseReply(normalizeTerrainRestoreAliases(tile.reply), { mapWidth: state.base.width, mapHeight: state.base.height, terrainAllowed: state.terrain });
  const ids = [];
  for (const obj of parsed.objects || []) {
    const id = String(obj.id || '');
    if (BY_ID.has(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function usageSummaryText(ids) {
  const sorted = [...new Set(ids)].sort();
  return sorted.slice(0, 10).map((id) => `${(BY_ID.get(id) || {}).zh || id}（${id}）`).join('、') + (sorted.length > 10 ? ` 等 ${sorted.length} 种` : '');
}

/** Per-zone view of who was assigned to a theme zone and what completed tiles actually used. */
function zoneStyleAudit(state) {
  if (!state.concept?.approved || !state.plan?.tileZones || !state.tiles?.length) return null;
  const zones = [];
  const warnings = [];
  for (const zone of state.concept.zones || []) {
    const assigned = state.tiles.filter((tile) => tile.zoneId === zone.id && !tileIsBlank(tile));
    const supporting = state.tiles.filter((tile) => tile.zoneId !== zone.id && !tileIsBlank(tile) && rectsOverlap(tile, zone.bounds));
    const completed = assigned.filter((tile) => tile.status === 'ok');
    const usage = completed.map((tile) => ({ tileId: tile.id, catalogIds: tileUsedCatalogIds(state, tile) }));
    let shared = usage.length ? new Set(usage[0].catalogIds) : new Set();
    for (const entry of usage.slice(1)) shared = new Set([...shared].filter((id) => entry.catalogIds.includes(id)));
    if (usage.length >= 2 && shared.size === 0) {
      warnings.push(`主题区 ${zone.id}「${zone.name}」的已完块 ${completed.map((tile) => tile.id).join('、')} 没有共用的目录物件；请对照共享配色/材料/关键元素复核是否风格割裂（非阻断）`);
    }
    zones.push({
      zoneId: zone.id, name: zone.name,
      primaryTiles: assigned.map((tile) => tile.id),
      supportingTiles: supporting.map((tile) => tile.id),
      completedTiles: completed.map((tile) => tile.id),
      sharedCatalogIds: [...shared].sort(),
      usage,
    });
  }
  return { zones, warnings };
}

/**
 * Advisory same-zone seam inspection. Terrain transitions may be intentional
 * cliffs or shorelines, so they are reported for review rather than blocked.
 * A road that reaches only one side of an internal seam is a warning.
 */
function seamAudit(state) {
  if (!state.concept?.approved || !state.plan?.tileZones || !state.workBase?.tokens) return [];
  const width = state.base.width;
  const tokenAt = (x, y) => state.workBase.tokens[y * width + x] || '';
  const roadCells = new Set();
  for (const obj of state.workBase.objects || []) {
    const item = BY_ID.get(obj.catalogId);
    if (!item || !['road', 'bridge'].includes(item.cat)) continue;
    for (let dy = 0; dy < item.h; dy++) for (let dx = 0; dx < item.w; dx++) roadCells.add(`${obj.x + dx},${obj.y + dy}`);
  }
  const seams = [];
  for (const a of state.tiles) {
    if (!a.zoneId) continue;
    const neighbours = [
      state.tiles.find((b) => b.row === a.row && b.col === a.col + 1),
      state.tiles.find((b) => b.col === a.col && b.row === a.row + 1),
    ];
    for (const b of neighbours) {
      if (!b || b.zoneId !== a.zoneId) continue;
      let boundaryCells = 0, terrainTransitions = 0, roadGaps = 0;
      if (b.row === a.row) {
        for (let y = Math.max(a.y1, b.y1); y <= Math.min(a.y2, b.y2); y++) {
          boundaryCells++;
          if (tokenAt(a.x2, y) !== tokenAt(b.x1, y)) terrainTransitions++;
          if (roadCells.has(`${a.x2},${y}`) !== roadCells.has(`${b.x1},${y}`)) roadGaps++;
        }
      } else {
        for (let x = Math.max(a.x1, b.x1); x <= Math.min(a.x2, b.x2); x++) {
          boundaryCells++;
          if (tokenAt(x, a.y2) !== tokenAt(x, b.y1)) terrainTransitions++;
          if (roadCells.has(`${x},${a.y2}`) !== roadCells.has(`${x},${b.y1}`)) roadGaps++;
        }
      }
      seams.push({ pair: `${a.id}↔${b.id}`, zoneId: a.zoneId, boundaryCells, terrainTransitions, roadGaps });
    }
  }
  return seams;
}

export function planPrompt(state) {
  const tiles = buildTileGrid(state.area, state.tileSize, null, state.tileLayout);
  const lines = [];
  lines.push('你是一个大地图的总规划师。只输出「总平面」，不要摆物件、不要写分块设计的 terrain 段或 objects 段。');
  lines.push('总平面阶段只定场所、路线、焦点和每块的地形目标，不需要具体物件 id；物件目录在分块细化阶段再用。');
  lines.push('');
  lines.push(`地图：${state.base.label}，${state.base.width}×${state.base.height}；设计范围 area: ${tileBoundsText(state.area)}`);
  if (state.tileLayout?.algorithm === 'usable-connectivity-bands') {
    lines.push(`分块：按可布置区域自适应切线，每块宽高都不超过用户选择的 ${state.tileSize}×${state.tileSize}，共 ${tiles.length} 块。切线优先避开同高程可用地区的连通面、照顾各块实际可摆量，所以各块不一定等宽等高；请按下面精确范围设计，不要假设固定边长的栅格：`);
  } else {
    lines.push(`分块：${state.tileSize}×${state.tileSize}，共 ${tiles.length} 块（旧项目沿用固定网格）。每一块的范围和它覆盖的游戏区块（16×16）如下：`);
  }
  for (const tile of tiles) {
    const labels = tileChunkInfo(tile, new Map()).map((chunk) => chunk.label).join('/');
    const tileCap = groundSurfaceCapacity(state.base, tile);
    lines.push(`  ${tile.id}: ${tileBoundsText(tile)}（区块 ${labels}；可摆单格 ${tileCap.groundCells}/${tileCap.totalCells}=${tileCap.groundPercent}%）`);
  }
  lines.push('');
  lines.push('# 当前地图情况');
  lines.push(`主题：${state.theme || '不限'}；风格：${state.style || '不限'}`);
  if (state.extra) lines.push(`用户本次额外要求（必须遵守）：${state.extra}`);
  if (state.concept?.approved) {
    lines.push('');
    lines.push(...conceptPromptText(state));
    lines.push('请让 tiles 的 brief 明确每个施工块主要服务哪个 Z# 主题区；同一 Z# 跨多个块时，在每个 brief 中写相同的风格关键词，并说明本块在整体中的局部角色。不要把整个区写成互不相关的主题。');
  }
  const planCapacity = terrainCapacity(state.base, state.area);
  lines.push(`设计范围：${tileBoundsText(state.area)}（外框 ${planCapacity.totalCells} 格；可部署地面 ${planCapacity.deployableCells} 格，不可部署 ${planCapacity.unavailableCells} 格）。`);
  const planSurface = groundSurfaceCapacity(state.base, state.area);
  const planSurfaceByHeight = Object.entries(planSurface.byElevation).sort((a, b) => Number(a[0]) - Number(b[0])).map(([height, count]) => `${height}级${count}格`).join('、');
  lines.push(`实际可摆单格的地表（zone=2、非水；包含"."低地/内部null）：${planSurface.groundCells}/${planSurface.totalCells} 格（${planSurface.groundPercent}%）；低地.共 ${planSurface.flatGroundCells} 格（高程0）、高地台地 ${planSurface.elevatedGroundCells} 格；水面 ${planSurface.waterCells}、非可部署区 ${planSurface.blockedZoneCells}。按高程：${planSurfaceByHeight || '无'}。`);
  lines.push(placementSurveyText(placementSurvey(state.base, state.area)));
  lines.push(roadCrossingGuideText());
  lines.push(aestheticGuardrailText());
  lines.push('容量说明：功能面积预算只把 zone=2 可部署陆地计入，沙滩、海、水、空白和地标不能算作可摆面积；但高地/台地不是一律不可建——分块细图里的数字1–8是草地台面高程，只要一个物件整个占地内都是同一个数字（同高度）就有机会摆放，多格物件需要足够大的连续同高台面。不要把“可部署预算100%”当作所有大件都能放，也不要把高台当作不可摆陡坡。');
  lines.push('地形粗图（每格代表 8×8 格；. 低地地面　^ 高地/台地（可能是可摆台面，也可能是陡坡，需看分块细图）　~ 水　o 地标　# 海/边界　, 沙滩）：');
  lines.push('```');
  lines.push(coarseMapText(state.base, state.area));
  lines.push('```');
  lines.push(`固定地标（不能占用，规划路线时要绕开或接到它们）：${landmarkSummary(state.base, state.area)}`);
  lines.push(`当前可用分类：${availableCategoryText()}`);
  const here = (state.base.objects || []).filter((obj) => obj && obj.x <= state.area.x2 && obj.y <= state.area.y2 && obj.x >= state.area.x1 && obj.y >= state.area.y1);
  lines.push(`已有物件：${here.length ? here.slice(0, 12).map((obj) => `${obj.catalogId}@${obj.x},${obj.y}`).join('、') + (here.length > 12 ? ` 等 ${here.length} 件` : '') : '无'}`);
  lines.push('每个区块（16×16）后续最多载重 10000；总平面不用算，但不要把所有东西都规划到一个角落。');
  lines.push('');
  lines.push('# 设计规则');
  lines.push(RULES);
  lines.push(BEACH_RULE);
  lines.push('');
  lines.push('请输出：');
  lines.push('title: 一句话名字');
  lines.push(`theme: ${state.theme || '一句话主题'}`);
  lines.push(`style: ${state.style || '一句话风格'}`);
  lines.push('tiles:');
  for (const tile of tiles.slice(0, 3)) lines.push(`  ${tile.id}: 场所类型 | 本块任务（只做本块）`);
  if (tiles.length > 3) lines.push(`  …（还有 ${tiles.length - 3} 块，按上面的编号继续）`);
  if (state.concept?.approved) {
    lines.push('tile_zones:');
    for (const tile of tiles.slice(0, 3)) {
      const zone = (state.concept.zones || []).find((candidate) => rectsOverlap(candidate.bounds, tile));
      const exampleZoneId = zone ? zone.id : ((state.concept.zones || [])[0] || {}).id || 'Z1';
      lines.push(`  ${tile.id}: ${exampleZoneId} | 本块在整体构图中的角色（例如入口/主景/过渡/收束）`);
    }
    if (tiles.length > 3) lines.push(`  …（每个 T 都必须在 tile_zones 里写出主要服务的 Z# 和本块角色）`);
  }
  lines.push('terrain_goals:');
  for (let i = 0; i < Math.min(3, tiles.length); i++) {
    const tile = tiles[i];
    if (i === 0) lines.push(`  ${tile.id}: 把西侧 6×4 草坡削成两级台地，南侧留 2 格坡道（示例：按实际设计改写）`);
    else if (i === 1) lines.push(`  ${tile.id}: 在西南草地挖一个 4×4 封闭水池，池边做坡道（示例：按实际设计改写）`);
    else lines.push(`  ${tile.id}: 保留原地形（仅留白块或没有可改草地时；原因：...）`);
  }
  if (tiles.length > 3) lines.push('  …（每个 T 都要有地形目标）');
  lines.push('routes:');
  const cx = Math.floor((state.area.x1 + state.area.x2) / 2);
  const cy = Math.floor((state.area.y1 + state.area.y2) / 2);
  lines.push(`  main: ${state.area.x1 + 2},${cy} -> ${state.area.x2 - 2},${cy} width 3 path`);
  lines.push(`  river: ${state.area.x1 + 3},${state.area.y1 + 2} -> ${state.area.x1 + 3},${state.area.y2 - 2} width 2 water`);
  lines.push('focal:');
  lines.push(`  plaza: ${cx},${cy} radius 5`);
  lines.push('');
  lines.push('requirements:');
  lines.push('  quota category:flora 15 each');
  lines.push('  quota tree-welcoming-pine 15');
  lines.push(`  region 田地 ${state.area.x1 + 2},${state.area.y1 + 2}-${Math.min(state.area.x1 + 9, state.area.x2)},${Math.min(state.area.y1 + 9, state.area.y2)} 64`);
  lines.push(`  water 高山湖 ${Math.max(state.area.x1, cx - 3)},${Math.max(state.area.y1, cy - 3)}`);
  lines.push(`  water 低地湖 ${Math.min(state.area.x2, cx + 3)},${Math.min(state.area.y2, cy + 3)}`);
  lines.push(`  water 河流 ${Math.min(state.area.x2, cx)},${state.area.y1}`);
  lines.push('  review 自然有趣，不突兀');
  lines.push('');
  lines.push(`场所类型从这些里选，或自拟 2–6 个字：${BIG_KINDS.join('、')}。`);
  lines.push('要求：');
  lines.push('- 每个 T 必须出现且只出现一次，不能漏；');
  lines.push('- 相邻的 T 不要用同一类型（同类可以隔一块）；');
  if (state.concept?.approved) {
    lines.push('- tile_zones 必须逐块写 `T1: Z# | 本块角色`，Z# 只能来自上面已确认的主题区，并且该主题区的范围必须与本块相交；每个 T 只能有一个主分区，不能漏写或编造分区；');
    lines.push('- 同一主题区跨多块时，各块共享该 Z 的配色、材料、关键元素、密度与母题；brief 负责写局部差异和本块角色，不要在分块阶段重新定义整套风格；');
    lines.push('- 如果已确认主题区缺少多块共享所需的风格契约，请先回到 pm_propose_concept 修订并重新请用户确认，不要在总图里悄悄换风格；');
  }
  lines.push('- routes 是跨块的街道/河流/围墙骨架，点用绝对坐标，至少两个点，width 是格数；');
  lines.push('- focal 是广场/主建筑/观景台等焦点，给中心坐标和 radius；');
  lines.push('- requirements 是全局检查清单：quota <id|category:分类> <最少数量> [each]；region <名称> <x1,y1-x2,y2> [最大格数]；water <水景名称> <水面坐标>；review <只能人工/视觉评审的文字>；用户没有提出的要求不要硬加；');
  lines.push(`- category: 后面只能是 ${CATS.join('/')}；each 表示每个种类都至少达到该数量；`);
  lines.push('- 每个 water 点最后必须落在同一片连通的水面上；瀑布也给水面坐标；');
  lines.push('- tiles 每行写成「T1: 场所类型 | 本块任务」；分块设计师只看到这个 brief，不会看到整段全局要求，所以请在 brief 里写清本块负责什么、不负责什么；');
  lines.push(`- 留白块最多 ${blankTileLimit(tiles.length)} 块（总块数的 1/5 向下取整；当前共 ${tiles.length} 块）；留白块的场所类型必须写「留白」或「留白·名称」，brief 要明确“不放物件、不改地形”；不要把普通地块当留白，否则会被检查打回；`);
  lines.push('- terrain_goals 必须逐块写；非留白且有可改草地的块必须写实际改造动作（削平、抬高成台地、挖水池、做坡/台阶等），不能只写“保留山体/原地形”；只有留白块或确实没有可改草地的块才能写「保留原地形（原因：...）」；工具会检查；');
  lines.push('- 不要输出 objects、分块设计里的 terrain 段、物件 id；本阶段只写总平面和 terrain_goals。');
  return lines.join('\n');
}

function validatePlanZoneAssignments(state, out) {
  if (!state.concept?.approved) return;
  const zones = state.concept.zones || [];
  const expected = buildTileGrid(state.area, state.tileSize, null, state.tileLayout);
  const primaryCounts = new Map();
  for (const tile of expected) {
    const assignment = out.tileZones[tile.id];
    if (!assignment || !assignment.zoneId) {
      out.errors.push(`${tile.id} 缺少 tile_zones 的主分区归属；每个施工块必须声明一个已确认的主题区 Z# 和本块角色`);
      continue;
    }
    const zone = zones.find((entry) => entry.id === assignment.zoneId);
    if (!zone) {
      out.errors.push(`${tile.id} 的主分区 ${assignment.zoneId} 不在已确认的概念图中；只能从 ${zones.map((entry) => entry.id).join('、')} 中选择`);
      continue;
    }
    if (!assignment.role) out.errors.push(`${tile.id} 的 tile_zones 缺少本块角色（写成 \`${tile.id}: ${zone.id} | 角色\`）`);
    if (!rectsOverlap(zone.bounds, tile)) out.errors.push(`${tile.id} 的主分区 ${zone.id} 范围与这个施工块不相交；请分配一个覆盖本块的主题区，或先回到 pm_propose_concept 调整分区并重新确认`);
    primaryCounts.set(zone.id, (primaryCounts.get(zone.id) || 0) + 1);
  }
  for (const [zoneId, count] of primaryCounts) {
    if (count < 2) continue;
    const zone = zones.find((entry) => entry.id === zoneId);
    const missing = [];
    if (!zone.palette) missing.push('配色 palette');
    if (!zone.materials?.length) missing.push('材料 materials');
    if (!zone.keyElements?.length) missing.push('关键元素 keyElements');
    if (missing.length) {
      out.errors.push(`主题区 ${zone.id}「${zone.name}」主责 ${count} 个施工块，但已确认概念缺少共享风格契约（${missing.join('、')}）。请先回到 pm_propose_concept 补全并重新请用户确认，再提交总平面`);
    }
  }
  for (const id of Object.keys(out.tileZones)) {
    if (!expected.some((tile) => tile.id === id)) out.warnings.push(`tile_zones 里多出一个不存在的 ${id}，已忽略`);
  }
}

export function parsePlan(state, text) {
  const clean = String(text || '').replace(/```[a-z]*/gi, '').replace(/```/g, '');
  const lines = clean.split(/\r?\n/);
  const out = {
    title: '', theme: '', style: '',
    tiles: {}, tileBriefs: {}, tileZones: {}, terrainGoals: {}, routes: [], focal: [],
    requirements: { quotas: [], regions: [], water: [], review: [] },
    errors: [], warnings: [],
  };
  let section = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const title = /^title\s*[:：]\s*(.+)$/i.exec(line);
    if (title) { out.title = title[1].trim(); continue; }
    const style = /^style\s*[:：]\s*(.+)$/i.exec(line);
    if (style) { out.style = style[1].trim(); continue; }
    const theme = /^theme\s*[:：]\s*(.+)$/i.exec(line);
    if (theme) { out.theme = theme[1].trim(); continue; }
    if (/^tiles?\s*[:：]\s*$/i.test(line)) { section = 'tiles'; continue; }
    if (/^tile[_ ]?zones?\s*[:：]\s*$/i.test(line)) { section = 'tileZones'; continue; }
    if (/^routes?\s*[:：]\s*$/i.test(line)) { section = 'routes'; continue; }
    if (/^focal\s*[:：]\s*$/i.test(line)) { section = 'focal'; continue; }
    if (/^requirements?\s*[:：]\s*$/i.test(line)) { section = 'requirements'; continue; }
    if (/^(?:terrain[_ ]?goals?|地形目标)\s*[:：]\s*$/i.test(line)) { section = 'terrainGoals'; continue; }
    if (section === 'tiles') {
      const match = /^-?\s*(T\d+)\s*[:：]\s*(.+)$/i.exec(line);
      if (match) {
        const id = match[1].toUpperCase();
        const pieces = match[2].split('|');
        out.tiles[id] = pieces[0].trim();
        const brief = pieces.slice(1).join('|').trim();
        if (brief) out.tileBriefs[id] = brief;
      } else out.warnings.push(`总平面里这行看不懂，已跳过：${line}`);
    } else if (section === 'tileZones') {
      const match = /^-?\s*(T\d+)\s*[:：]\s*(.+)$/i.exec(line);
      if (match) {
        const id = match[1].toUpperCase();
        const pieces = match[2].split('|');
        out.tileZones[id] = { zoneId: pieces[0].trim(), role: pieces.slice(1).join('|').trim() };
      } else out.warnings.push(`tile_zones 里这行看不懂，已跳过：${line}`);
    } else if (section === 'terrainGoals') {
      const match = /^-?\s*(T\d+)\s*[:：]\s*(.+)$/i.exec(line);
      if (match) out.terrainGoals[match[1].toUpperCase()] = match[2].trim();
      else out.warnings.push(`地形目标行看不懂：${line}`);
    } else if (section === 'requirements') {
      const parts = line.replace(/^[-*]\s*/, '').split(/\s+/);
      const kind = parts[0].toLowerCase();
      if (kind === 'quota') {
        const key = parts[1] || '';
        const min = Number(parts[2]);
        const each = parts.slice(3).some((value) => /^each$/i.test(value));
        if (!key || !Number.isInteger(min) || min <= 0) { out.errors.push(`requirements quota 格式不对：${line}`); continue; }
        if (key.startsWith('category:')) {
          const cat = key.slice('category:'.length);
          if (!CATS.includes(cat)) { out.errors.push(`requirements quota 的分类不存在：${key}`); continue; }
        } else if (!BY_ID.has(key)) {
          out.errors.push(`requirements quota 的物件 id 不存在：${key}`);
          continue;
        }
        out.requirements.quotas.push({ key, min, each });
      } else if (kind === 'region') {
        const name = parts[1] || '';
        const rect = /^(-?\d+),(-?\d+)-(-?\d+),(-?\d+)$/.exec(parts[2] || '');
        const maxCells = parts[3] === undefined ? null : Number(parts[3]);
        if (!name || !rect) { out.errors.push(`requirements region 格式不对：${line}`); continue; }
        const region = { name, x1: +rect[1], y1: +rect[2], x2: +rect[3], y2: +rect[4], maxCells };
        if (region.x1 < state.area.x1 || region.y1 < state.area.y1 || region.x2 > state.area.x2 || region.y2 > state.area.y2) {
          out.errors.push(`requirements region 超出 area：${name}`);
        }
        if (maxCells !== null && (!Number.isFinite(maxCells) || maxCells <= 0)) out.errors.push(`region 最大格数不对：${line}`);
        out.requirements.regions.push(region);
      } else if (kind === 'water') {
        const name = parts[1] || '';
        const point = /^(-?\d+),(-?\d+)$/.exec(parts[2] || '');
        if (!name || !point) { out.errors.push(`requirements water 格式不对：${line}`); continue; }
        const water = { name, x: +point[1], y: +point[2] };
        if (water.x < state.area.x1 || water.y < state.area.y1 || water.x > state.area.x2 || water.y > state.area.y2) {
          out.errors.push(`requirements water 超出 area：${name}`);
        }
        out.requirements.water.push(water);
      } else if (kind === 'review') {
        const reviewText = line.replace(/^[-*]?\s*review\s+/i, '').trim();
        if (reviewText) out.requirements.review.push(reviewText);
      } else {
        out.warnings.push(`requirements 里这行看不懂：${line}`);
      }
    } else if (section === 'routes') {
      const match = /^(.+?)\s*[:：]\s*(.+)$/.exec(line);
      if (!match) { out.warnings.push(`路线行看不懂：${line}`); continue; }
      let body = match[2];
      const widthMatch = /width\s*(\d+)/i.exec(body);
      const width = widthMatch ? Math.max(1, Math.min(12, +widthMatch[1])) : 3;
      body = body.replace(/width\s*\d+/i, '');
      const typeMatch = /\b(path|water|road|wall)\b/i.exec(body);
      const type = typeMatch ? typeMatch[1].toLowerCase() : 'path';
      body = body.replace(/\b(path|water|road|wall)\b/i, '');
      const points = [...body.matchAll(/\(?\s*(-?\d+)\s*,\s*(-?\d+)\s*\)?/g)].map((point) => ({ x: +point[1], y: +point[2] }));
      if (points.length < 2) { out.warnings.push(`路线点少于 2 个：${line}`); continue; }
      out.routes.push({ name: match[1].trim(), width, type, points });
    } else if (section === 'focal') {
      const match = /^(.+?)\s*[:：]\s*(.+)$/.exec(line);
      if (!match) { out.warnings.push(`焦点行看不懂：${line}`); continue; }
      const nums = [...match[2].matchAll(/-?\d+/g)].map((value) => +value[0]);
      const radiusMatch = /radius\s*(\d+)/i.exec(match[2]);
      if (nums.length < 2) { out.warnings.push(`焦点缺少坐标：${line}`); continue; }
      out.focal.push({ name: match[1].trim(), x: nums[0], y: nums[1], radius: radiusMatch ? +radiusMatch[1] : 6 });
    }
  }
  const expected = buildTileGrid(state.area, state.tileSize, null, state.tileLayout);
  for (const tile of expected) {
    if (!(tile.id in out.tiles)) out.errors.push(`缺少 ${tile.id} 的用途`);
    if (!(tile.id in out.tileBriefs)) out.warnings.push(`${tile.id} 没有本块任务 brief，分块时只会看到场所类型`);
  }
  for (const id of Object.keys(out.tiles)) {
    if (!expected.some((tile) => tile.id === id)) out.warnings.push(`多出一个不存在的 ${id}，已忽略`);
  }
  for (const id of Object.keys(out.terrainGoals)) {
    if (!expected.some((tile) => tile.id === id)) out.warnings.push(`地形目标里多出一个不存在的 ${id}，已忽略`);
  }
  validatePlanZoneAssignments(state, out);
  if (state.terrain) {
    for (const tile of expected) {
      const kind = out.tiles[tile.id] || '';
      const brief = out.tileBriefs[tile.id] || '';
      if (planTileIsBlank(kind, brief)) continue;
      const goal = (out.terrainGoals[tile.id] || '').trim();
      if (!goal) {
        out.errors.push(`${tile.id} 缺少 terrain_goals 地形目标；非留白块必须写明实际改造动作或「保留原地形（原因）」`);
        continue;
      }
      if (tileEditableLandCount(state, tile) > 0 && !terrainGoalHasAction(goal)) {
        out.errors.push(`${tile.id} 有可改草地，但地形目标没有实际改造动作；不能只写保留原样，请写明削平、抬台地、挖水池、做坡等动作`);
      }
    }
  }
  const blankCount = expected.filter((tile) => planTileIsBlank(out.tiles[tile.id] || '', out.tileBriefs[tile.id] || '')).length;
  const maxBlank = blankTileLimit(expected.length);
  if (blankCount > maxBlank) {
    out.errors.push(`留白块有 ${blankCount} 块，超过上限 ${maxBlank} 块（总块数的 1/5 向下取整，当前共 ${expected.length} 块）；请给多出的留白块安排实际设计任务`);
  }
  for (const tile of expected) {
    const right = expected.find((other) => other.row === tile.row && other.col === tile.col + 1);
    const down = expected.find((other) => other.col === tile.col && other.row === tile.row + 1);
    const kind = out.tiles[tile.id] || '';
    if (right && kind && kind === (out.tiles[right.id] || '')) out.warnings.push(`${tile.id} 和 ${right.id} 类型相同，建议错开`);
    if (down && kind && kind === (out.tiles[down.id] || '')) out.warnings.push(`${tile.id} 和 ${down.id} 类型相同，建议错开`);
  }
  for (const route of out.routes) {
    for (const point of route.points) {
      if (point.x < state.area.x1 || point.y < state.area.y1 || point.x > state.area.x2 || point.y > state.area.y2) {
        out.errors.push(`路线 ${route.name} 的点 ${point.x},${point.y} 超出 area`);
      }
    }
  }
  for (const focal of out.focal) {
    if (focal.x < state.area.x1 || focal.y < state.area.y1 || focal.x > state.area.x2 || focal.y > state.area.y2) {
      out.errors.push(`焦点 ${focal.name} 超出 area`);
    }
  }
  return out;
}

export function tilePrompt(state, tile) {
  const contextBase = state.workBase || state.base;
  const loadMap = baseLoadMap(contextBase);
  const chunks = tileChunkInfo(tile, loadMap);
  const width = tile.x2 - tile.x1 + 1;
  const height = tile.y2 - tile.y1 + 1;
  const hx1 = Math.max(state.area.x1, tile.x1 - 2);
  const hy1 = Math.max(state.area.y1, tile.y1 - 2);
  const hx2 = Math.min(state.area.x2, tile.x2 + 2);
  const hy2 = Math.min(state.area.y2, tile.y2 + 2);
  const marks = new Set();
  for (const obj of contextBase.objects || []) {
    if (!obj || !obj.catalogId) continue;
    const item = BY_ID.get(obj.catalogId);
    for (let dy = 0; dy < (item ? item.h : 1); dy++) for (let dx = 0; dx < (item ? item.w : 1); dx++) marks.add(`${obj.x + dx},${obj.y + dy}`);
  }
  for (const landmark of state.base.landmarks || []) {
    const lx = Math.floor(Number(landmark.x));
    const ly = Math.floor(Number(landmark.y));
    const lw = Math.ceil(Number(landmark.width) || 1);
    const lh = Math.ceil(Number(landmark.height) || 1);
    for (let dy = 0; dy < lh; dy++) for (let dx = 0; dx < lw; dx++) marks.add(`${lx + dx},${ly + dy}`);
  }
  const crop = Core.cropText(contextBase, { x1: hx1, y1: hy1, x2: hx2, y2: hy2 }, marks);
  const routes = (state.plan?.routes || []).filter((route) => routeTouchesTile(route, tile));
  const focals = (state.plan?.focal || []).filter((focal) => focal.x >= tile.x1 - focal.radius && focal.x <= tile.x2 + focal.radius && focal.y >= tile.y1 - focal.radius && focal.y <= tile.y2 + focal.radius);
  const left = Math.min(...chunks.map((chunk) => chunk.left));
  const maxObjects = Math.max(4, Math.min(36, Math.floor(left / 300)));
  const terrainGoal = (tile.terrainGoal || '').trim();
  const terrainRequired = tileTerrainRequiresChange(state, tile);
  const blankTile = tileIsBlank(tile);
  const tileSurface = groundSurfaceCapacity(contextBase, tile);
  const tileSurfaceByHeight = Object.entries(tileSurface.byElevation).sort((a, b) => Number(a[0]) - Number(b[0])).map(([height, count]) => `${height}级${count}格`).join('、');
  const lines = [];
  lines.push(`# 大图分步 · 本块任务 ${tile.id}`);
  lines.push('你在做一张大图中的一块。只做这一块，不要改块外，不要放跨块物件。');
  lines.push('');
  lines.push(`area: ${tile.x1},${tile.y1}-${tile.x2},${tile.y2}（宽 ${width}，高 ${height}）`);
  lines.push(`本块类型：${tile.kind || '未指定'}；四周：上 ${neighborKind(state.tiles, tile, 0, -1)}，右 ${neighborKind(state.tiles, tile, 1, 0)}，下 ${neighborKind(state.tiles, tile, 0, 1)}，左 ${neighborKind(state.tiles, tile, -1, 0)}`);
  lines.push(`主题：${state.plan?.theme || '不限'}；风格：${state.plan?.style || '不限'}`);
  if (state.extra) lines.push(`用户额外要求：${state.extra}`);
  const overlappingZones = (state.concept?.zones || []).filter((zone) => rectsOverlap(zone.bounds, tile));
  const primaryZone = (state.concept?.zones || []).find((zone) => zone.id === tile.zoneId) || null;
  if (primaryZone) {
    lines.push('');
    lines.push('# 本块的主分区与整体角色（来自用户已确认的概念图和总平面）');
    lines.push(`主分区：${conceptZoneSummary(primaryZone)}；本块角色：${tile.zoneRole || '未指定'}`);
    const otherZones = overlappingZones.filter((zone) => zone.id !== primaryZone.id);
    if (otherZones.length) {
      lines.push(`本块范围还与 ${otherZones.map((zone) => `${zone.id}「${zone.name}」`).join('、')} 相交；这些是过渡/邻接参考，不要改变本块的主分区归属：`);
      for (const zone of otherZones) lines.push(`- ${conceptZoneSummary(zone)}`);
    }
    lines.push('同一主题区跨多块时，必须共享上述配色、材料、植物/花草、密度、母题与关键元素；本块只做局部的变化和衔接，不能自行换成另一套风格。');
    lines.push('');
    lines.push(`# 同主题区 ${primaryZone.id} 已完块的共享风格摘要（必须延续，不可另起一套）`);
    const prior = state.tiles.filter((entry) => entry.id !== tile.id && entry.status === 'ok' && entry.zoneId === primaryZone.id && !tileIsBlank(entry));
    if (prior.length) {
      for (const entry of prior) {
        const ids = tileUsedCatalogIds(state, entry);
        lines.push(`- ${entry.id}（${entry.zoneRole || '同区已完块'}）：已用目录物件 ${ids.length} 种——${ids.length ? usageSummaryText(ids) : '未记录到目录物件'}。`);
      }
      lines.push(`请先对照 ${primaryZone.id} 的共享契约和上面的已用物件，再决定本块的色彩、铺装、植物/母题与密度；局部需要变化时说明角色的差异，不要无故改掉整套风格。`);
    } else {
      lines.push(`- 目前没有同主题区已接受的施工块。你是 ${primaryZone.id} 的首个落地块，请把共享配色、材料、关键元素与密度作为后续同区施工块的风格基准。`);
    }
  } else if (overlappingZones.length) {
    lines.push('');
    lines.push('# 本块所在的主题分区（来自用户已确认的概念图；主题区可以跨多个施工块）');
    for (const zone of overlappingZones) lines.push(`- ${conceptZoneSummary(zone)}${zone.role ? `；角色：${zone.role}` : ''}`);
    lines.push('同一主题区跨多块时，必须共享上述配色、材料、植物/花草、密度和关键元素；本块只做局部的变化和衔接。不要自行更换为另一套风格。');
  }
  lines.push(`本块任务（来自总平面）：${tile.brief || '按本块类型设计；全局配额由别的块负责，本块不要重复整颗星球的指标。'}`);
  lines.push('全局配额/水系统由总平面统一分配并在全图检查时核对；本块只做上面的任务，不要重复其他块的内容。');
  lines.push(`本块地形目标（来自总平面）：${terrainGoal || (blankTile ? '留白块；保留原地形' : '本块没有可改草地；保留原地形')}`);
  if (terrainRequired) {
    lines.push(`地形是本块设计的一部分，而且该目标要求实际改造：必须在 terrain 段落实上述动作，实际改动至少 ${MIN_TERRAIN_CHANGE} 格；只摆物件、terrain 为空或改动不足会被检查打回。海#、沙滩,、边界不能改。请先设计地形，再摆物件。`);
  } else {
    lines.push('本块无需改造地形，可以省略 terrain；如果仍要改，只允许在草地（.）内改，不能动海#、沙滩,、边界。');
  }
  const scopedRevision = state.revisionScope && Array.isArray(state.revisionScope.tileIds) && state.revisionScope.tileIds.includes(tile.id);
  if (scopedRevision) {
    lines.push(`【局部修订·硬约束】用户已确认本次只修订 ${state.revisionScope.area}（本块 ${tile.id} 内）。只能改变该范围以内的地形和物件 footprint；范围之外每格地形、每个既有物件必须与当前已接受底图完全一致，否则 pm_submit_tile 会拒绝整块且不合并。`);
    lines.push('下面是当前已接受版本的完整本块回复。请只修改修订范围内需要变化的部分，其他行/物件原样保留，然后提交完整的本块回复（不要只交差异片段）：');
    lines.push('```');
    lines.push(tile.reply || '');
    lines.push('```');
  } else if (tile.status === 'ok') lines.push('【覆盖重做】本块之前已经合并过一版；请输出一份全新的完整本块设计来覆盖旧版，不要沿用旧版物件。');
  lines.push('题图：下面是本块及外围 2 格的文字地形图；只有本块 area 可改，外围只作参考。');
  lines.push(`【本块地表统计】按当前已接受底图、未扣已有物件占地：可摆单格的地表 ${tileSurface.groundCells}/${tileSurface.totalCells} 格（${tileSurface.groundPercent}%）；低地.含内部null共 ${tileSurface.flatGroundCells} 格（高程0）、高地台地 ${tileSurface.elevatedGroundCells} 格；水/非可部署区不可摆 ${tileSurface.unavailableCells} 格；按高程：${tileSurfaceByHeight || '无'}。这是单格表面上限；多格物件要自己找连续同一高程且没被占用的整块占地。`);
  lines.push(placementSurveyText(placementSurvey(contextBase, tile, 4)));
  lines.push(aestheticGuardrailText());
  if ((state.plan?.routes || []).some((route) => routeTouchesTile(route, tile))) lines.push(roadCrossingGuideText());
  lines.push(highlandLegendText());
  lines.push('');
  lines.push('# 本块设计规则');
  lines.push('先定主题和一条主动线；地面（台地/水面/坡）是主体，再铺装，最后放物件；成对的东西严格对称；颜色和系列协调；留白要有用途；至少用 5 种不同物件，不要铺满。');
  lines.push('物件占地必须全部位于同一高程的无水地面且整块形状都放得下：细图里同一连续数字（例如2×2全覆盖7）就是合法的高台平地，不是只有"1"或"."才能放；数字1–8都是草地台面高程。不能压地标/已有物件；地形成片；不要堵住路线。');
  lines.push(`本块相关地标（不能占用）：${landmarkSummary(state.base, tile)}`);
  lines.push(`当前可用分类：${availableCategoryText()}`);
  lines.push('可用物件 id 请用 pm_catalog 工具查询；不要猜 id，不要使用不存在的 id。');
  lines.push('');
  lines.push('【区块载荷】每个物件会把完整 load 记到它碰到的每个 16×16 区块：');
  for (const chunk of chunks) lines.push(`  ${chunk.label}：${Math.round(chunk.load)} / 10000，剩 ${Math.round(chunk.left)}`);
  lines.push(`本块建议最多 ${maxObjects} 件；尽量避开区块线，跨区块会双倍占载。`);
  if (routes.length) {
    lines.push('');
    lines.push('【全局路线】这些是骨架，不能改中心线/宽度；只做穿过本块的部分，保证连续：');
    for (const route of routes) lines.push(`  ${route.name} width ${route.width} ${route.type}：${route.points.map((point) => `(${point.x},${point.y})`).join(' -> ')}`);
  }
  if (focals.length) {
    lines.push('');
    lines.push(`【焦点】${focals.map((focal) => `${focal.name}（${focal.x},${focal.y}，半径 ${focal.radius}）`).join('；')}`);
  }
  lines.push('');
  lines.push('【当前地形】含外围 2 格只读邻接；o 是地标/已有物件，禁止放置：');
  lines.push('```');
  lines.push(crop);
  lines.push('```');
  const routeCells = routeCellsForTile(state, tile);
  if (routeCells.size) {
    lines.push('');
    lines.push('【路线走廊】R=街道/河流骨架（工具已按全局路线栅格化），只在本块内；不要把 R 堵死：');
    lines.push('```');
    for (let y = tile.y1; y <= tile.y2; y++) {
      let row = '';
      for (let x = tile.x1; x <= tile.x2; x++) row += routeCells.has(`${x},${y}`) ? 'R' : '.';
      lines.push(row);
    }
    lines.push('```');
  }
  lines.push('');
  lines.push('【输出格式】只输出一个代码块，不要解释，不要用 JSON。');
  lines.push(`title: ${state.plan?.title || '一块'} · ${tile.id}`);
  lines.push(`area: ${tile.x1},${tile.y1}-${tile.x2},${tile.y2}`);
  lines.push('terrain:');
  lines.push('  # 类型：flat=削平/清除该格地形层（恢复为空白；也可写 blank、null、empty），mountain 1-9=堆山/台地，water 0-9=挖水池/水面');
  lines.push(`  # 示例：rect ${tile.x1},${tile.y1}-${Math.min(tile.x1 + 3, tile.x2)},${Math.min(tile.y1 + 3, tile.y2)} flat`);
  lines.push(`  # 示例：rect ${tile.x1},${tile.y1}-${Math.min(tile.x1 + 3, tile.x2)},${Math.min(tile.y1 + 3, tile.y2)} mountain 1`);
  lines.push(`  # 示例：rect ${tile.x1},${tile.y1}-${Math.min(tile.x1 + 3, tile.x2)},${Math.min(tile.y1 + 3, tile.y2)} water 0`);
  lines.push('  # 只写本块内要改的 rect/cell；没写的保持原样，不要输出整张网格');
  lines.push('objects:');
  lines.push('  每行一个：物件id x y 旋转(0-3)');
  lines.push('');
  lines.push('【硬性要求】');
  lines.push('- 所有物件占地必须完全在 area 内，不能跨出本块；');
  lines.push('- 不能压地标/已有物件（图中 o）；一个物件整个占地内所有格子必须是相同地形码（全部同一数字或全"."），不能跨不同数字（那是跨高度/台阶），且不能有任何水格；高台（如成片7/8）是同高可摆地面，不是不可建。');
  lines.push(`- ${BEACH_RULE}`);
  lines.push('- 路线穿过的地方要留出道路/空地，不能堵死；');
  if (terrainRequired) lines.push(`- 本块地形目标必须实际落地：terrain 改动至少 ${MIN_TERRAIN_CHANGE} 格，不能只摆物件；`);
  lines.push('- 只能使用目录里的真实 id；先用 pm_catalog 查询；');
  lines.push('- id 连前缀一起原样复制，不要改 furniture-/decoration-/building- 等前缀；');
  lines.push('- 不要把同一个物件铺满整块，至少用 5 种不同物件。');
  return lines.join('\n');
}

export { BEACH_RULE, MIN_TERRAIN_CHANGE };

/**
 * Accept plain-language "restore this cell to blank" aliases in terrain commands.
 * The bundled official parser implements blank removal as its existing `flat` token
 * (terrainTokenFor('flat') -> null); keep the parser untouched and normalize only
 * the cell/rect verb inside an explicit terrain section.
 */
export function normalizeTerrainRestoreAliases(text) {
  let inTerrain = false;
  return String(text || '').split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (/^terrain\s*:/i.test(trimmed)) { inTerrain = true; return line; }
    if (/^(title|area|objects)\s*:/i.test(trimmed)) { inTerrain = false; return line; }
    if (!inTerrain || !/^(cell|rect)\b/i.test(trimmed)) return line;
    return line.replace(/\s+(?:blank|null|empty|none|clear|空白|留空|清空|清除)\s*$/i, ' flat');
  }).join('\n');
}

/** Describe the accepted selection for adaptive 3D regional framing. */
export function regionalFocusForState(state) {
  const area = state?.area; const workBase = state?.workBase;
  if (!area || !workBase?.tokens || !workBase?.width || !workBase?.height) return null;
  let minElevation = Infinity, maxElevation = -Infinity;
  for (let y = Math.max(0, area.y1); y <= Math.min(workBase.height - 1, area.y2); y++) {
    for (let x = Math.max(0, area.x1); x <= Math.min(workBase.width - 1, area.x2); x++) {
      const token = Core.parseToken(workBase.tokens[y * workBase.width + x]);
      if (!token || !Number.isFinite(token.elevation)) continue;
      minElevation = Math.min(minElevation, token.elevation); maxElevation = Math.max(maxElevation, token.elevation);
    }
  }
  const hasTerrain = Number.isFinite(minElevation);
  return {
    projectId: state.id,
    centerX: (area.x1 + area.x2) / 2, centerY: (area.y1 + area.y2) / 2,
    width: workBase.width, height: workBase.height,
    selectionWidth: area.x2 - area.x1 + 1, selectionHeight: area.y2 - area.y1 + 1,
    relief: hasTerrain ? Math.max(0, maxElevation - 1, maxElevation - minElevation) : 0,
  };
}

/** Removing newly filled terrain is repair, not a terrain design edit; allow it only on pristine-blank cells. */
export function isAllowedBlankRestoration(state, workBase, edit) {
  if (!edit || edit.type !== 'flat' || !MAPS?.[workBase?.templateId]) return false;
  const template = MAPS[workBase.templateId];
  const original = Core.rleDecode(template.cells);
  for (let y = edit.y1; y <= edit.y2; y++) for (let x = edit.x1; x <= edit.x2; x++) {
    if (x < 0 || y < 0 || x >= workBase.width || y >= workBase.height) return false;
    const index = y * workBase.width + x;
    if (workBase.zones?.[index] !== 2) return false;
    if (workBase.tokens?.[index] == null) return false;
    if (Core.parseToken(original[index]) !== null) return false;
  }
  return true;
}

export function tileCandidate(state, workBase, tile, text) {
  const result = { errors: [], warnings: [], applied: null, terrainChanged: 0 };
  if (!text || !text.trim()) {
    result.errors.push('本块回答为空');
    return result;
  }
  const design = Core.parseReply(normalizeTerrainRestoreAliases(text), { mapWidth: state.base.width, mapHeight: state.base.height, terrainAllowed: true });
  const errors = [...(design.errors || [])];
  const warnings = [...(design.warnings || [])];
  if (state.terrain !== true && (design.terrainRows || design.terrainEdits)) {
    const restoreOnly = !design.terrainRows && Array.isArray(design.terrainEdits) && design.terrainEdits.length > 0 && design.terrainEdits.every((edit) => isAllowedBlankRestoration(state, workBase, edit));
    if (!restoreOnly) {
      design.terrainRows = null; design.terrainEdits = null;
      errors.push('这次不允许改地形，但回复里出现了 terrain 段；只有把原先为空白、后被填上的格子恢复为 blank/flat 才可作为修复放行');
    }
  }
  if (!design.area || design.area.x1 !== tile.x1 || design.area.y1 !== tile.y1 || design.area.x2 !== tile.x2 || design.area.y2 !== tile.y2) {
    errors.push(`area 必须是 ${tileBoundsText(tile)}，不能改成本块以外`);
  }
  if (errors.length) {
    result.errors = [...new Set(errors)];
    result.warnings = [...new Set(warnings)];
    return result;
  }
  const applied = Core.applyDesign(workBase, design, CATALOG);
  errors.push(...applied.errors);
  warnings.push(...applied.warnings);
  const terrainChanged = countTileTerrainChanges(state, workBase.tokens, applied.tokens, tile);
  result.terrainChanged = terrainChanged;
  if (state.terrain && !tileIsBlank(tile) && tileEditableLandCount(state, tile) > 0) {
    const goal = (tile.terrainGoal || '').trim();
    if (!terrainGoalHasAction(goal)) {
      errors.push('本块地形目标缺少实际改造动作；请回到总平面检查并为它写 terrain_goals（留白块或没有可改草地的块除外）');
    } else if (terrainChanged < MIN_TERRAIN_CHANGE) {
      errors.push(`本块地形目标要求实际改造，但这次只改动了 ${terrainChanged} 格，至少需要 ${MIN_TERRAIN_CHANGE} 格；请按地形目标先改地形，再摆物件`);
    }
  }
  const loadMap = baseLoadMap(workBase);
  const added = new Map();
  for (const obj of applied.objects || []) {
    const item = BY_ID.get(obj.catalogId);
    if (!item) continue;
    const keys = chunksOfRect(obj.x, obj.y, item.w, item.h);
    if (keys.size > 1) warnings.push(`「${obj.catalogId}」@${obj.x},${obj.y} 跨 ${keys.size} 个区块，载荷 ×${keys.size}`);
    for (const key of keys) added.set(key, (added.get(key) || 0) + (Number(item.load) || 0));
  }
  for (const [key, load] of added) {
    const before = loadMap.get(key) || 0;
    if (before + load > CHUNK_LOAD_LIMIT) {
      const [cx, cy] = key.split(',').map(Number);
      errors.push(`区块 ${chunkLabel(cx, cy)} 载荷会到 ${Math.round(before + load)}，超过 10000；请减件或换轻的`);
    }
  }
  warnings.push(...bigCoverageWarnings(state, tile, applied.objects || [], workBase.objects || []));
  if ((state.plan?.routes || []).some((route) => routeTouchesTile(route, tile) && route.type !== 'water')
    && !(applied.objects || []).some((obj) => (BY_ID.get(obj.catalogId) || {}).cat === 'road')) {
    warnings.push('路线穿过本块，但没有放道路/铺装物件，可能接不上');
  }
  const usedIds = new Set((workBase.objects || []).map((obj) => obj && obj.id).filter(Boolean));
  applied.objects.forEach((obj, index) => {
    let n = index + 1;
    let id = `big-${tile.id}-${n}`;
    while (usedIds.has(id)) id = `big-${tile.id}-${++n}`;
    usedIds.add(id);
    obj.id = id;
  });
  result.errors = [...new Set(errors)];
  result.warnings = [...new Set(warnings)];
  result.applied = applied;
  return result;
}

function replayProject(state, targetId = null, targetText = null) {
  let workBase = cloneBase(state.base);
  const results = {};
  for (const tile of state.tiles) {
    const isTarget = tile.id === targetId;
    if (!isTarget && tile.status !== 'ok') continue;
    const text = isTarget ? targetText : tile.reply;
    const result = tileCandidate(state, workBase, tile, text);
    results[tile.id] = result;
    if (result.errors.length) return { ok: false, failedTileId: tile.id, targetResult: result, results };
    workBase.tokens = result.applied.tokens;
    workBase.objects = workBase.objects.concat(result.applied.objects);
  }
  return { ok: true, workBase, results };
}

function waterInfo(base) {
  const water = new Set();
  for (let i = 0; i < base.tokens.length; i++) {
    const token = base.tokens[i];
    if (token && token[0] === 't' && token[1] === '2') water.add(i);
  }
  const comp = new Map();
  let next = 0;
  for (const start of water) {
    if (comp.has(start)) continue;
    const stack = [start];
    comp.set(start, next);
    while (stack.length) {
      const index = stack.pop();
      const x = index % base.width;
      const y = Math.floor(index / base.width);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= base.width || ny >= base.height) continue;
        const ni = ny * base.width + nx;
        if (water.has(ni) && !comp.has(ni)) { comp.set(ni, next); stack.push(ni); }
      }
    }
    next++;
  }
  return { water, comp };
}

function checkBigRequirements(state, issues) {
  const req = state.plan?.requirements;
  if (!req) return;
  const counts = new Map();
  for (const obj of state.workBase.objects) counts.set(obj.catalogId, (counts.get(obj.catalogId) || 0) + 1);
  for (const quota of req.quotas || []) {
    if (quota.key.startsWith('category:')) {
      const cat = quota.key.slice('category:'.length);
      const ids = CATALOG.filter((item) => item.cat === cat).map((item) => item.id);
      if (!ids.length) { issues.push(['err', `配额分类不存在：${quota.key}`]); continue; }
      if (quota.each) {
        const missing = ids.filter((id) => (counts.get(id) || 0) < quota.min);
        if (missing.length) issues.push(['err', `配额 ${quota.key}：每个种类至少 ${quota.min}，还缺 ${missing.slice(0, 8).join('、')}${missing.length > 8 ? ` 等 ${missing.length} 种` : ''}`]);
        else issues.push(['ok', `配额 ${quota.key}：每个种类 ≥ ${quota.min}`]);
      } else {
        const total = ids.reduce((sum, id) => sum + (counts.get(id) || 0), 0);
        issues.push([total < quota.min ? 'err' : 'ok', `配额 ${quota.key}：共 ${total} / ${quota.min}`]);
      }
    } else {
      const total = counts.get(quota.key) || 0;
      issues.push([total < quota.min ? 'err' : 'ok', `配额 ${quota.key}：${total} / ${quota.min}`]);
    }
  }
  for (const region of req.regions || []) {
    const area = (region.x2 - region.x1 + 1) * (region.y2 - region.y1 + 1);
    if (region.maxCells && area > region.maxCells) issues.push(['err', `区域「${region.name}」面积 ${area}，超过 ${region.maxCells} 格`]);
    else issues.push(['ok', `区域「${region.name}」：${area} 格${region.maxCells ? ` / ${region.maxCells}` : ''}`]);
  }
  if (req.water && req.water.length) {
    const info = waterInfo(state.workBase);
    const components = new Set();
    let bad = 0;
    for (const feature of req.water) {
      const index = feature.y * state.workBase.width + feature.x;
      if (!info.water.has(index)) {
        issues.push(['err', `水景「${feature.name}」@${feature.x},${feature.y} 不是水面`]);
        bad++;
      } else components.add(info.comp.get(index));
    }
    if (!bad) {
      if (components.size > 1) issues.push(['err', `水景点没有连成同一片水（${components.size} 个独立水体）`]);
      else issues.push(['ok', `水景：${req.water.map((feature) => feature.name).join('、')} 连成同一片水`]);
    }
  }
  for (const text of req.review || []) issues.push(['warn', `需人工/视觉评审：${text}`]);
}

function preflightIssueText(issue) {
  if (issue.issue === 'covered') return '被地标覆盖';
  if (issue.issue === 'overlapping') return '与其他物件/铺装叠压';
  return '不满足线上摆放规则';
}
function preflightRuleLabel(issue) {
  return PREFLIGHT_RULE_LABELS[issue.rule] || (issue.rule ? (issue.ruleText || issue.rule) : '未知规则');
}
export function preflightErrorLines(result) {
  if (!result) return [];
  if (!result.ok) return [`线上兼容预检无法读取存档：${result.error || 'import-failed'}${result.message ? ` — ${result.message}` : ''}`];
  const info = result.info || {};
  const report = result.report || { objects: [], terrain: [], landmarks: [] };
  const lines = [];
  if (result.asksRepair) {
    lines.push(`线上兼容预检（官方 ${info.version || ''}）发现 ${report.objects.length} 个物件需要修复${report.terrain.length ? `，另有 ${report.terrain.length} 格地形需要修复` : ''}。`);
  }
  for (const object of report.objects.slice(0, 80)) {
    let line = `- ${object.id || '(无id)'} ${object.catalogId} @${object.x},${object.y}：${preflightIssueText(object)}（${preflightRuleLabel(object)}${object.rule ? `，${object.rule}` : ''}）`;
    if (object.landmark) line += `；地标：${object.landmark}`;
    const proposal = object.proposal;
    if (proposal && proposal.to) line += `；建议移到 (${proposal.to.x},${proposal.to.y})`;
    else if (proposal && proposal.kind === 'no-place') line += '；没有可用位置，建议删除或重做';
    lines.push(line);
  }
  if (report.objects.length > 80) lines.push(`- 其余 ${report.objects.length - 80} 个物件未展开。`);
  for (const dropped of (result.droppedObjects || []).slice(0, 40)) {
    const reason = dropped.reason === 'bad-rotation' ? '旋转值不是 0/90/180/270'
      : dropped.reason === 'missing-catalog-id' ? '缺少 catalogId' : '坐标、尺寸、物品或字段不合法，官方读取时丢弃';
    lines.push(`- 未写入：${dropped.id || '(无id)'} ${dropped.catalogId || ''} @${dropped.x},${dropped.y}：${reason}`);
  }
  if ((result.droppedObjects || []).length > 40) lines.push(`- 另有 ${result.droppedObjects.length - 40} 条未写入记录。`);
  for (const duplicate of (result.duplicateIds || []).slice(0, 40)) lines.push(`- 重复物件 id：${duplicate.id} 出现 ${duplicate.count} 次；请统一重命名后重新导出。`);
  if (report.terrain.length) {
    const shown = report.terrain.slice(0, 30).map((entry) => `${entry.x},${entry.y}`).join('、');
    lines.push(`- 地形需要恢复/修复 ${report.terrain.length} 格${shown ? `（如 ${shown}${report.terrain.length > 30 ? ' …' : ''}）` : ''}。`);
  }
  const remainingKeys = Object.keys(result.remaining || {});
  if (remainingKeys.length) lines.push(`- 修复后仍有 ${remainingKeys.length} 个物件没有通过规则：${remainingKeys.slice(0, 20).join('、')}`);
  if (result.illegalTerrainCount) lines.push(`- 修复后仍有 ${result.illegalTerrainCount} 格非法地形。`);
  if (result.checkError) lines.push(`- 预检检查异常：${result.checkError}`);
  return lines;
}

export function finalIssues(state) {
  const issues = [];
  const pending = state.tiles.filter((tile) => tile.status === 'pending').length;
  const failed = state.tiles.filter((tile) => tile.status === 'error').length;
  if (pending) issues.push(['err', `还有 ${pending} 块没有完成`]);
  if (failed) issues.push(['err', `还有 ${failed} 块是错误状态`]);
  if (!state.workBase) return issues;
  const idCounts = new Map();
  for (const obj of state.workBase.objects || []) if (obj && obj.id) idCounts.set(obj.id, (idCounts.get(obj.id) || 0) + 1);
  const duplicateIds = [...idCounts].filter(([, count]) => count > 1).map(([id]) => id);
  if (duplicateIds.length) issues.push(['err', `全图有 ${duplicateIds.length} 个重复物件 id：${duplicateIds.slice(0, 10).join('、')}${duplicateIds.length > 10 ? ' 等' : ''}；必须先修正`]);
  const loadMap = baseLoadMap(state.workBase);
  for (const [key, load] of loadMap) {
    if (load > CHUNK_LOAD_LIMIT) {
      const [cx, cy] = key.split(',').map(Number);
      issues.push(['err', `区块 ${chunkLabel(cx, cy)} 载荷 ${Math.round(load)} 超过 10000`]);
    }
  }
  const newObjects = state.workBase.objects.slice((state.base.objects || []).length);
  for (const obj of newObjects) {
    const item = BY_ID.get(obj.catalogId);
    if (!item) continue;
    const touched = state.tiles.filter((tile) => obj.x <= tile.x2 && obj.y <= tile.y2 && obj.x + item.w - 1 >= tile.x1 && obj.y + item.h - 1 >= tile.y1);
    if (touched.length > 1) issues.push(['err', `「${obj.catalogId}」@${obj.x},${obj.y} 跨 ${touched.length} 个设计块`]);
  }
  const seen = new Set();
  const allObjects = state.workBase.objects || [];
  for (const obj of allObjects) seen.add(`${Math.floor((obj.x + 0.5) / 8)},${Math.floor((obj.y + 0.5) / 8)}`);
  const blockedBlocks = mapBlockedCells(state);
  let emptyBlocks = 0;
  const emptySamples = [];
  for (let by = Math.floor(state.area.y1 / 8); by <= Math.floor(state.area.y2 / 8); by++) {
    for (let bx = Math.floor(state.area.x1 / 8); bx <= Math.floor(state.area.x2 / 8); bx++) {
      const cx = bx * 8 + 4;
      const cy = by * 8 + 4;
      if (cx < state.area.x1 || cx > state.area.x2 || cy < state.area.y1 || cy > state.area.y2) continue;
      if (!blockCenterBuildable(state.base, blockedBlocks, cx, cy)) continue;
      if (!seen.has(`${bx},${by}`)) {
        emptyBlocks++;
        if (emptySamples.length < 6) emptySamples.push(`${bx * 8},${by * 8}`);
      }
    }
  }
  if (emptyBlocks) issues.push(['warn', `全图有 ${emptyBlocks} 个可建 8×8 子块没有任何物件（如 ${emptySamples.join('、')}）`]);
  for (const focal of state.plan?.focal || []) {
    const has = allObjects.some((obj) => Math.hypot(obj.x - focal.x, obj.y - focal.y) <= focal.radius + 2);
    if (!has) issues.push(['warn', `焦点「${focal.name}」附近没有物件`]);
  }
  const roadCells = new Set();
  for (const obj of allObjects) {
    const item = BY_ID.get(obj.catalogId);
    if (!item || (item.cat !== 'road' && item.cat !== 'bridge')) continue;
    for (let dy = 0; dy < item.h; dy++) for (let dx = 0; dx < item.w; dx++) roadCells.add(`${obj.x + dx},${obj.y + dy}`);
  }
  for (const route of state.plan?.routes || []) {
    let missing = 0;
    for (let i = 0; i < route.points.length - 1; i++) {
      const a = route.points[i];
      const b = route.points[i + 1];
      const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
      for (let s = 0; s <= steps; s += 2) {
        const x = Math.round(a.x + (b.x - a.x) * s / steps);
        const y = Math.round(a.y + (b.y - a.y) * s / steps);
        if (route.type === 'water') {
          const token = state.workBase.tokens[y * state.base.width + x];
          if (!token || token[0] !== 't' || token[1] !== '2') missing++;
        } else {
          let found = false;
          for (let dy = -2; dy <= 2 && !found; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              if (roadCells.has(`${x + dx},${y + dy}`)) { found = true; break; }
            }
          }
          if (!found) missing++;
        }
      }
    }
    if (missing) issues.push(['warn', `路线「${route.name}」有 ${missing} 个采样点没接上（缺道路/水面）`]);
  }
  const style = zoneStyleAudit(state);
  if (style) for (const warning of style.warnings) issues.push(['warn', warning]);
  for (const seam of seamAudit(state)) {
    if (seam.roadGaps > 0) issues.push(['warn', `同主题区接缝 ${seam.pair}（${seam.zoneId}）有 ${seam.roadGaps} 行/列道路只出现在边界一侧，可能接不上；请复核铺装连续性（非阻断）`]);
  }
  checkBigRequirements(state, issues);
  return issues;
}

export function runFinalCheck(state) {
  const rawIssues = finalIssues(state);
  const localErrors = rawIssues.filter(([level]) => level === 'err').length;
  let preflight = null;
  if (!localErrors) {
    const save = stableFinalSave(state);
    preflight = preflightSave(save);
    if (!preflight.valid) {
      const lines = preflightErrorLines(preflight);
      for (const line of lines) rawIssues.push(['err', line]);
      if (!lines.length) rawIssues.push(['err', '官方兼容预检未通过']);
    } else {
      rawIssues.push(['ok', `✓ 线上兼容预检通过（官方 ${preflight.info?.version || ''}）`]);
    }
  }
  const errorCount = rawIssues.filter(([level]) => level === 'err').length;
  const ok = errorCount === 0;
  return { ok, issues: rawIssues.map(([level, text]) => ({ level, text })), preflight, save: ok ? stableFinalSave(state) : null };
}

/** Keep repeated whole-map checks on the same tile replies byte-identical. */
function stableFinalSave(state) {
  const save = buildSaveWithFootprints(state.workBase);
  save.metadata = { ...(save.metadata || {}), savedAt: state.candidateTimestamp || state.createdAt };
  return save;
}

/* ── state store ───────────────────────────────────────────────────── */

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
function sha256File(file) {
  return sha256(fs.readFileSync(file));
}
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
}
function parseArea(value, width, height) {
  if (value == null || value === '') return { x1: 0, y1: 0, x2: width - 1, y2: height - 1 };
  let match;
  if (typeof value === 'string') match = /^\s*(\d+)\s*,\s*(\d+)\s*[-–—~]\s*(\d+)\s*,\s*(\d+)\s*$/.exec(value);
  else if (Array.isArray(value) && value.length === 4) return parseArea(value.join(','), width, height);
  else if (value && typeof value === 'object') return parseArea(`${value.x1},${value.y1}-${value.x2},${value.y2}`, width, height);
  if (!match) throw new Error('area must look like "x1,y1-x2,y2" (integers).');
  const area = { x1: +match[1], y1: +match[2], x2: +match[3], y2: +match[4] };
  if (area.x1 > area.x2 || area.y1 > area.y2) throw new Error('area 的右下角要在左上角的右下方');
  if (area.x1 < 0 || area.y1 < 0 || area.x2 >= width || area.y2 >= height) throw new Error(`area 超出地图范围（0..${width - 1}, 0..${height - 1}）`);
  return area;
}
function normalizeProjectId(value) {
  if (!value) return `map-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(2).toString('hex')}`;
  const id = String(value).trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(id)) throw new Error('projectId 只能包含字母、数字、下划线和连字符（1–48 个字符）');
  return id;
}
function defaultNextAction(state) {
  const auth = normalizeAuthorization(state.authorization);
  const life = projectLifecycleOf(state);
  if (life.status === 'archived') return '项目已归档（只读）。归档不删除任何文件、不关闭会话也不改变 library/最终成图；停止一切修改/施工/验收/保存。仅当用户明确要求恢复时调用 pm_project_lifecycle({action:"unarchive",note:"引用用户明确决定"})，恢复后按原 phase 继续。';
  if (life.status === 'paused') return '项目已暂停：停止概念/计划/施工/预览/验收/保存等改动，已有进度保留。仅当用户明确要求继续时调用 pm_project_lifecycle({action:"resume",note:"引用用户明确决定"})，之后按原 phase 继续。';
  if (state.revisionScope && Array.isArray(state.revisionScope.tileIds) && state.revisionScope.tileIds.length) {
    return `A user-confirmed same-project revision scope is recorded: ${state.revisionScope.area} (tiles ${state.revisionScope.tileIds.join(', ')}). Call pm_tile_task with one of those tileIds (not pm_start_work), keep every terrain cell and object outside the scope identical to the current accepted map, submit the complete tile reply, then rerun pm_final_check, pm_preview_3d, pm_record_review and pm_finalize. Do not reuse the old acceptance or save before the user accepts the new candidate.`;
  }
  if (auth.revokedAt && ['plan', 'plan-review', 'tiles', 'tiles_ready'].includes(state.phase)) return `用户已撤销地图修改授权（${auth.revokeNote || '未附说明'}）。停止后续 approvePlan/tileTask/submitTile/finalCheck；已接受的施工块和既有成图保持原样、不回滚，也不要调用 saveWork。若用户重新明确授权，可用 pm_edit_authorization grant 记录新的 editLevel/saveMode 后再继续。`;
  if (state.phase === 'closed') return 'work session closed — call pm_library_list before starting another task';
  if (state.phase === 'concept') return 'Before any plan, catalog or tile work: propose a structured theme-zone concept with pm_propose_concept (zones with sizes/bounds/role/style/palette/materials/keyElements/density/motifs, main routes and nodes). Then show the generated concept image to the user and ask for feedback. Do not call pm_plan_task, pm_catalog or edit the map yet.';
  if (state.phase === 'concept-review') return 'Show the generated concept image from state.concept.imagePath in a user-visible reply and ask the user whether the layout, relative zone sizes and themes are right. Only after explicit approval call pm_approve_concept. If the user asks for changes, call pm_propose_concept again and redraw; do not start planning or tile work.';
  if (!state.plan) return 'Suggested next action, only if the user has authorized this stage: call pm_plan_task, write the total plan, then call pm_submit_plan. A status/check/finalize-only request does not authorize authoring a plan.';
  if (auth.editLevel === 'advise_only') return 'ADVICE ONLY: this project\'s map-edit authorization is advise_only (只给建议不改). The concept/plan is advice only; do NOT call pm_approve_plan, pm_tile_task, pm_submit_tile, pm_final_check or pm_save_work, and do not modify the map. Present the suggestion to the user. Only after the user explicitly grants a new editLevel via pm_edit_authorization may map work continue.';
  if (state.phase === 'plan-review') return 'The plan passed validation but is NOT approved for construction. Present the theme, zoning and tile count to the user and ask whether to proceed. Only after the user explicitly approves call pm_approve_plan. If they request changes, revise the plan and call pm_submit_plan again. Do not generate tiles before approval.';
  const pending = state.tiles.filter((tile) => tile.status !== 'ok');
  const stageStatus = stageCheckStatus(state);
  if (!pending.length && stageStatus.openRevise && stageStatus.newSinceLast >= 1) return `The last stage self-check recorded revise. Before pm_final_check, verify the fixes by calling pm_stage_preview({projectId:"${state.id}"}) and then pm_stage_review with a pass; do not reuse the old revise preview.`;
  if (pending.length && stageStatus.due) return `Stage self-check is due (${stageStatus.reason}) after the currently accepted tiles. Before continuing the remaining tiles, call pm_stage_preview({projectId:"${state.id}"}), inspect the real official-site 3D image(s), then call pm_stage_review with the five-item checklist. If it records revise, fix those tiles with pm_tile_task + pm_submit_tile and verify with another pm_stage_preview/pass before pm_final_check. Stage screenshots are for self-check only, not for the user yet. Then continue the remaining ${pending.length} tile(s).`;
  if (pending.length) return `After the user approved the plan, the remaining ${pending.length} tiles are authorized construction work. Call pm_tile_task (next: ${pending[0].id}), then pm_submit_tile with this tile's complete design. Do not stop or ask for permission/next-step confirmation between tiles: continue the tool loop for every pending tile, self-check each tile from the tool result, and only pause when a tool reports an error you need the user to resolve or all tiles are done. When all tiles are done, call pm_final_check and continue through real preview/review/finalize without asking the user to repeat "continue".`;
  if (!state.final) return 'Suggested next action, only if the user has authorized this stage: call pm_final_check to run whole-map local checks and official preflight.';
  if (!state.review) return `Suggested next action, only if the user has authorized this stage: call pm_preview_3d({savePath:"${state.final.savePath}"}), inspect BOTH the attached real 3D image and the exact selection-boundary audit image, then call pm_record_review with its shotPath.`;
  if (state.review.verdict === 'changes_required') return 'If authorized to continue: address the recorded 3D review issues with pm_tile_task + pm_submit_tile, then rerun pm_final_check.';
  if (!state.finalized) return 'Suggested next action, only if the user has authorized this stage: call pm_finalize to write the internal report. It does not write the map library.';
  const reviewMatches = state.userReview && state.userReview.saveHash === state.final.saveHash;
  if (!reviewMatches) return 'The final candidate is ready for USER review, but do not ask about saving yet. First show BOTH the latest real 3D screenshot from state.review.shotPath and the exact orange selection-boundary audit image from state.final.areaAuditPreviewPath in a user-visible reply (embed both images). Explain that the ambient scenery outside the orange boundary is retained original map, not new design, and cite state.areaAudit. Ask whether the user is satisfied or wants changes. Only after the user explicitly accepts call pm_record_user_review({accepted:true,notes:"..."}). If they ask for changes, do not call pm_save_work.';
  if (state.userReview.accepted === true && auth.saveMode === 'never') return 'The user explicitly accepted the final image. This project\'s saveMode is "never" (只看成图、不写地图库): do NOT call pm_save_work with overwrite or save_as and do not write the library. Report that the result is accepted/view-only; only if the user later explicitly grants a different saveMode via pm_edit_authorization may saving be discussed.';
  if (state.userReview.accepted === true) return 'The user explicitly accepted the final image. Now use ask_user_question to ask whether to save to the current map, save as a new map, or not save; after their answer call pm_save_work with that decision. Do not write to the library before the user answers.';
  return 'The user asked for changes to the final result. If the whole scheme/concept should be abandoned, only after the user explicitly asks call pm_rollback_to_concept and first ask whether to retain the current modified version; it restores the pre-edit base, invalidates old approvals and returns to concept. For local changes keep using tile revision. Then rerun all gates. Do not save the rejected result.';
}
/** Small per-tile response: no repeated concept zones/plan, to preserve context and encourage full-batch construction. */
function compactStatus(state) {
  const s = publicStatus(state);
  return { projectId: s.projectId, phase: s.phase, lifecycle: s.lifecycle, title: s.title, authorization: s.authorization, stats: s.stats, nextTileId: s.nextTileId, final: s.final, review: s.review, warnings: s.warnings, nextAction: s.nextAction };
}
function publicStatus(state) {
  const tiles = state.tiles || [];
  const ok = tiles.filter((tile) => tile.status === 'ok').length;
  const error = tiles.filter((tile) => tile.status === 'error').length;
  const pending = tiles.filter((tile) => tile.status === 'pending').length;
  const planCount = state.plan ? tiles.length : 0;
  const blankCount = state.plan ? tiles.filter(tileIsBlank).length : 0;
  const maxBlank = planCount ? blankTileLimit(planCount) : 0;
  const nextTile = tiles.find((tile) => tile.status !== 'ok');
  return {
    projectId: state.id,
    phase: state.phase,
    title: state.plan?.title || null,
    base: state.base.label,
    area: tileBoundsText(state.area),
    tileSize: state.tileSize,
    terrainGoals: state.terrain ? 'required' : 'off',
    stats: {
      tileCount: planCount, ok, error, pending, blankCount, maxBlank,
      maxChunkLoad: state.workBase ? Math.round(Math.max(0, ...[...baseLoadMap(state.workBase).values()])) : 0,
    },
    nextTileId: nextTile?.id || null,
    final: state.final ? { savePath: state.final.savePath, saveHash: state.final.saveHash, ...(state.final.revisionFrom ? { revisionFrom: state.final.revisionFrom, revisionCount: state.final.revisionCount || null } : {}), preflightVersion: state.final.preflightVersion, areaAuditPreviewPath: (() => { const file = areaAuditPreviewPath(state); return file && fs.existsSync(file) ? file : null; })() } : null,
    review: state.review ? { verdict: state.review.verdict, shotPath: state.review.shotPath, saveHash: state.review.saveHash, areaAuditPreviewPath: state.review.areaAuditPreviewPath || null, areaAuditPreviewSha256: state.review.areaAuditPreviewSha256 || null } : null,
    finalized: state.finalized ? { savePath: state.finalized.savePath, reportPath: state.finalized.reportPath } : null,
    revisionScope: state.revisionScope ? { area: state.revisionScope.area, bounds: state.revisionScope.bounds || null, tileIds: state.revisionScope.tileIds || [], confirmedAt: state.revisionScope.confirmedAt || null, previousFinalSaveHash: state.revisionScope.previousFinalSaveHash || null, previousLibraryEntryId: state.revisionScope.previousLibraryEntryId || null } : null,
    revisionHistory: (Array.isArray(state.revisionHistory) ? state.revisionHistory : []).slice(-5).map((r) => ({ at: r.at, revisedTileId: r.revisedTileId, previousFinal: r.previousFinal || null, previousReviewVerdict: r.previousReviewVerdict || null, previousUserAccepted: r.previousUserAccepted === true, previousFinalizedReport: r.previousFinalizedReport || null, previousLibraryEntryId: r.previousLibraryEntryId || null, revisionScope: r.revisionScope || null })),
    rollbackHistory: (Array.isArray(state.rollbackHistory) ? state.rollbackHistory : []).slice(-3).map((r) => ({ id: r.id, at: r.at, previousPhase: r.previousPhase, previousTitle: r.previousTitle || null, retainedCurrent: r.retainedCurrent === true, retainedDirectory: r.retainedDirectory || null })),
    stageCheck: stageCheckStatus(state),
    stagePreviewFailure: state.stagePreviewFailure ? { saveHash: state.stagePreviewFailure.saveHash || null, message: String(state.stagePreviewFailure.message || '').slice(0, 700), at: state.stagePreviewFailure.at || null, count: state.stagePreviewFailure.count || 1 } : null,
    stageChecks: (Array.isArray(state.stageChecks) ? state.stageChecks : []).slice(-5).map(stageCheckSummary),
    areaAudit: state.final?.areaAudit || null,
    planApproval: state.planApproval || null,
    concept: state.concept ? {
      title: state.concept.title, theme: state.concept.theme, style: state.concept.style,
      approved: state.concept.approved === true, imagePath: state.concept.imagePath || null,
      zones: (state.concept.zones || []).map((zone) => ({ id: zone.id, name: zone.name, theme: zone.theme, role: zone.role, bounds: tileBoundsText(zone.bounds), style: zone.style, palette: zone.palette, materials: zone.materials, keyElements: zone.keyElements, density: zone.density, motifs: zone.motifs, color: zone.color, totalCells: zone.totalCells, deployableCells: zone.deployableCells, functionalCells: zone.functionalCells, unavailableCells: zone.unavailableCells, deployablePercent: zone.deployablePercent })),
      routes: state.concept.routes || [], nodes: state.concept.nodes || [], notes: state.concept.notes || '', warnings: state.concept.warnings || [], siteCapacity: state.concept.siteCapacity || null, surfaceCapacity: state.concept.surfaceCapacity || null,
    } : null,
    zonePlan: state.plan?.tileZones || null,
    styleAudit: zoneStyleAudit(state),
    userReview: state.userReview ? { accepted: state.userReview.accepted, notes: state.userReview.notes || '', userAcceptanceQuote: state.userReview.userAcceptanceQuote || null, saveHash: state.userReview.saveHash || null, at: state.userReview.at || null } : null,
    library: state.library ? { entryId: state.library.entryId || null, name: state.library.name || null, kind: state.library.kind || null, canOverwrite: !!state.library.entryId } : null,
    libraryDecision: state.libraryDecision || null,
    authorization: { ...normalizeAuthorization(state.authorization), mapEditAllowed: !normalizeAuthorization(state.authorization).revokedAt && normalizeAuthorization(state.authorization).editLevel !== 'advise_only' },
    lifecycle: projectLifecycleOf(state),
    nextAction: defaultNextAction(state),
    warnings: state.plan?.warnings?.slice(0, 30) || [],
  };
}
function ensurePlan(state) {
  if (!state.plan) throw new Error('还没有总平面。先调用 pm_plan_task 和 pm_submit_plan。');
}
function ensurePlanApproved(state) {
  // v0.2 projects created before the approval gate had planApproval === undefined.
  if (state.planApproval === undefined) return;
  if (state.planApproval?.approved === true) return;
  throw new Error('总平面尚未获得用户确认。先向用户展示主题、分区和块数并征求意见；用户明确同意后调用 pm_approve_plan，才能开始分块。');
}
function ensureConceptApproved(state) {
  if (state.version >= 2 && state.concept?.approved !== true) {
    throw new Error('总平面尚未获准：先用 pm_propose_concept 生成主题分区概念图，用户明确同意后调用 pm_approve_concept，再调用 pm_plan_task/pm_submit_plan。');
  }
}

const EDIT_LEVELS = ['advise_only', 'stage_confirm', 'scoped_auto'];
const SAVE_MODES = ['explicit_final', 'never'];
function defaultAuthorization(now = new Date().toISOString()) {
  return { editLevel: 'scoped_auto', saveMode: 'explicit_final', grantedAt: now, grantedBy: 'legacy-low-level-default', note: 'legacy engine.open without explicit authorization', revokedAt: null, revokeNote: null };
}
function normalizeAuthorization(value, now = new Date().toISOString()) {
  if (!value || typeof value !== 'object') return defaultAuthorization(now);
  if (!EDIT_LEVELS.includes(value.editLevel)) throw new Error(`Unknown editLevel "${value.editLevel}". Use advise_only, stage_confirm, or scoped_auto.`);
  if (!SAVE_MODES.includes(value.saveMode)) throw new Error(`Unknown saveMode "${value.saveMode}". Use explicit_final or never.`);
  return {
    editLevel: value.editLevel, saveMode: value.saveMode,
    grantedAt: value.grantedAt || now, grantedBy: value.grantedBy || 'user-recorded',
    note: typeof value.note === 'string' ? value.note.trim() : '',
    revokedAt: value.revokedAt || null, revokeNote: typeof value.revokeNote === 'string' ? value.revokeNote.trim() : '',
  };
}
function authorizationError(code, message) { const error = new Error(message); error.code = code; return error; }
function ensureMapEditAllowed(state, action = '修改地图') {
  const auth = normalizeAuthorization(state.authorization);
  if (auth.revokedAt) throw authorizationError('E_EDIT_AUTHORITY_REVOKED', `用户已撤销地图修改授权（${auth.revokeNote || '未附说明'}），${action}被停止。已确认的成图/施工块不会被回滚；不要继续调用 tileTask/submitTile/approvePlan/finalCheck。`);
  if (auth.editLevel === 'advise_only') throw authorizationError('E_EDIT_AUTHORITY_ADVISE', `当前项目的 editLevel 是 advise_only（只给建议不改），${action}被禁止。可以继续给建议/展示方案，但不要改地图；只有用户明确用 pm_edit_authorization 授权后才能施工。`);
}

export const PROJECT_LIFECYCLE_STATUSES = ['active', 'paused', 'archived'];
export function projectLifecycleOf(state) {
  const v = state?.lifecycle;
  return { status: PROJECT_LIFECYCLE_STATUSES.includes(v?.status) ? v.status : 'active', updatedAt: v?.updatedAt || null, pausedAt: v?.pausedAt || null, archivedAt: v?.archivedAt || null, lastNote: typeof v?.lastNote === 'string' ? v.lastNote : '' };
}
/** Paused/archived projects are read-only for workflow changes. Archive is never deletion; resume/unarchive are explicit user actions. */
export function ensureProjectLifecycleWritable(state, action = '修改项目') {
  const life = projectLifecycleOf(state);
  if (life.status === 'paused') throw authorizationError('E_PROJECT_PAUSED', `项目 ${state.id} 已暂停，${action}被停止。已有进度未被改动；请用户明确要求继续后调用 pm_project_lifecycle({projectId:"${state.id}",action:"resume",note:"用户明确…"})。`);
  if (life.status === 'archived') throw authorizationError('E_PROJECT_ARCHIVED', `项目 ${state.id} 已归档（只读），${action}被停止。归档不删除任何文件；请用户明确要求恢复后调用 pm_project_lifecycle({projectId:"${state.id}",action:"unarchive",note:"用户明确…"})。`);
}

/** Exact data-level check: did the design change anything outside the user-chosen area? */
function areaAudit(state) {
  const area = state.area;
  const width = state.base.width;
  let terrainChangedInside = 0, terrainChangedOutside = 0;
  for (let i = 0; i < state.base.tokens.length; i++) {
    if ((state.base.tokens[i] || null) === (state.workBase.tokens[i] || null)) continue;
    const x = i % width, y = Math.floor(i / width);
    if (x < area.x1 || x > area.x2 || y < area.y1 || y > area.y2) terrainChangedOutside++;
    else terrainChangedInside++;
  }
  const baseById = new Map((state.base.objects || []).map((obj) => [obj.id, obj]));
  const currentById = new Map((state.workBase.objects || []).map((obj) => [obj.id, obj]));
  let originalObjectsMovedOrRemoved = 0;
  for (const obj of state.base.objects || []) {
    const now = currentById.get(obj.id);
    if (!now || now.catalogId !== obj.catalogId || Number(now.x) !== Number(obj.x) || Number(now.y) !== Number(obj.y)) originalObjectsMovedOrRemoved++;
  }
  let newObjects = 0, newObjectsFootprintOutside = 0, unknownNewObjectIds = 0;
  for (const obj of state.workBase.objects || []) {
    if (baseById.has(obj.id)) continue;
    newObjects++;
    const item = BY_ID.get(obj.catalogId);
    if (!item) { unknownNewObjectIds++; continue; }
    const w = Math.max(1, Number(item.w) || 1), h = Math.max(1, Number(item.h) || 1);
    if (obj.x < area.x1 || obj.y < area.y1 || obj.x + w - 1 > area.x2 || obj.y + h - 1 > area.y2) newObjectsFootprintOutside++;
  }
  return {
    area: tileBoundsText(area), areaCells: (area.x2 - area.x1 + 1) * (area.y2 - area.y1 + 1),
    terrainChangedInside, terrainChangedOutside, newObjects, newObjectsFootprintOutside, unknownNewObjectIds,
    originalObjects: (state.base.objects || []).length, originalObjectsMovedOrRemoved,
    clean: terrainChangedOutside === 0 && newObjectsFootprintOutside === 0 && originalObjectsMovedOrRemoved === 0,
  };
}

/** Exact diff between the previously accepted workBase and a proposed revision workBase. */
function revisionScopeDiff(previousWorkBase, nextWorkBase, area) {
  const width = previousWorkBase.width;
  let terrainChangedInside = 0, terrainChangedOutside = 0;
  for (let i = 0; i < previousWorkBase.tokens.length; i++) {
    if ((previousWorkBase.tokens[i] || null) === (nextWorkBase.tokens[i] || null)) continue;
    const x = i % width, y = Math.floor(i / width);
    if (x < area.x1 || x > area.x2 || y < area.y1 || y > area.y2) terrainChangedOutside++;
    else terrainChangedInside++;
  }
  const sig = (obj) => `${obj.catalogId}|${Number(obj.x)}|${Number(obj.y)}|${Number(obj.rotation) || 0}|${Number(obj.elevation) || 0}`;
  const inside = (obj) => {
    const item = BY_ID.get(obj.catalogId);
    const w = Math.max(1, Number(item?.w) || 1), h = Math.max(1, Number(item?.h) || 1);
    return Number(obj.x) >= area.x1 && Number(obj.y) >= area.y1 && Number(obj.x) + w - 1 <= area.x2 && Number(obj.y) + h - 1 <= area.y2;
  };
  const count = (objects) => {
    const out = new Map();
    for (const obj of objects || []) {
      if (!obj || !obj.catalogId) continue;
      const key = sig(obj);
      const entry = out.get(key) || { n: 0, obj };
      entry.n++;
      out.set(key, entry);
    }
    return out;
  };
  const before = count(previousWorkBase.objects), after = count(nextWorkBase.objects);
  let objectsAddedInside = 0, objectsAddedOutside = 0, objectsRemovedInside = 0, objectsRemovedOutside = 0;
  for (const [key, prev] of before) {
    const extra = prev.n - (after.get(key)?.n || 0);
    if (extra <= 0) continue;
    if (inside(prev.obj)) objectsRemovedInside += extra;
    else objectsRemovedOutside += extra;
  }
  for (const [key, next] of after) {
    const extra = next.n - (before.get(key)?.n || 0);
    if (extra <= 0) continue;
    if (inside(next.obj)) objectsAddedInside += extra;
    else objectsAddedOutside += extra;
  }
  return {
    area: tileBoundsText(area),
    terrainChangedInside, terrainChangedOutside,
    objectsAddedInside, objectsAddedOutside, objectsRemovedInside, objectsRemovedOutside,
    clean: terrainChangedOutside === 0 && objectsAddedOutside === 0 && objectsRemovedOutside === 0,
  };
}

const STAGE_CHECK_MAX = 3;
const STAGE_CHECK_BATCH = 2;
const STAGE_CHECK_KEYS = ['blankOrLoading', 'densityAndSpacing', 'continuityAndFlow', 'undeployableMisuse', 'briefAndStyleFit'];

/** Read-only state of optional stage self-check previews during first-pass construction. */
function stageCheckStatus(state) {
  const tiles = state.tiles || [];
  const accepted = tiles.filter((tile) => tile.status === 'ok');
  const pending = tiles.filter((tile) => tile.status !== 'ok');
  const checks = Array.isArray(state.stageChecks) ? state.stageChecks : [];
  const last = checks[checks.length - 1] || null;
  const lastAt = last ? Date.parse(last.at || last.capturedAt || 0) : 0;
  const newSinceLast = accepted.filter((tile) => Date.parse(tile.submittedAt || 0) > lastAt).length;
  const awaitingReview = !!(last && !last.review);
  const openRevise = !!(last && last.review?.verdict === 'revise');
  let due = false, reason = null;
  if (!state.final && accepted.length > 0 && checks.length < STAGE_CHECK_MAX && !awaitingReview) {
    if (openRevise && newSinceLast >= 1) { due = true; reason = 'verify-fix'; }
    else if (!openRevise && pending.length > 0 && newSinceLast >= STAGE_CHECK_BATCH) { due = true; reason = 'batch'; }
  }
  return {
    due, reason, used: checks.length, max: STAGE_CHECK_MAX, batchSize: STAGE_CHECK_BATCH, newSinceLast,
    awaitingReview: awaitingReview ? last.id : null, openRevise: openRevise ? last.id : null,
    acceptedCount: accepted.length, pendingCount: pending.length,
  };
}

function stageCheckSummary(check) {
  return {
    id: check.id, at: check.at, sequence: check.sequence, reason: check.reason || null, due: check.due === true,
    acceptedTileIds: check.acceptedTileIds || [], remainingTileIds: check.remainingTileIds || [],
    savePath: check.savePath, saveHash: check.saveHash, shotPath: check.shotPath, shotSha256: check.shotSha256,
    width: check.width || null, height: check.height || null, bytes: check.bytes || null,
    review: check.review || null,
  };
}

/** Stable path of the companion boundary-audit PNG for the current candidate. */
function areaAuditPreviewPath(state) {
  if (!state?.final?.savePath || !state?.final?.saveHash) return null;
  return path.join(path.dirname(state.final.savePath), `area-audit-${state.final.saveHash.slice(0, 12)}.png`);
}

function hardExcludedCatalogIds(state) { return new Set(Array.isArray(state.furniturePreferences?.hardExcludedIds) ? state.furniturePreferences.hardExcludedIds : []); }
function furniturePreferenceNotice(state) {
  const p = state.furniturePreferences; if (!p) return '';
  const hard = p.hard || {}, soft = p.soft || {};
  return `\n\nCurrent project furniture preferences (enforced; never bypass): soft ranking ${JSON.stringify(soft)}; hard exclusions ${JSON.stringify(hard)}. pm_catalog already filters excluded ids; do not place them in plans or tile objects.`;
}
function blockedPreferenceIds(state, ids) { const banned = hardExcludedCatalogIds(state); return [...new Set(ids.filter((id) => banned.has(id)))]; }

export class WorkflowEngine {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.projectsDir = path.join(this.dataDir, 'projects');
    this.activeFile = path.join(this.dataDir, 'active-project.json');
    this.ledgerFile = path.join(this.dataDir, 'preview-ledger.json');
    this.sessionCursorsFile = path.join(this.dataDir, 'session-project-cursors.json');
  }

  /** Per-session selected project. Never makes a new session inherit another session's active design. */
  sessionProjectId(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    try { const all = JSON.parse(fs.readFileSync(this.sessionCursorsFile, 'utf8')); const id = all?.schemaVersion === 1 ? all.sessions?.[sessionId]?.projectId : null; return id && fs.existsSync(this.statePath(id)) ? id : null; } catch { return null; }
  }
  setSessionProject(sessionId, projectId) {
    if (typeof sessionId !== 'string' || !sessionId || typeof projectId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(projectId)) return null;
    let all = { schemaVersion: 1, sessions: {} }; try { const loaded = JSON.parse(fs.readFileSync(this.sessionCursorsFile, 'utf8')); if (loaded?.schemaVersion === 1 && loaded.sessions) all = loaded; } catch {}
    all.sessions[sessionId] = { projectId, updatedAt: new Date().toISOString() }; atomicWrite(this.sessionCursorsFile, JSON.stringify(all)); return projectId;
  }
  activeId() {
    try { return JSON.parse(fs.readFileSync(this.activeFile, 'utf8')).projectId; } catch { return null; }
  }
  projectDir(id) { return path.join(this.projectsDir, id); }
  statePath(id) { return path.join(this.projectDir(id), 'state.json'); }
  /** Small read-only handoff index derived from canonical project states. Never changes active project or writes memory. */
  memoryOverview({ limit = 8, sessionId = null } = {}) {
    const max = Math.max(1, Math.min(20, Number(limit) || 8)); let dirs = [];
    try { dirs = fs.readdirSync(this.projectsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return { activeProjectId: null, projects: [], count: 0, readOnly: true }; }
    const rows = [];
    for (const d of dirs) { let s; try { s = JSON.parse(fs.readFileSync(path.join(this.projectsDir, d.name, 'state.json'), 'utf8')); } catch { continue; } if (!s || s.id !== d.name || !Array.isArray(s.tiles)) continue;
      const ok = s.tiles.filter((t) => t.status === 'ok').length; const errors = s.tiles.filter((t) => t.status === 'error'); const pending = s.tiles.length - ok - errors.length; const next = s.tiles.find((t) => t.status !== 'ok');
      rows.push({ projectId: s.id, title: String(s.plan?.title || s.concept?.title || s.theme || s.base?.label || s.id).slice(0, 120), phase: s.phase, lifecycle: projectLifecycleOf(s).status, updatedAt: s.updatedAt || s.createdAt || null, createdAt: s.createdAt || null, area: s.area ? tileBoundsText(s.area) : null, theme: String(s.theme || s.concept?.theme || '').slice(0, 80), style: String(s.style || s.concept?.style || '').slice(0, 80), tiles: { total: s.tiles.length, ok, error: errors.length, pending }, nextTileId: next?.id || null, firstError: errors.length ? String(errors[0].issues?.[0] || '该块校验失败').slice(0, 180) : null, conceptApproved: s.concept?.approved === true, planApproved: s.planApproval?.approved === true || (s.version >= 2 && s.planApproval === undefined), finalReady: !!s.final, userReview: s.userReview ? { accepted: s.userReview.accepted, saveHashMatches: s.userReview.saveHash === s.final?.saveHash } : null, finalized: !!s.finalized, savedLibraryEntryId: s.library?.entryId || null, pinnedReferenceIds: (s.pinnedReferences || []).map((r) => r.id), usedReferenceIds: Array.isArray(s.usedReferenceIds) ? s.usedReferenceIds.slice(0, 20) : [], nextAction: defaultNextAction(s).slice(0, 420) });
    }
    rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))); const active = sessionId ? this.sessionProjectId(sessionId) : this.activeId();
    return { activeProjectId: active, activeScope: sessionId ? 'session' : 'global-legacy', count: rows.length, returned: Math.min(max, rows.length), truncated: rows.length > max, projects: rows.slice(0, max), readOnly: true, note: '只读交接索引；发现旧项目不等于切换活动任务。要继续或返工须用户明确选择 projectId；新会话不会自动继承其他项目绑定参考或权限。摘要过期以 pm_status(projectId) 权威状态为准。' };
  }
  load(id = null) {
    const projectId = id || this.activeId();
    if (!projectId) throw new Error('没有活动的 PetitMaker 任务。先调用 pm_library_list，询问用户要调度哪张已保存地图或新开一张，再调用 pm_start_work。');
    const file = this.statePath(projectId);
    if (!fs.existsSync(file)) throw new Error(`找不到项目 ${projectId}。调用 pm_library_list 和 pm_start_work 新建或恢复任务。`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  /** Read-only map of a user-selected revision rectangle to the completed tiles that must be reopened. Same project, no new task. */
  revisionCandidates(projectId, areaText) {
    const state = this.load(projectId); const area = parseArea(areaText, state.base.width, state.base.height);
    if (area.x1 < state.area.x1 || area.y1 < state.area.y1 || area.x2 > state.area.x2 || area.y2 > state.area.y2) throw new Error('修订选区必须落在原项目设计范围内；扩大设计范围应明确作为新任务。');
    const rows = (state.tiles || []).map((tile) => { const x1 = Math.max(area.x1, tile.x1), y1 = Math.max(area.y1, tile.y1), x2 = Math.min(area.x2, tile.x2), y2 = Math.min(area.y2, tile.y2); if (x1 > x2 || y1 > y2) return null; return { tileId: tile.id, bounds: tileBoundsText(tile), status: tile.status, overlapCells: (x2 - x1 + 1) * (y2 - y1 + 1), coversWholeTile: x1 === tile.x1 && y1 === tile.y1 && x2 === tile.x2 && y2 === tile.y2, x1,y1,x2,y2 }; }).filter(Boolean);
    if (!rows.length) throw new Error('修订选区没有命中任何施工块。');
    return { ok: true, readOnly: true, projectId: state.id, phase: state.phase, revisionArea: tileBoundsText(area), tiles: rows, tileIds: rows.map((r) => r.tileId), note: '只读映射；不会切换项目、不会重置验收或修改地图。局部修改仍按施工块重做：选区只覆盖块的一部分时也必须重交整块，未命中的块保留。后续修订沿用同一projectId与任务参考；必须重新通过全部门禁和用户验收。' };
  }
  /** Persist the user-confirmed revision scope after the picker/status step; does not reset acceptance until a tile is actually submitted. */
  beginRevision(projectId, areaText) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '记录修订范围');
    const result = this.revisionCandidates(projectId, areaText);
    const area = parseArea(areaText, state.base.width, state.base.height);
    state.revisionScope = {
      area: result.revisionArea, bounds: area, tileIds: result.tileIds,
      confirmedAt: new Date().toISOString(),
      previousFinalSaveHash: state.final?.saveHash || null,
      previousLibraryEntryId: state.libraryDecision?.entryId || state.library?.entryId || null,
    };
    this.save(state);
    return { ...result, readOnly: false, scopeSaved: true, revisionScope: state.revisionScope, note: '已将用户确认的修订范围记入项目；旧候选/旧验收暂时保留，只有提交符合该范围的修订块时才会重开验收。范围外地形与物件必须保持不变（硬门禁）。' };
  }
  save(state) {
    state.updatedAt = new Date().toISOString();
    atomicWrite(this.statePath(state.id), JSON.stringify(state));
    atomicWrite(this.activeFile, JSON.stringify({ projectId: state.id, updatedAt: state.updatedAt }));
    return state;
  }
  open(args = {}) {
    if (!args || typeof args !== 'object') throw new Error('pm_open needs an object of arguments.');
    const { base, source } = baseFromInput({ basePath: args.basePath, mapId: args.mapId });
    const area = parseArea(args.area, base.width, base.height);
    const tileSize = args.tileSize === undefined ? 32 : Number(args.tileSize);
    if (!Number.isInteger(tileSize) || tileSize < 16 || tileSize > 96 || tileSize % 8 !== 0) throw new Error('tileSize must be an integer from 16 to 96 and a multiple of 8 (32 recommended).');
    const id = normalizeProjectId(args.projectId);
    if (fs.existsSync(this.statePath(id))) throw new Error(`projectId "${id}" already exists. Use pm_status to resume it or choose another id.`);
    const now = new Date().toISOString();
    const state = {
      version: WORKFLOW_STATE_VERSION,
      id,
      createdAt: now,
      updatedAt: now,
      candidateTimestamp: now,
      source: source || null,
      base, area, tileSize, terrain: true,
      // Internal compatibility switch: omitted (the real start flow) always
      // uses the placement-aware grid. Old projects without this field keep
      // their already-approved fixed grid; tests can pass "fixed" explicitly.
      tileLayout: args.layoutMode === 'fixed' ? null : adaptiveTileLayout(base, area, tileSize),
      theme: typeof args.theme === 'string' ? args.theme.trim() : '',
      style: typeof args.style === 'string' ? args.style.trim() : '',
      extra: typeof args.extra === 'string' ? args.extra.trim() : '',
      authorization: normalizeAuthorization(args.editAuthorization, now),
      lifecycle: { status: 'active', updatedAt: now, pausedAt: null, archivedAt: null, lastNote: '' },
      concept: null,
      plan: null,
      planApproval: null,
      tiles: [],
      workBase: cloneBase(base),
      phase: 'concept',
      final: null,
      review: null,
      reviewHistory: [],
      finalized: null,
      userReview: null,
      library: null,
      libraryDecision: null,
    };
    this.save(state);
    return publicStatus(state);
  }
  status(projectId = null) { return publicStatus(this.load(projectId)); }
  /** Record an explicit user grant/revoke of map-edit authority without touching tiles, final or library. */
  setEditAuthorization(projectId, { action, editLevel, saveMode, note } = {}) {
    const state = this.load(projectId);
    if (!['grant', 'revoke'].includes(action)) throw new Error('pm_edit_authorization action must be "grant" or "revoke".');
    if (typeof note !== 'string' || !note.trim()) throw new Error('pm_edit_authorization requires non-empty note quoting/paraphrasing the user\'s explicit authorization decision.');
    const current = normalizeAuthorization(state.authorization);
    const now = new Date().toISOString();
    if (action === 'revoke') {
      state.authorization = { ...current, revokedAt: now, revokeNote: note.trim() };
      this.save(state);
      return { ok: true, projectId: state.id, revoked: true, ...publicStatus(state) };
    }
    if (!EDIT_LEVELS.includes(editLevel)) throw new Error('pm_edit_authorization grant requires editLevel: advise_only, stage_confirm, or scoped_auto.');
    if (!SAVE_MODES.includes(saveMode)) throw new Error('pm_edit_authorization grant requires saveMode: explicit_final or never.');
    state.authorization = { editLevel, saveMode, grantedAt: now, grantedBy: 'user-recorded', note: note.trim(), revokedAt: null, revokeNote: null };
    this.save(state);
    return { ok: true, projectId: state.id, granted: true, ...publicStatus(state) };
  }
  /** User-driven pause/resume/archive/unarchive. Never deletes or moves project files and never changes the library. */
  setProjectLifecycle(projectId, { action, note } = {}) {
    const state = this.load(projectId);
    if (!['pause', 'resume', 'archive', 'unarchive'].includes(action)) throw new Error('pm_project_lifecycle action must be "pause", "resume", "archive", or "unarchive".');
    if (typeof note !== 'string' || !note.trim()) throw new Error('pm_project_lifecycle requires non-empty note quoting/paraphrasing the user\'s explicit lifecycle decision.');
    const current = projectLifecycleOf(state); const now = new Date().toISOString(); const lastNote = note.trim();
    if (action === 'pause') {
      if (current.status === 'archived') throw authorizationError('E_PROJECT_ARCHIVED', '项目已归档只读；请用户明确要求后先 unarchive，再 pause。');
      if (current.status === 'paused') return { ok: true, projectId: state.id, alreadyPaused: true, ...publicStatus(state) };
      if (state.phase === 'closed') throw new Error('项目已经结束/保存，不能暂停；可显式归档保存，归档仍不删除任何文件。');
      state.lifecycle = { ...current, status: 'paused', updatedAt: now, pausedAt: now, archivedAt: null, lastNote };
    } else if (action === 'resume') {
      if (current.status === 'archived') throw authorizationError('E_PROJECT_ARCHIVED', '项目已归档只读；请用户明确要求后调用 unarchive，而不是 resume。');
      if (current.status === 'active') return { ok: true, projectId: state.id, alreadyActive: true, ...publicStatus(state) };
      state.lifecycle = { ...current, status: 'active', updatedAt: now, pausedAt: null, archivedAt: null, lastNote };
    } else if (action === 'archive') {
      if (current.status === 'archived') return { ok: true, projectId: state.id, alreadyArchived: true, ...publicStatus(state) };
      state.lifecycle = { ...current, status: 'archived', updatedAt: now, pausedAt: current.status === 'paused' ? current.pausedAt : null, archivedAt: now, lastNote };
      this.save(state); this.clearActive(state.id);
      return { ok: true, projectId: state.id, archived: true, note: '项目已归档为只读；没有删除任何文件或地图库条目；仅明确 unarchive 后恢复。', ...publicStatus(state) };
    } else {
      if (current.status !== 'archived') throw new Error('项目当前未归档，无需 unarchive。');
      state.lifecycle = { ...current, status: 'active', updatedAt: now, pausedAt: null, archivedAt: null, lastNote };
    }
    this.save(state);
    return { ok: true, projectId: state.id, ...publicStatus(state) };
  }
  /**
   * Explicit user-requested reset after construction: restore the original
   * pre-edit base and drop every derived approval/evidence so a new concept
   * must be authored and approved from scratch. Never called automatically.
   */
  rollbackToConcept(projectId, { confirmed, retainCurrent, note = '' } = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '回退到概念阶段');
    if (confirmed !== true) throw authorizationError('E_ROLLBACK_CONFIRM_REQUIRED', '回退到概念阶段需要用户明确要求并传入 confirmed:true；插件不会自动回退。未改动任何状态。');
    if (typeof retainCurrent !== 'boolean') throw authorizationError('E_ROLLBACK_RETAIN_CHOICE_REQUIRED', '回退前必须询问用户是否留存当前已修改版本，并明确传入 retainCurrent:true 或 false。未改动任何状态。');
    if (!['tiles', 'tiles_ready', 'final_ready', 'reviewed', 'review_changes_requested', 'finalized'].includes(state.phase) || state.planApproval?.approved !== true) {
      throw authorizationError('E_ROLLBACK_STAGE', `当前阶段 ${state.phase} 尚没有已批准并实际开始的设计，无需回退；概念阶段可直接修改重画，已保存结束的项目请另开新任务。未改动任何状态。`);
    }
    const now = new Date().toISOString();
    const stamp = now.replace(/[-:.TZ]/g, '').slice(0, 17) + '-' + crypto.randomBytes(3).toString('hex');
    let retained = null;
    // If retention is requested, snapshot BEFORE touching project state. A snapshot failure aborts the rollback.
    if (retainCurrent) {
      const dir = path.join(this.dataDir, 'rollback-snapshots', state.id, stamp);
      fs.mkdirSync(dir, { recursive: true });
      const stateSnapshotPath = path.join(dir, 'workflow-state.json');
      const mapSnapshotPath = path.join(dir, 'current-map.json');
      atomicWrite(stateSnapshotPath, JSON.stringify(state));
      atomicWrite(mapSnapshotPath, JSON.stringify(buildSaveWithFootprints(state.workBase)));
      let finalCandidateSnapshotPath = null;
      if (state.final?.savePath && fs.existsSync(state.final.savePath)) {
        finalCandidateSnapshotPath = path.join(dir, 'final-candidate.json');
        fs.copyFileSync(state.final.savePath, finalCandidateSnapshotPath);
      }
      const manifestPath = path.join(dir, 'manifest.json');
      const manifest = { schemaVersion: 1, projectId: state.id, retainedAt: now, reason: 'user-requested rollback to concept', previousPhase: state.phase, previousTitle: state.plan?.title || null, previousConceptTitle: state.concept?.title || null, baseArea: tileBoundsText(state.area), stateSnapshotPath, mapSnapshotPath, finalCandidateSnapshotPath, note: '请保留整个文件夹；workflow-state.json 可恢复本次回退前的工作流，current-map.json / final-candidate.json 可直接在官网导入查看。未删除任何原文件。' };
      atomicWrite(manifestPath, JSON.stringify(manifest, null, 2));
      retained = { retained: true, directory: dir, manifestPath, stateSnapshotPath, mapSnapshotPath, finalCandidateSnapshotPath };
    }
    const history = Array.isArray(state.rollbackHistory) ? state.rollbackHistory.slice(-9) : [];
    history.push({ id: stamp, at: now, previousPhase: state.phase, previousTitle: state.plan?.title || null, previousConceptTitle: state.concept?.title || null, previousApprovedTiles: (state.tiles || []).filter((tile) => tile.status === 'ok').length, previousFinalSaveHash: state.final?.saveHash || null, retainedCurrent: retainCurrent, retainedDirectory: retained?.directory || null, note: String(note || '').slice(0, 500) });
    // Keep original base untouched; workBase returns to it. All derived state is invalidated below.
    state.rollbackHistory = history;
    state.phase = 'concept';
    state.concept = null; state.plan = null; state.planApproval = null; state.tiles = [];
    state.workBase = cloneBase(state.base);
    state.final = null; state.review = null; state.reviewHistory = []; state.finalized = null; state.userReview = null;
    state.stageChecks = []; state.stagePreviewFailure = null;
    state.revisionScope = null; state.revisionHistory = [];
    state.library = null; state.libraryDecision = null;
    state.candidateTimestamp = now;
    this.save(state);
    return {
      ok: true, projectId: state.id, rolledBackTo: 'concept', baseRestored: true, approvalsInvalidated: true,
      retainedCurrent: retainCurrent ? retained : { retained: false },
      rollbackId: stamp, ...compactStatus(state),
      nextAction: `重新调用 pm_propose_concept（只基于已恢复的修改前底图重新设计概念，并展示给用户确认）；不得沿用旧概念、旧总平面、旧分块、旧验收。`,
    };
  }
  /** Catalog stays available for casual chat, but not while a v0.4 concept awaits approval. */
  catalog(args = {}) {
    const active = this.activeId();
    if (active) {
      let state = null;
      try { state = this.load(active); } catch { /* no usable active draft */ }
      if (state && ['concept', 'concept-review'].includes(state.phase) && state.concept?.approved !== true) {
        throw new Error('概念图尚未获得用户确认：当前项目处于概念讨论阶段，pm_catalog 暂不可用。请先展示概念图并按用户意见用 pm_propose_concept 重绘，获得明确同意并调用 pm_approve_concept 后再查询物件目录。');
      }
    }
    return queryCatalog(args);
  }
  /** Make an unfinished project the active draft again without modifying its contents. */
  activate(projectId) {
    const state = this.load(projectId);
    const life = projectLifecycleOf(state).status;
    if (life === 'paused') throw authorizationError('E_PROJECT_PAUSED', `项目 ${projectId} 已暂停；请用户明确要求继续后调用 pm_project_lifecycle({projectId,action:"resume",note})，而不是 pm_start_work(resume)。`);
    if (life === 'archived') throw authorizationError('E_PROJECT_ARCHIVED', `项目 ${projectId} 已归档只读；请用户明确要求恢复后调用 pm_project_lifecycle({projectId,action:"unarchive",note})。`);
    if (state.phase === 'closed') throw new Error(`项目 ${projectId} 已结束，不能重新激活。请调用 pm_library_list 开始新任务。`);
    atomicWrite(this.activeFile, JSON.stringify({ projectId: state.id, updatedAt: new Date().toISOString() }));
    return publicStatus(state);
  }
  /** Clear the active pointer after a save decision has closed the working session. */
  clearActive(projectId) {
    const active = this.activeId();
    if (active === projectId) { try { fs.rmSync(this.activeFile, { force: true }); } catch { /* next start can replace it */ } }
  }
  /** Minimal list of unfinished drafts for the work-session chooser. */
  drafts() {
    if (!fs.existsSync(this.projectsDir)) return [];
    const list = [];
    for (const entry of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const state = this.load(entry.name);
        if (state.phase === 'closed') continue;
        if (projectLifecycleOf(state).status === 'archived') continue;
        list.push({ projectId: state.id, title: state.plan?.title || null, phase: state.phase, lifecycle: projectLifecycleOf(state).status, updatedAt: state.updatedAt || null, library: state.library ? { entryId: state.library.entryId || null, name: state.library.name || null } : null, nextAction: defaultNextAction(state) });
      } catch { /* ignore malformed test remnants */ }
    }
    return list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
  planTask(projectId = null) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '生成总平面任务');
    ensureConceptApproved(state);
    return { projectId: state.id, prompt: planPrompt(state) + furniturePreferenceNotice(state), nextAction: 'submit the plan text with pm_submit_plan' };
  }
  submitPlan(projectId, text) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '提交总平面');
    ensureConceptApproved(state);
    if (normalizeAuthorization(state.authorization).revokedAt) ensureMapEditAllowed(state, '提交新总平面');
    const parsed = parsePlan(state, text);
    if (parsed.errors.length) {
      return { ok: false, projectId: state.id, errors: parsed.errors, warnings: parsed.warnings, nextAction: 'rewrite the total plan and call pm_submit_plan again' };
    }
    const planViolations = blockedPreferenceIds(state, parsed.requirements.quotas.filter((q) => !q.key.startsWith('category:')).map((q) => q.key));
    if (planViolations.length) return { ok: false, projectId: state.id, code: 'E_FURNITURE_PREFERENCE_EXCLUDED', errors: [`furniture_preference_excluded: ${planViolations.join(', ')}`], blockedCatalogIds: planViolations, nextAction: 'remove or replace those ids in requirements with allowed alternatives from pm_catalog; state was not changed' };
    if (!parsed.theme) parsed.theme = state.theme;
    if (!parsed.style) parsed.style = state.style;
    state.plan = {
      title: parsed.title, theme: parsed.theme, style: parsed.style,
      tiles: parsed.tiles, tileBriefs: parsed.tileBriefs, terrainGoals: parsed.terrainGoals,
      tileZones: parsed.tileZones || {},
      routes: parsed.routes, focal: parsed.focal, requirements: parsed.requirements,
      warnings: parsed.warnings,
    };
    state.tiles = buildTileGrid(state.area, state.tileSize, state.plan, state.tileLayout);
    state.workBase = cloneBase(state.base);
    state.candidateTimestamp = new Date().toISOString();
    const conceptApproved = state.concept?.approved === true;
    const autoAuthorized = conceptApproved && normalizeAuthorization(state.authorization).editLevel === 'scoped_auto';
    state.phase = autoAuthorized ? 'tiles' : 'plan-review';
    state.planApproval = autoAuthorized
      ? { approved: true, approvedAt: state.concept.approvedAt || new Date().toISOString(), viaConcept: true }
      : { approved: false, submittedAt: state.planSubmittedAt || new Date().toISOString() };
    state.final = null;
    state.review = null;
    state.reviewHistory = [];
    state.finalized = null;
    state.userReview = null;
    state.planSubmittedAt = new Date().toISOString();
    this.save(state);
    return { ok: true, projectId: state.id, ...publicStatus(state), warnings: parsed.warnings, nextAction: publicStatus(state).nextAction };
  }
  /** The user (through the conversation) approves the validated total plan before any tile is generated. */
  approvePlan(projectId = null) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '批准总平面');
    if (!state.plan) throw new Error('还没有可以确认的总平面。先调用 pm_plan_task 和 pm_submit_plan。');
    ensureMapEditAllowed(state, '确认总平面');
    if (state.phase === 'plan-review' || state.planApproval?.approved === false) {
      state.planApproval = { approved: true, approvedAt: new Date().toISOString(), submittedAt: state.planApproval?.submittedAt || state.planSubmittedAt || null };
      if (state.phase === 'plan-review') state.phase = 'tiles';
      this.save(state);
      return { ok: true, approved: true, projectId: state.id, ...publicStatus(state) };
    }
    if (state.planApproval?.approved === true) return { ok: true, approved: true, alreadyApproved: true, projectId: state.id, ...publicStatus(state) };
    throw new Error('当前没有等待用户确认的总平面。');
  }
  /** Create a drawable, structured theme-zone concept before detailed planning or tile work. */
  proposeConcept(projectId, data = {}, options = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '提交/重绘概念图');
    if (!['concept', 'concept-review'].includes(state.phase) && !(state.phase === 'plan' && !state.plan)) {
      throw new Error(`当前阶段 ${state.phase} 不能直接重新提交概念图。若施工后用户对整体方案不满意，必须先问是否保留当前已改版本，再由用户明确要求并调用 pm_rollback_to_concept；它会一起恢复改图前底图、清除旧审批，然后才可提出新概念。不要只换概念图而保留已修改底图。`);
    }
    const normalized = normalizeConcept(state, data);
    const imageDir = path.join(this.projectDir(state.id), 'concepts');
    fs.mkdirSync(imageDir, { recursive: true });
    let imagePath = null;
    if (options.render !== false) {
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 17);
      const rendered = renderConceptPreview({
        base: state.base, area: state.area, tileSize: state.tileSize, concept: normalized,
        tileLayout: state.tileLayout,
        pngPath: path.join(imageDir, `concept-${stamp}.png`),
      });
      imagePath = rendered.pngPath;
    }
    const now = new Date().toISOString();
    state.concept = { ...normalized, approved: false, createdAt: now, updatedAt: now, imagePath };
    state.phase = 'concept-review';
    state.plan = null;
    state.planApproval = null;
    state.tiles = [];
    state.workBase = cloneBase(state.base);
    state.final = null;
    state.review = null;
    state.reviewHistory = [];
    state.finalized = null;
    state.userReview = null;
    this.save(state);
    return {
      ok: true, ...publicStatus(state), conceptId: state.id,
      previewMarkdown: imagePath ? `![主题分区概念图](<${imagePath.replace(/\\/g, '/')}>)` : null,
      nextAction: defaultNextAction(state),
    };
  }
  /** Read-only concept draft validation: never renders, writes, approves or changes phase. Does not replace the formal submit gate. */
  previewConcept(projectId = null, data = {}) {
    const state = this.load(projectId);
    const base = { persisted: false, rendered: false, phaseUnchanged: state.phase };
    try {
      const normalized = normalizeConcept(state, data);
      const allocatedFunctional = normalized.zones.reduce((sum, z) => sum + (z.functionalCells || 0), 0);
      return { ok: true, valid: true, ...base, siteCapacity: normalized.siteCapacity, surfaceCapacity: normalized.surfaceCapacity, allocatedFunctional, warnings: normalized.warnings || [], zones: normalized.zones.map((z) => ({ id: z.id, name: z.name, bounds: z.bounds, functionalCells: z.functionalCells, deployableCells: z.deployableCells ?? null, totalCells: z.totalCells ?? null, deployablePercent: z.deployablePercent ?? null })), note: '只读预检通过，未保存、未渲染、未批准、未改变阶段。请再用 pm_propose_concept 正式提交概念图。' };
    } catch (error) {
      if (error?.code === 'E_CONCEPT_INVALID' && error.details) return { ok: false, valid: false, ...base, ...error.details, note: '只读预检发现错误，项目状态完全未改动。修正这些问题后再用 pm_propose_concept 正式提交；本结果不是批准。' };
      return { ok: false, valid: false, ...base, errors: [String(error?.message || error)], warnings: [], note: '只读预检无法通过，项目状态完全未改动。修正后再用 pm_propose_concept 正式提交。' };
    }
  }
  /** Record the user's explicit approval of the current concept/image before planning starts. */
  approveConcept(projectId = null) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '批准概念图');
    if (!state.concept) throw new Error('还没有主题分区概念图。请先调用 pm_propose_concept。');
    if (state.concept.approved === true) return { ok: true, approved: true, alreadyApproved: true, ...publicStatus(state) };
    if (state.phase !== 'concept-review') throw new Error('当前没有等待用户确认的概念图；请先提交新的概念图。');
    state.concept.approved = true;
    state.concept.approvedAt = new Date().toISOString();
    state.phase = 'plan';
    this.save(state);
    return { ok: true, approved: true, ...publicStatus(state) };
  }
  tileTask(projectId, tileId = null, includeRedo = false) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '生成分块任务');
    ensurePlan(state);
    ensureMapEditAllowed(state, 'pm_tile_task');
    ensurePlanApproved(state);
    let tile;
    if (tileId) tile = state.tiles.find((entry) => entry.id.toUpperCase() === String(tileId).toUpperCase());
    else tile = state.tiles.find((entry) => entry.status !== 'ok');
    if (!tile) {
      if (state.revisionScope) return { ok: false, projectId: state.id, code: 'E_REVISION_TILE_REQUIRED', errors: [`已确认的修订范围 ${state.revisionScope.area} 命中 ${state.revisionScope.tileIds.join(', ')}；请用 pm_tile_task({projectId,tileId}) 明确指定范围内的 tileId。`], revisionScope: state.revisionScope, nextAction: `call pm_tile_task({projectId:"${state.id}",tileId:"${state.revisionScope.tileIds[0]}"})` };
      if (includeRedo) throw new Error('指定 tileId 才能重做已完成的分块；所有块都已完成，请调用 pm_final_check。');
      return { ok: true, projectId: state.id, allTilesDone: true, prompt: null, nextAction: 'call pm_final_check' };
    }
    const revision = tile.status === 'ok' || !!state.final;
    const scoped = state.revisionScope && Array.isArray(state.revisionScope.tileIds) && state.revisionScope.tileIds.includes(tile.id);
    if (state.revisionScope && !scoped) return { ok: false, projectId: state.id, tileId: tile.id, code: 'E_REVISION_SCOPE', errors: [`本次用户确认的修订范围 ${state.revisionScope.area} 只命中 ${state.revisionScope.tileIds.join(', ')}；${tile.id} 不在范围内，不能改动。`], revisionScope: state.revisionScope, nextAction: `call pm_tile_task({projectId:"${state.id}",tileId:"${state.revisionScope.tileIds[0]}"})` };
    return { ok: true, projectId: state.id, tileId: tile.id, status: tile.status, mode: revision ? 'same-project-revision' : 'first-pass', ...(revision ? { priorCandidate: state.final ? { savePath: state.final.savePath, saveHash: state.final.saveHash } : null, revisionNote: '这是同一项目内对已完成块的修订；不是新任务。只重交此块及必要相关块，未命中块保持；提交后旧final/review摘要进入revisionHistory，新结果必须重新通过预检/真实3D/用户验收，不能沿用旧验收。' } : {}), ...(scoped ? { revisionScope: state.revisionScope, previousReply: tile.reply || '' } : {}), zoneId: tile.zoneId || null, zoneRole: tile.zoneRole || null, prompt: tilePrompt(state, tile) + furniturePreferenceNotice(state), issues: tile.issues || [], nextAction: `reply with the ${tile.id} ${revision ? 'revision ' : ''}design and call pm_submit_tile({tileId:"${tile.id}", text})` };
  }
  submitTile(projectId, tileId, text) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '提交分块施工');
    ensurePlan(state);
    ensureMapEditAllowed(state, 'pm_submit_tile');
    ensurePlanApproved(state);
    const tile = state.tiles.find((entry) => entry.id.toUpperCase() === String(tileId || '').toUpperCase());
    if (!tile) throw new Error(`Unknown tile id ${tileId}. Use a tile id from pm_status.`);
    if (typeof text !== 'string' || !text.trim()) throw new Error('pm_submit_tile requires the complete design text.');
    const activeScope = state.revisionScope && Array.isArray(state.revisionScope.tileIds) && state.revisionScope.tileIds.includes(tile.id) ? state.revisionScope : null;
    if (state.revisionScope && !activeScope) return { ok: false, projectId: state.id, tileId: tile.id, code: 'E_REVISION_SCOPE', errors: [`本次用户确认的修订范围 ${state.revisionScope.area} 只命中 ${state.revisionScope.tileIds.join(', ')}；${tile.id} 不在范围内，未合并任何改动。`], revisionScope: state.revisionScope, note: 'Tile was not merged and existing project state was not changed.', ...publicStatus(state), nextAction: `call pm_tile_task({projectId:"${state.id}",tileId:"${state.revisionScope.tileIds[0]}"})` };
    const wasOk = tile.status === 'ok';
    const simulation = replayProject(state, tile.id, text);
    if (!simulation.ok) {
      const errors = [...new Set(simulation.targetResult.errors)];
      const warnings = [...new Set(simulation.targetResult.warnings)];
      if (!wasOk) {
        tile.status = 'error';
        tile.reply = text;
        tile.issues = errors;
        tile.warnings = warnings;
        tile.terrainChanged = simulation.targetResult.terrainChanged;
        tile.objects = 0;
        tile.usedCatalogIds = [];
        this.save(state);
      }
      return {
        ok: false, projectId: state.id, tileId: tile.id, errors, warnings,
        note: wasOk ? '旧的已合并版本仍然保留；请修正并重新提交这一块。' : '本块尚未合并；请修正后重新提交。',
        ...publicStatus(state), nextAction: publicStatus(state).nextAction,
      };
    }
    const simulatedTile = simulation.results?.[tile.id] || simulation.targetResult;
    const tileViolations = blockedPreferenceIds(state, (simulatedTile?.applied?.objects || []).map((obj) => obj.catalogId).filter(Boolean));
    if (tileViolations.length) return { ok: false, projectId: state.id, tileId: tile.id, code: 'E_FURNITURE_PREFERENCE_EXCLUDED', errors: [`furniture_preference_excluded: ${tileViolations.join(', ')}`], blockedCatalogIds: tileViolations, note: 'Tile was not merged and existing project state was not changed. Replace the excluded ids using pm_catalog.', ...publicStatus(state), nextAction: publicStatus(state).nextAction };
    const scopeDiff = activeScope ? revisionScopeDiff(state.workBase, simulation.workBase, activeScope.bounds || parseArea(activeScope.area, state.base.width, state.base.height)) : null;
    if (scopeDiff) {
      const diff = scopeDiff;
      if (!diff.clean) return { ok: false, projectId: state.id, tileId: tile.id, code: 'E_REVISION_SCOPE', errors: [`revision scope violated: 范围外地形改动 ${diff.terrainChangedOutside} 格、范围外新增物件 ${diff.objectsAddedOutside} 个、范围外移除/移动物件 ${diff.objectsRemovedOutside} 个。只允许修改 ${activeScope.area}；请按 pm_tile_task 返回的当前完整回复保留范围外原位后重试。`], revisionDiff: diff, revisionScope: activeScope, note: 'Tile was not merged and existing accepted workBase/acceptance state was not changed.', ...publicStatus(state), nextAction: `fix outside-scope differences with pm_tile_task({projectId:"${state.id}",tileId:"${tile.id}"}) then pm_submit_tile` };
    }
    state.workBase = simulation.workBase;
    for (const entry of state.tiles) {
      const result = simulation.results[entry.id];
      if (!result) continue;
      if (entry.id === tile.id) {
        entry.status = 'ok';
        entry.reply = text;
        entry.issues = [];
        entry.warnings = result.warnings;
        entry.objects = result.applied.objects.length;
        entry.terrainChanged = result.terrainChanged;
        entry.usedCatalogIds = [...new Set((result.applied.objects || []).map((obj) => obj.catalogId).filter(Boolean))];
        entry.submittedAt = new Date().toISOString();
      } else {
        entry.status = 'ok';
        entry.issues = [];
        entry.warnings = result.warnings;
        entry.objects = result.applied.objects.length;
        entry.terrainChanged = result.terrainChanged;
        entry.usedCatalogIds = [...new Set((result.applied.objects || []).map((obj) => obj.catalogId).filter(Boolean))];
      }
    }
    // Keep a bounded pointer to the previously reviewed deliverable before
    // reopening a tile. This is an append-only history record only; existing
    // files remain untouched and a later save must still pass all gates.
    if (state.final) { state.revisionHistory = [...(Array.isArray(state.revisionHistory) ? state.revisionHistory : []), { at: new Date().toISOString(), revisedTileId: tile.id, previousFinal: { savePath: state.final.savePath, saveHash: state.final.saveHash, preflightVersion: state.final.preflightVersion || null }, previousReviewVerdict: state.review?.verdict || null, previousUserAccepted: state.userReview?.accepted === true, previousFinalizedReport: state.finalized?.reportPath || null, previousLibraryEntryId: state.libraryDecision?.entryId || state.library?.entryId || null, ...(activeScope ? { revisionScope: { area: activeScope.area, bounds: activeScope.bounds || null, tileIds: activeScope.tileIds || [], confirmedAt: activeScope.confirmedAt || null, revisionDiff: scopeDiff } } : {}) }].slice(-20); }
    if (activeScope) state.revisionScope = null;
    state.final = null;
    state.review = null;
    state.finalized = null;
    state.userReview = null;
    state.candidateTimestamp = new Date().toISOString();
    state.phase = state.tiles.every((entry) => entry.status === 'ok') ? 'tiles_ready' : 'tiles';
    this.save(state);
    const stage = stageCheckStatus(state);
    return {
      ok: true, projectId: state.id, tileId: tile.id, tileStatus: 'ok', terrainChanged: tile.terrainChanged,
      warnings: tile.warnings, objects: tile.objects,
      ...compactStatus(state),
      stageCheck: stage,
      batch: state.tiles.some((entry) => entry.status !== 'ok')
        ? { remainingTiles: state.tiles.filter((entry) => entry.status !== 'ok').length, nextTileId: state.tiles.find((entry) => entry.status !== 'ok')?.id || null, continueWithoutAsking: true, note: stage.due ? `本块已保存并通过校验。现在阶段自检到期（${stage.reason}）：先调用 pm_stage_preview({projectId:"${state.id}"}) 查看真实 3D、再用 pm_stage_review 记录五项检查；如判 revise 先修正并再次预览 pass，之后才继续下一块。` : '本块已保存并通过校验。用户已批准总平面与连续施工；直接继续下一块的工具循环，每次自检留档，不要停下来询问是否继续。' }
        : { remainingTiles: 0, nextTileId: null, continueWithoutAsking: true, note: '所有区块已完成并已保存。现在直接调用 pm_final_check，继续真实3D预览/评审/整理，不要只汇报进度后停下。' },
      nextAction: defaultNextAction(state),
    };
  }
  /**
   * Render/find the exact 2D selection-boundary audit for a passed final
   * candidate. Returns null when savePath is not a project's current final.
   */
  ensureAreaAuditPreviewForSave(savePath, options = {}) {
    if (!savePath) return null;
    const resolved = path.resolve(savePath);
    if (!fs.existsSync(this.projectsDir)) return null;
    for (const entry of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let state;
      try { state = this.load(entry.name); } catch { continue; }
      if (!state.final || path.resolve(state.final.savePath) !== resolved) continue;
      if (!state.final.areaAudit || !state.final.saveHash) throw new Error('最终候选缺少选区审计数据；请重新运行 pm_final_check。');
      const pngPath = options.pngPath ? path.resolve(options.pngPath) : areaAuditPreviewPath(state);
      if (options.render !== false || !fs.existsSync(pngPath)) {
        renderAreaAuditPreview({
          workBase: state.workBase, area: state.area, audit: state.final.areaAudit,
          title: state.plan?.title || 'PetitMaker 设计', pngPath,
        });
      }
      const bytes = fs.readFileSync(pngPath);
      const width = bytes.length >= 24 ? bytes.readUInt32BE(16) : 0;
      const height = bytes.length >= 24 ? bytes.readUInt32BE(20) : 0;
      return {
        projectId: state.id, savePath: resolved, saveHash: state.final.saveHash,
        path: pngPath, bytes, size: bytes.length, width, height, sha256: sha256(bytes), audit: state.final.areaAudit,
      };
    }
    return null;
  }
  /** Prepare a real 3D stage preview of the currently accepted tiles (read-only for final/review gates). */
  stagePreviewSave(projectId = null) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '施工阶段预览');
    ensurePlan(state);
    ensurePlanApproved(state);
    if (state.phase === 'closed') throw new Error('项目已经关闭，不能再做施工中阶段预览；已保存的成图请用 pm_preview_3d。');
    if (state.final) throw new Error('项目已经有最终候选；请按最终流程调用 pm_preview_3d 和 pm_record_review，阶段预览只用于尚未 final_check 的施工中状态。');
    const status = stageCheckStatus(state);
    if (status.used >= status.max) throw new Error(`阶段自检次数已用完（最多 ${status.max} 次）；请按最近一次自检结论处理，完成剩余施工并进入 pm_final_check。`);
    if (status.awaitingReview) throw new Error(`阶段预览 ${status.awaitingReview} 还没有调用 pm_stage_review；先记录检查结论，再继续施工或预览。`);
    if (status.newSinceLast < 1) throw new Error('上次阶段预览之后还没有新的已接受施工块；不要重复截图同一状态。');
    const sequence = status.used + 1;
    const save = stableFinalSave(state);
    const saveText = JSON.stringify(save);
    const saveHash = sha256(saveText);
    if (state.stagePreviewFailure?.saveHash === saveHash) {
      const error = new Error(`当前已接受地图状态在官方站点预览中已失败，未再次启动浏览器。上次失败：${String(state.stagePreviewFailure.message || '').slice(0, 700)} 请先修改有问题的分块/物件并重新 pm_submit_tile，再调用 pm_stage_preview。`);
      error.code = 'E_STAGE_PREVIEW_SAME_STATE';
      throw error;
    }
    let preflight;
    try { preflight = preflightSave(save); } catch { preflight = null; }
    if (preflight && preflight.valid === false) {
      const lines = preflightErrorLines(preflight).slice(0, 40);
      const error = new Error(`官方兼容预检未通过，未启动真实站点预览（避免反复启动浏览器）。请先按这些官方提示修复对应分块/物件，再 pm_submit_tile 后重新 pm_stage_preview：${lines.join(' | ') || '未知官方摆放问题'}`);
      error.code = 'E_STAGE_PREVIEW_PREFLIGHT';
      error.issues = lines;
      throw error;
    }
    const savePath = path.join(this.projectDir(state.id), 'stage-checks', `checkpoint-${sequence}-${saveHash.slice(0, 12)}.json`);
    atomicWrite(savePath, saveText);
    const acceptedTileIds = state.tiles.filter((tile) => tile.status === 'ok').map((tile) => tile.id);
    const remainingTileIds = state.tiles.filter((tile) => tile.status !== 'ok').map((tile) => tile.id);
    return { ok: true, projectId: state.id, checkId: `stage-${sequence}`, sequence, savePath, saveHash, acceptedTileIds, remainingTileIds, reason: status.reason || 'on-demand', due: status.due, stageCheck: status };
  }

  /** Append the verified real preview capture to the project's bounded stage-check history. */
  recordStagePreview(projectId, capture = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '记录阶段预览');
    const status = stageCheckStatus(state);
    if (status.used >= status.max) throw new Error(`阶段自检次数已用完（最多 ${status.max} 次）。`);
    if (status.awaitingReview) throw new Error(`阶段预览 ${status.awaitingReview} 还没有调用 pm_stage_review。`);
    if (status.newSinceLast < 1) throw new Error('上次阶段预览之后还没有新的已接受施工块；不要重复记录同一状态。');
    const sequence = status.used + 1;
    const checkId = `stage-${sequence}`;
    if (!capture.savePath || !capture.saveHash || !capture.shotPath || !capture.shotSha256) throw new Error('recordStagePreview requires savePath, saveHash, shotPath and shotSha256.');
    const stageDir = path.join(this.projectDir(state.id), 'stage-checks');
    if (!path.resolve(capture.savePath).startsWith(stageDir + path.sep)) throw new Error('阶段预览 savePath 不是本项目的阶段检查文件。');
    if (sha256File(capture.savePath) !== capture.saveHash) throw new Error('阶段预览 save 文件已被改动或哈希不匹配。');
    if (sha256File(capture.shotPath) !== capture.shotSha256) throw new Error('阶段预览截图文件已被改动或哈希不匹配。');
    const check = {
      id: checkId, at: new Date().toISOString(), sequence,
      acceptedTileIds: state.tiles.filter((tile) => tile.status === 'ok').map((tile) => tile.id),
      remainingTileIds: state.tiles.filter((tile) => tile.status !== 'ok').map((tile) => tile.id),
      savePath: path.resolve(capture.savePath), saveHash: capture.saveHash,
      shotPath: path.resolve(capture.shotPath), shotSha256: capture.shotSha256,
      width: capture.width || null, height: capture.height || null, bytes: capture.bytes || null,
      ...(capture.regionalShotPath ? { regionalShotPath: path.resolve(capture.regionalShotPath), regionalShotSha256: capture.regionalShotSha256 || null } : {}),
      reason: capture.reason || status.reason || 'on-demand', due: status.due === true, review: null,
    };
    state.stageChecks = [...(Array.isArray(state.stageChecks) ? state.stageChecks : []), check].slice(-10);
    state.stagePreviewFailure = null;
    this.save(state);
    return { ok: true, projectId: state.id, stageCheck: stageCheckSummary(check), stageCheckStatus: stageCheckStatus(state), nextAction: `Inspect the actual stage 3D screenshot(s) for ${checkId}, then call pm_stage_review({projectId:"${state.id}",checkId:"${checkId}",verdict,checklist,issues,notes}). Do not treat this as the final user review and do not show stage screenshots to the user as a finished map.` };
  }

  /** Persist a bounded failure hint so an unchanged accepted state is not launched again. */
  recordStagePreviewFailure(projectId, { saveHash, message } = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '记录阶段预览失败');
    const same = state.stagePreviewFailure?.saveHash === saveHash;
    state.stagePreviewFailure = {
      saveHash: saveHash || null, message: String(message || '').slice(0, 2000), at: new Date().toISOString(),
      count: same ? (state.stagePreviewFailure.count || 0) + 1 : 1,
    };
    this.save(state);
    return { ok: true, projectId: state.id, stagePreviewFailure: state.stagePreviewFailure };
  }

  /** Record the model's visual self-review of a captured stage preview. */
  recordStageReview(projectId, args = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '记录阶段自检');
    const checks = Array.isArray(state.stageChecks) ? state.stageChecks : [];
    const check = checks.find((entry) => entry.id === args.checkId);
    if (!check) throw new Error(`Unknown stage checkId ${args.checkId}. Call pm_stage_preview first and use its checkId.`);
    if (check.review) throw new Error(`阶段检查 ${check.id} 已经有结论，不能重复改写；新的修正请重新 pm_stage_preview。`);
    if (!['pass', 'revise'].includes(args.verdict)) throw new Error('pm_stage_review verdict must be "pass" or "revise".');
    if (typeof args.notes !== 'string' || !args.notes.trim()) throw new Error('pm_stage_review requires non-empty notes describing what you actually saw in the real 3D preview.');
    const checklist = args.checklist;
    if (!checklist || typeof checklist !== 'object' || Array.isArray(checklist)) throw new Error('pm_stage_review requires a checklist object with the five named checks.');
    const keys = Object.keys(checklist).sort();
    if (JSON.stringify(keys) !== JSON.stringify([...STAGE_CHECK_KEYS].sort())) throw new Error(`checklist must contain exactly: ${STAGE_CHECK_KEYS.join(', ')}`);
    for (const key of STAGE_CHECK_KEYS) if (!['pass', 'issue', 'not_applicable'].includes(checklist[key])) throw new Error(`checklist.${key} must be "pass", "issue" or "not_applicable".`);
    if (!Array.isArray(args.issues)) throw new Error('pm_stage_review requires issues (an array; use [] when verdict is pass).');
    const issues = args.issues.map((issue) => String(issue || '').trim()).filter(Boolean);
    const hasIssue = STAGE_CHECK_KEYS.some((key) => checklist[key] === 'issue');
    if (args.verdict === 'revise' && (!issues.length || !hasIssue)) throw new Error('verdict "revise" requires at least one issue and at least one checklist value "issue".');
    if (args.verdict === 'pass' && (issues.length || hasIssue)) throw new Error('verdict "pass" requires issues:[] and no checklist value "issue".');
    if (sha256File(check.shotPath) !== check.shotSha256) throw new Error('阶段预览截图已被改动或哈希不匹配；请重新 pm_stage_preview。');
    check.review = { verdict: args.verdict, checklist:Object.fromEntries(STAGE_CHECK_KEYS.map((key) => [key, checklist[key]])), issues, notes: args.notes.trim(), at: new Date().toISOString() };
    this.save(state);
    const status = stageCheckStatus(state);
    return {
      ok: true, projectId: state.id, checkId: check.id, review: check.review, stageCheck: stageCheckSummary(check), stageCheckStatus: status,
      nextAction: args.verdict === 'revise'
        ? 'Do not finalize. Fix the recorded issues with pm_tile_task + pm_submit_tile, then call pm_stage_preview again and record a pass before pm_final_check.'
        : 'If pending tiles remain, continue pm_tile_task + pm_submit_tile; when all tiles are accepted call pm_final_check.',
    };
  }

  finalCheck(projectId = null) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '最终预检');
    ensurePlan(state);
    ensureMapEditAllowed(state, 'pm_final_check');
    const lastStage = (Array.isArray(state.stageChecks) ? state.stageChecks : []).slice(-1)[0];
    if (lastStage && (!lastStage.review || lastStage.review.verdict !== 'pass')) {
      const awaiting = !lastStage.review;
      return {
        ok: false, projectId: state.id, code: 'E_STAGE_REVIEW_OPEN',
        issues: [{ level: 'err', text: awaiting ? `阶段预览 ${lastStage.id} 尚未记录 pm_stage_review 结论。` : `阶段自检 ${lastStage.id} 结论为 revise，问题尚未通过下一次阶段预览验证。` }],
        nextAction: awaiting ? `call pm_stage_review({projectId:"${state.id}",checkId:"${lastStage.id}",verdict,checklist,issues,notes})` : `fix the issues with pm_tile_task + pm_submit_tile, then call pm_stage_preview({projectId:"${state.id}"}) and pm_stage_review pass before pm_final_check`,
        ...publicStatus(state),
      };
    }
    const usedViolations = blockedPreferenceIds(state, state.tiles.flatMap((tile) => Array.isArray(tile.usedCatalogIds) ? tile.usedCatalogIds : []));
    if (usedViolations.length) return { ok: false, projectId: state.id, code: 'E_FURNITURE_PREFERENCE_EXCLUDED', issues: [{ level: 'err', text: `furniture_preference_excluded in accepted tiles: ${usedViolations.join(', ')}` }], blockedCatalogIds: usedViolations, nextAction: 'Ask the user whether to relax the hard preference or revise affected tiles with allowed alternatives; do not finalize while excluded ids remain.', ...publicStatus(state) };
    const checked = runFinalCheck(state);
    for (const issue of checked.issues) {
      if (issue.level === 'err' && /^还有 \d+ 块没有完成/.test(issue.text)) { /* already in issues */ }
    }
    if (!checked.ok) {
      state.final = null;
      state.review = null;
      state.finalized = null;
      state.userReview = null;
      state.phase = state.tiles.every((tile) => tile.status === 'ok') ? 'tiles_ready' : 'tiles';
      this.save(state);
      return { ok: false, projectId: state.id, issues: checked.issues, preflightVersion: checked.preflight?.info?.version || null, nextAction: 'fix the listed errors with pm_tile_task + pm_submit_tile (or rename ids) and rerun pm_final_check', ...publicStatus(state) };
    }
    const saveText = JSON.stringify(checked.save);
    const saveHash = sha256(saveText);
    const finalDir = path.join(this.projectDir(state.id), 'final');
    const savePath = path.join(finalDir, `save-${saveHash.slice(0, 12)}.json`);
    atomicWrite(savePath, saveText);
    const sameCandidate = state.final?.saveHash === saveHash;
    state.final = {
      savePath, saveHash,
      generatedAt: new Date().toISOString(),
      ...(Array.isArray(state.revisionHistory) && state.revisionHistory.length ? { revisionFrom: state.revisionHistory[state.revisionHistory.length - 1].previousFinal?.saveHash || null, revisionCount: state.revisionHistory.length } : {}),
      preflightVersion: checked.preflight?.info?.version || null,
      preflightSourceCommit: checked.preflight?.info?.sourceCommit || null,
      areaAudit: areaAudit(state),
      warnings: checked.issues.filter((issue) => issue.level === 'warn').map((issue) => issue.text),
    };
    if (!sameCandidate) { state.review = null; state.finalized = null; state.userReview = null; }
    state.phase = 'final_ready';
    this.save(state);
    return {
      ok: true, projectId: state.id, issues: checked.issues, savePath, saveHash,
      preflightVersion: checked.preflight?.info?.version || null,
      ...publicStatus(state),
      nextAction: `call pm_preview_3d({savePath:"${savePath}"}) to view the real 3D, then call pm_record_review with the returned shotPath`,
    };
  }
  ledger() {
    try { return JSON.parse(fs.readFileSync(this.ledgerFile, 'utf8')); } catch { return { captures: [] }; }
  }
  recordReview(projectId, { shotPath, verdict, notes, issues = [] } = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '记录真实3D评审');
    if (!state.final) throw new Error('还没有通过全图检查的候选存档。先调用 pm_final_check。');
    if (!['accepted', 'changes_required'].includes(verdict)) throw new Error('verdict must be "accepted" or "changes_required".');
    if (typeof notes !== 'string' || !notes.trim()) throw new Error('pm_record_review requires non-empty notes describing what you inspected in the real 3D screenshot and exact selection-boundary audit.');
    if (!shotPath) throw new Error('pm_record_review requires shotPath from a real pm_preview_3d result.');
    const resolved = path.resolve(shotPath);
    const captures = this.ledger().captures || [];
    const capture = [...captures].reverse().find((entry) => path.resolve(entry.shotPath) === resolved && entry.saveHash === state.final.saveHash);
    if (!capture) throw new Error('That shotPath is not a recorded real 3D preview of the CURRENT candidate save. Call pm_preview_3d with the current final save path and use its returned shotPath.');
    if (!fs.existsSync(resolved)) throw new Error(`The recorded 3D screenshot no longer exists: ${resolved}`);
    if (sha256File(resolved) !== capture.shotSha256) throw new Error('The recorded 3D screenshot has changed since capture; run pm_preview_3d again.');
    const needsBoundary = state.version >= 2 && state.concept?.approved === true;
    let boundaryPath = null, boundarySha = null;
    if (needsBoundary) {
      const expectedBoundary = path.resolve(areaAuditPreviewPath(state));
      boundaryPath = capture.areaAuditPreviewPath ? path.resolve(capture.areaAuditPreviewPath) : '';
      boundarySha = capture.areaAuditPreviewSha256 || '';
      if (!boundaryPath || !boundarySha) throw new Error('This v0.4 review is missing its exact selection-boundary audit preview. Call pm_preview_3d again on the current final candidate so both images are captured.');
      if (boundaryPath !== expectedBoundary) throw new Error('The recorded selection-boundary audit does not belong to this final candidate; rerun pm_preview_3d.');
      if (!fs.existsSync(boundaryPath)) throw new Error(`The recorded selection-boundary audit no longer exists: ${boundaryPath}`);
      if (sha256File(boundaryPath) !== boundarySha) throw new Error('The selection-boundary audit image has changed since capture; rerun pm_preview_3d.');
      if (JSON.stringify(capture.areaAudit) !== JSON.stringify(state.final.areaAudit)) throw new Error('The captured boundary audit metrics are stale for this candidate; rerun pm_preview_3d.');
    }
    const review = {
      verdict, notes: notes.trim(), issues: Array.isArray(issues) ? issues.map(String) : [],
      shotPath: resolved, saveHash: state.final.saveHash, shotSha256: capture.shotSha256,
      ...(needsBoundary ? { areaAuditPreviewPath: boundaryPath, areaAuditPreviewSha256: boundarySha } : {}),
      reviewedAt: new Date().toISOString(),
    };
    if (verdict === 'accepted' && state.review?.verdict === 'changes_required' && state.review.saveHash === state.final.saveHash) {
      throw new Error('上一轮 3D 评审要求修改，但当前候选存档没有变化。请先按评审意见修改并重新通过 pm_final_check，再重新预览和评审。');
    }
    state.review = review;
    state.reviewHistory = state.reviewHistory || [];
    state.reviewHistory.push(review);
    state.phase = verdict === 'accepted' ? 'reviewed' : 'review_changes_requested';
    this.save(state);
    return { ok: true, ...publicStatus(state), review: publicStatus(state).review, nextAction: defaultNextAction(state) };
  }
  finalize(projectId = null) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '最终定稿');
    if (!state.final) throw new Error('没有可交付的最终候选。先通过 pm_final_check。');
    if (!state.review || state.review.verdict !== 'accepted') throw new Error('最终交付前必须记录一次 accepted 的真实 3D 评审。先调用 pm_preview_3d 和 pm_record_review。');
    if (state.review.saveHash !== state.final.saveHash) throw new Error('3D 评审不是针对当前最终候选的；请重新预览并评审。');
    if (!fs.existsSync(state.final.savePath) || sha256File(state.final.savePath) !== state.final.saveHash) throw new Error('最终候选文件丢失或已被改动；请重新运行 pm_final_check。');
    const needsBoundary = state.version >= 2 && state.concept?.approved === true;
    if (needsBoundary) {
      if (!state.review.areaAuditPreviewPath || !state.review.areaAuditPreviewSha256 || !fs.existsSync(state.review.areaAuditPreviewPath) || sha256File(state.review.areaAuditPreviewPath) !== state.review.areaAuditPreviewSha256) {
        throw new Error('最终交付前必须有与当前候选匹配且未被改动的选区边界审计图；请重新运行 pm_preview_3d 和 pm_record_review。');
      }
    }
    const reportDir = path.join(this.projectDir(state.id), 'final');
    const reportPath = path.join(reportDir, `report-${state.final.saveHash.slice(0, 12)}.md`);
    const lines = [];
    lines.push(`# ${state.plan.title || 'PetitMaker 设计'} · 最终交付`);
    lines.push('');
    lines.push(`- 项目：${state.id}`);
    lines.push(`- 底图：${state.base.label}（${state.base.width}×${state.base.height}）`);
    lines.push(`- 设计范围：${tileBoundsText(state.area)}；分块：${state.tileLayout?.algorithm === 'usable-connectivity-bands' ? `按可布置区域自适应，单块宽高上限 ${state.tileSize}×${state.tileSize}` : `固定 ${state.tileSize}×${state.tileSize}`}，共 ${state.tiles.length} 块`);
    lines.push(`- 地形目标：强制；留白：${publicStatus(state).stats.blankCount}/${publicStatus(state).stats.maxBlank}`);
    lines.push(`- 最终候选：${state.final.savePath}`);
    lines.push(`- 存档 SHA-256：${state.final.saveHash}`);
    lines.push(`- 官方预检：通过（official ${state.final.preflightVersion || ''}）`);
    if (state.final.areaAudit) {
      const a = state.final.areaAudit;
      lines.push(`- 选区审计：选区内地形改动 ${a.terrainChangedInside} 格；选区外 ${a.terrainChangedOutside} 格；新增物件 ${a.newObjects} 个（footprint 出界 ${a.newObjectsFootprintOutside}）；原物件移动/删除 ${a.originalObjectsMovedOrRemoved}；${a.clean ? '数据上无越界' : '请检查越界项'}`);
      lines.push('- 说明：选区外的原底图内容仍会出现在真实 3D 总览中，它们不是本次新增设计。');
    }
    lines.push(`- 3D 评审截图：${state.review.shotPath}`);
    if (state.review.areaAuditPreviewPath) lines.push(`- 选区边界审计图：${state.review.areaAuditPreviewPath}`);
    if (state.review.areaAuditPreviewSha256) lines.push(`- 选区边界审计图 SHA-256：${state.review.areaAuditPreviewSha256}`);
    lines.push(`- 评审结论：accepted`);
    lines.push('');
    lines.push('## 3D 自评记录');
    lines.push('');
    lines.push(state.review.notes);
    if (state.review.issues?.length) {
      lines.push('');
      lines.push('提到的条目：');
      for (const issue of state.review.issues) lines.push(`- ${issue}`);
    }
    const style = zoneStyleAudit(state);
    if (style) {
      lines.push('');
      lines.push('## 主题区共享风格与接缝复核（非阻断）');
      lines.push('');
      for (const zone of style.zones) {
        const shared = zone.sharedCatalogIds.length ? zone.sharedCatalogIds.map((id) => `${(BY_ID.get(id) || {}).zh || id}（${id}）`).join('、') : (zone.primaryTiles.length ? '无（同区仅一块已完或无共用目录种类，请人工复核）' : '无（该区无主责施工块，由相交施工块共同承接共享/过渡风格；请人工复核）');
        const supporting = zone.supportingTiles?.length ? `；另作为共享/过渡契约出现在 ${zone.supportingTiles.join('、')}` : '';
        lines.push(`- ${zone.zoneId}「${zone.name}」：主责 ${zone.primaryTiles.join('、') || '无'}；已完 ${zone.completedTiles.join('、') || '无'}；已完块共用目录物件：${shared}${supporting}`);
      }
      for (const seam of seamAudit(state)) {
        lines.push(`- 接缝 ${seam.pair}（${seam.zoneId}）：边界共 ${seam.boundaryCells} 格，地形衔接变化 ${seam.terrainTransitions} 格，道路可能断点 ${seam.roadGaps} 行/列；仅作人工复核参考`);
      }
    }
    if (state.final.warnings?.length) {
      lines.push('');
      lines.push('## 全图提醒（非阻断）');
      lines.push('');
      for (const warning of state.final.warnings) lines.push(`- ${warning}`);
    }
    lines.push('');
    lines.push(`生成时间：${new Date().toISOString()}`);
    atomicWrite(reportPath, lines.join('\n') + '\n');
    const zoneHighlights = (state.concept?.zones || []).map((z) => `${z.name}${z.theme ? '（' + z.theme + '）' : ''}`).slice(0, 6);
    const userSummary = {
      title: state.plan.title || state.concept?.title || '花园设计',
      highlights: zoneHighlights,
      audit: state.final.areaAudit ? { terrainChangedInside: state.final.areaAudit.terrainChangedInside, terrainChangedOutside: state.final.areaAudit.terrainChangedOutside, newObjects: state.final.areaAudit.newObjects, clean: state.final.areaAudit.clean === true } : null,
      modelSelfReview: '模型自检记录（不是用户验收、不是第三方验收）',
      modelSelfReviewNotes: state.review.notes || '',
      modelSelfReviewIssues: Array.isArray(state.review.issues) ? state.review.issues.slice(0, 5) : [],
      nextStep: '请查看最终真实3D截图和边界审计图；满意请明确接受，想改哪里直接说。尚未保存到地图库；用户明确接受并选择保存方式前不会自动保存。',
      technicalReportPath: reportPath,
    };
    const userSummaryPath = path.join(reportDir, `user-summary-${state.final.saveHash.slice(0, 12)}.md`);
    const userLines = [`# ${userSummary.title} · 成品摘要`, '', '## 这版做了什么', ...(zoneHighlights.length ? zoneHighlights.map((z) => `- ${z}`) : ['- 详见成品图']), '', '## 数据核对', userSummary.audit ? `- 选区内地形改动 ${userSummary.audit.terrainChangedInside} 格；选区外 ${userSummary.audit.terrainChangedOutside} 格；新增物件 ${userSummary.audit.newObjects} 个；${userSummary.audit.clean ? '数据上无越界' : '请检查越界项'}。` : '- 以技术报告为准', '', '## 模型自检（不是用户验收、不是第三方验收）', state.review.notes || '', ...(Array.isArray(state.review.issues) && state.review.issues.length ? ['', '自检提到的注意点：', ...state.review.issues.slice(0, 5).map((x) => `- ${x}`)] : []), '', '## 下一步', userSummary.nextStep, '']; atomicWrite(userSummaryPath, userLines.join('\n'));
    state.finalized = { savePath: state.final.savePath, reportPath, userSummaryPath, finalizedAt: new Date().toISOString(), saveHash: state.final.saveHash };
    state.userReview = null;
    state.phase = 'finalized';
    this.save(state);
    return { ok: true, ...publicStatus(state), savePath: state.final.savePath, reportPath, userSummaryPath, userSummary, saveHash: state.final.saveHash, reviewShotPath: state.review.shotPath, areaAuditPreviewPath: state.review.areaAuditPreviewPath || areaAuditPreviewPath(state) };
  }
  /** Record that the user was shown the final screenshot and explicitly accepted or requested changes. */
  recordUserReview(projectId, { accepted, notes = '', userAcceptanceQuote = '' } = {}) {
    const state = this.load(projectId);
    ensureProjectLifecycleWritable(state, '记录用户最终验收');
    if (!state.finalized) throw new Error('最终候选尚未完成 finalize；请先调用 pm_finalize，再把真实 3D 成图展示给用户。');
    if (typeof accepted !== 'boolean') throw new Error('pm_record_user_review requires accepted: true or false.');
    state.userReview = {
      accepted,
      notes: typeof notes === 'string' ? notes.trim().slice(0, 4000) : '',
      userAcceptanceQuote: accepted && typeof userAcceptanceQuote === 'string' && userAcceptanceQuote.trim() ? userAcceptanceQuote.trim().slice(0, 500) : null,
      saveHash: state.final.saveHash,
      at: new Date().toISOString(),
    };
    this.save(state);
    return { ok: true, projectId: state.id, ...publicStatus(state) };
  }
  listProjects() {
    if (!fs.existsSync(this.projectsDir)) return [];
    return fs.readdirSync(this.projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => ({
      id: entry.name,
      active: entry.name === this.activeId(),
      ...(() => { try { return publicStatus(this.load(entry.name)); } catch { return { invalid: true }; } })(),
    }));
  }
}

export function writePreviewCapture(dataDir, record) {
  const file = path.join(path.resolve(dataDir), 'preview-ledger.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let ledger = { captures: [] };
  try { ledger = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(ledger.captures)) ledger.captures = []; } catch { /* new ledger */ }
  ledger.captures = ledger.captures.filter((entry) => path.resolve(entry.shotPath) !== path.resolve(record.shotPath));
  ledger.captures.push(record);
  atomicWrite(file, JSON.stringify(ledger, null, 2));
  return record;
}

export function sha256FileForPlugin(file) { return sha256File(file); }

/** A compact catalog lookup used by the design agent. */
export function queryCatalog({ id, query, category, limit, scanAll = false } = {}) {
  if (id) {
    const item = BY_ID.get(String(id));
    return item ? { ok: true, item } : { ok: false, error: `Unknown item id: ${id}` };
  }
  const max = scanAll ? CATALOG.length : Math.max(1, Math.min(120, Number(limit) || 50));
  if (!query && !category) {
    const counts = {};
    for (const item of CATALOG) counts[item.cat] = (counts[item.cat] || 0) + 1;
    return {
      ok: true,
      total: CATALOG.length,
      categories: counts,
      hint: 'Call pm_catalog with query keywords (e.g. "路灯", "向日葵", "wooden") and/or category; use id for one full record. Available categories are keys above.',
    };
  }
  const words = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [];
  for (const item of CATALOG) {
    if (category && item.cat !== category) continue;
    const haystack = [item.id, item.zh, item.en, item.cat, item.series, item.part, ...(item.words || []), ...(item.colors || [])].join(' ').toLowerCase();
    if (!words.every((word) => haystack.includes(word))) continue;
    rows.push({
      id: item.id, zh: item.zh || item.en || '', cat: item.cat, w: item.w, h: item.h,
      load: item.load, colors: item.colors || [], series: item.series || '', part: item.part || '',
      traits: item.traits || [],
    });
    if (rows.length >= max) break;
  }
  return { ok: true, total: rows.length, truncated: rows.length >= max, items: rows, hint: 'Use the exact id in design replies. pm_catalog({id:"..."}) returns full details.' };
}
