/**
 * Pending 2D range-selection requests.
 *
 * The Agent creates a request with pm_request_area. The DSH Client half renders
 * the returned map grid in a canvas, lets the user drag a rectangle and choose
 * a tile size, then sends a normal user message containing the selectionId.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const AREA_TILE_SIZES = [16, 24, 32, 48, 64];

function cellColorChar(base, index) {
  const zone = base.zones[index];
  const token = base.tokens[index];
  if (zone === 4) return '~'; // sea / boundary
  if (zone === 0) return '~'; // water
  if (zone === 1) return ','; // sand
  if (!token) return '.';
  const match = /^t1:(\d+)/.exec(String(token));
  if (match) return String(Math.min(9, Math.max(1, Number(match[1]) || 1)));
  return '#';
}

/** Compact JSON-safe view of the base for the canvas renderer. */
export function buildMapGrid(base, viewport = null) {
  const ox = viewport ? Math.max(0, Math.min(base.width - 1, Number(viewport.x1) || 0)) : 0;
  const oy = viewport ? Math.max(0, Math.min(base.height - 1, Number(viewport.y1) || 0)) : 0;
  const ex = viewport ? Math.max(ox, Math.min(base.width - 1, Number(viewport.x2) || ox)) : base.width - 1;
  const ey = viewport ? Math.max(oy, Math.min(base.height - 1, Number(viewport.y2) || oy)) : base.height - 1;
  let grid = '';
  for (let y = oy; y <= ey; y++) for (let x = ox; x <= ex; x++) grid += cellColorChar(base, y * base.width + x);
  const landmarks = (base.landmarks || []).filter((landmark) => landmark && landmark.id).map((landmark) => ({
    id: String(landmark.id), x: Number(landmark.x) - ox, y: Number(landmark.y) - oy, sourceX: Number(landmark.x), sourceY: Number(landmark.y),
    width: Number(landmark.width), height: Number(landmark.height),
  }));
  return { width: ex - ox + 1, height: ey - oy + 1, originX: ox, originY: oy, sourceWidth: base.width, sourceHeight: base.height, grid, landmarks };
}

export class AreaSelectionStore {
  constructor(dataDir) {
    this._root = typeof dataDir === 'function' ? dataDir : () => dataDir;
  }
  get dir() { return path.join(path.resolve(this._root()), 'area-requests'); }

  ensure() { fs.mkdirSync(this.dir, { recursive: true }); }

  _read(id) {
    if (!/^[a-f0-9-]{8,40}$/i.test(String(id || ''))) return null;
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8')); } catch { return null; }
  }

  _write(record) {
    this.ensure();
    fs.writeFileSync(path.join(this.dir, `${record.id}.json`), JSON.stringify(record));
    return record;
  }

  _all() {
    try {
      return fs.readdirSync(this.dir).filter((name) => /\.json$/i.test(name)).map((name) => this._read(name.slice(0, -5))).filter(Boolean);
    } catch { return []; }
  }

  /** A session has at most one current picker; creating a new request retire the previous one. */
  create(sessionId, { base, choice, sourceKey, name, ...meta }) {
    this.ensure();
    for (const old of this._all()) {
      if (old.sessionId === sessionId) {
        try { fs.unlinkSync(path.join(this.dir, `${old.id}.json`)); } catch { /* best effort */ }
      }
    }
    const map = buildMapGrid(base, meta.viewport || null);
    const record = {
      id: crypto.randomUUID(), sessionId, createdAt: new Date().toISOString(),
      choice, sourceKey, name: name || base.label, ...meta, ...map,
      fullArea: `0,0-${base.width - 1},${base.height - 1}`,
      tileSizes: AREA_TILE_SIZES,
    };
    return this._write(record);
  }

  pending(sessionId) {
    const matches = this._all().filter((record) => record.sessionId === sessionId).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return matches[0] || null;
  }

  get(sessionId, id) {
    const record = this._read(id);
    if (!record || (sessionId && record.sessionId !== sessionId)) return null;
    return record;
  }

  /** Save the rectangle/tile size chosen in the 2D canvas. The Host validates the actual coordinates. */
  choose(sessionId, id, { area, tileSize } = {}) {
    const record = this.get(sessionId, id);
    if (!record) throw new Error('选区请求不存在，可能已过期或已使用。请让 Agent 重新打开 2D 选区图。');
    const match = /^\s*(\d+)\s*,\s*(\d+)\s*[-–—~]\s*(\d+)\s*,\s*(\d+)\s*$/.exec(String(area || ''));
    if (!match) throw new Error('area 必须是 x1,y1-x2,y2');
    // The client maps pointer positions through the cropped viewport origin and
    // therefore submits source-map coordinates. Validate against source bounds,
    // never against the smaller cropped canvas dimensions.
    const x1 = Number(match[1]), y1 = Number(match[2]), x2 = Number(match[3]), y2 = Number(match[4]);
    const sourceWidth = record.sourceWidth || record.width, sourceHeight = record.sourceHeight || record.height;
    if (x1 > x2 || y1 > y2 || x1 < 0 || y1 < 0 || x2 >= sourceWidth || y2 >= sourceHeight) {
      throw new Error('选区超出地图范围，请重新在地图上框选。');
    }
    if (record.purpose === 'revision' && record.allowedArea) { const a = /^(\d+),(\d+)-(\d+),(\d+)$/.exec(record.allowedArea); if (a) { const ax1=+a[1],ay1=+a[2],ax2=+a[3],ay2=+a[4]; if (x1<ax1||y1<ay1||x2>ax2||y2>ay2) throw new Error(`修订只能选择已高亮的合法范围 ${record.allowedArea}；其他区域不在本次可处理范围。`); } }
    const size = Number(tileSize);
    if (!Number.isInteger(size) || size < 16 || size > 96 || size % 8 !== 0) throw new Error('tileSize 必须是 16–96 之间、8 的倍数。');
    record.area = `${x1},${y1}-${x2},${y2}`;
    record.tileSize = size;
    record.chosenAt = new Date().toISOString();
    this._write(record);
    return record;
  }

  remove(sessionId, id) {
    const record = this.get(sessionId, id);
    if (!record) return false;
    try { fs.unlinkSync(path.join(this.dir, `${id}.json`)); return true; } catch { return false; }
  }
}
