/**
 * PetitMaker Design Kit — pure translation core.
 *
 * Turns the editor's save format into a small text the model can read, parses the
 * model's answer, and writes a save back. No DOM and no network here, so Node tests
 * can exercise the same code the page runs.
 */
(function (root) {
  'use strict';

  const MOUNTAIN = 1;
  const WATER = 2;
  const KEEP = null;

  /** The editor's wire rotation is degrees; the translator works in quarter turns. */
  function normalizeRotation(value) {
    const n = Number(value);
    if (n === 90 || n === 180 || n === 270) return n / 90;
    if (n === 0 || n === 1 || n === 2 || n === 3) return n;
    return 0;
  }

  function wireRotation(value) {
    return normalizeRotation(value) * 90;
  }

  /* ── run-length cells (same grammar as the editor) ─────────────── */

  function rleDecode(text, maxTokens) {
    if (text === '') return [];
    const tokens = [];
    for (const part of String(text).split(',')) {
      const star = part.indexOf('*');
      if (star > 0) {
        const count = Number(part.slice(0, star));
        const token = part.slice(star + 1);
        if (!Number.isInteger(count) || count <= 0) throw new Error('bad run count: ' + part);
        if (maxTokens !== undefined && tokens.length + count > maxTokens) throw new Error('more cells than the map holds');
        for (let i = 0; i < count; i++) tokens.push(token);
      } else {
        if (maxTokens !== undefined && tokens.length >= maxTokens) throw new Error('more cells than the map holds');
        tokens.push(part);
      }
    }
    return tokens;
  }

  function rleEncode(tokens) {
    if (tokens.length === 0) return '';
    const runs = [];
    let current = tokens[0];
    let count = 1;
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === current) {
        count++;
      } else {
        runs.push(count > 1 ? count + '*' + current : current);
        current = tokens[i];
        count = 1;
      }
    }
    runs.push(count > 1 ? count + '*' + current : current);
    return runs.join(',');
  }

  /** A save cell token (`_` or `t<type>:<elevation>...`) as `{type, elevation, raw}` or null. */
  function parseToken(token) {
    if (!token || token[0] !== 't') return null;
    const parts = token.slice(1).split(':');
    const type = Number(parts[0]);
    const elevation = Number(parts[1]);
    if (![0, MOUNTAIN, WATER].includes(type) || !Number.isInteger(elevation) || elevation < 0 || elevation > 9) return null;
    return { type, elevation, raw: token };
  }

  /** What one cell shows in the map text: sea/rim, beach, terrain, or plain grass. */
  function charOf(token, zone) {
    if (zone === 0 || zone === 4) return '#';
    if (zone === 1) return ',';
    const cell = parseToken(token);
    if (!cell) return '.';
    if (cell.type === MOUNTAIN) return String(cell.elevation);
    if (cell.type === WATER) return String.fromCharCode(97 + cell.elevation);
    return '.';
  }

  /** The token a design character means; `KEEP` leaves the cell as it is. */
  function tokenOfChar(ch) {
    if (ch === '.') return KEEP;
    if (ch === '0') return '_';
    if (/^[1-9]$/.test(ch)) return 't' + MOUNTAIN + ':' + ch;
    if (/^[a-j]$/.test(ch)) return 't' + WATER + ':' + (ch.charCodeAt(0) - 97);
    return undefined;
  }

  /* ── bases ─────────────────────────────────────────────────────── */

  function decodeZones(text, area) {
    const chars = rleDecode(text, area);
    return chars.map((c) => Number(c));
  }

  function baseFromMap(map) {
    const area = map.width * map.height;
    return {
      templateId: map.id,
      label: map.name,
      width: map.width,
      height: map.height,
      tokens: rleDecode(map.cells, area).map((t) => (t === '_' ? null : t)),
      zones: map.zones ? decodeZones(map.zones, area) : new Array(area).fill(2),
      objects: [],
      landmarks: map.landmarks || [],
    };
  }

  function baseFromSave(save, maps) {
    if (!save || typeof save !== 'object') throw new Error('不是有效的存档 JSON');
    if (save.version !== 3) throw new Error('只支持 version 3 的存档，当前是 ' + save.version);
    const templateId = save.templateId || (save.template && save.template.id);
    const known = maps && maps[templateId];
    const template = save.template && typeof save.template === 'object' ? save.template : null;
    const width = known ? known.width : template && template.width;
    const height = known ? known.height : template && template.height;
    if (!width || !height) throw new Error('存档里没有地图尺寸，且不是内置地图');
    const area = width * height;
    const tokens = rleDecode(save.cells, area).map((t) => (t === '_' ? null : t));
    if (tokens.length !== area) throw new Error('存档的格子数与地图尺寸不一致');

    let zones = new Array(area).fill(2);
    if (known && known.zones) zones = decodeZones(known.zones, area);
    else if (template && Array.isArray(template.zones)) {
      const flat = [];
      for (const row of template.zones) for (const v of row) flat.push(Number(v));
      if (flat.length === area) zones = flat;
    }

    const objects = Array.isArray(save.objects)
      ? save.objects.map((o) => (o && typeof o === 'object' ? Object.assign({}, o, { rotation: normalizeRotation(o.rotation) }) : o))
      : [];
    const objectIds = new Set();
    const repeatedIds = new Set();
    for (const o of objects) {
      if (!o || typeof o.id !== 'string' || !o.id) continue;
      if (objectIds.has(o.id)) repeatedIds.add(o.id);
      objectIds.add(o.id);
    }
    if (repeatedIds.size) {
      throw new Error('存档包含重复物件 id：' + [...repeatedIds].slice(0, 8).join('、')
        + (repeatedIds.size > 8 ? ' 等' : '') + '；官方导入会静默替换同 id 旧物件，请先统一重命名再导入');
    }
    const landmarks = known ? known.landmarks || [] : [];
    return {
      templateId: known ? known.id : templateId,
      label: known ? known.name : String(templateId || '自定义地图'),
      width,
      height,
      tokens,
      zones,
      objects,
      landmarks,
      template,
    };
  }

  /* ── the model's answer ────────────────────────────────────────── */

  const AREA_RE = /^area\s*:\s*\(?\s*(\d+)\s*,\s*(\d+)\s*\)?\s*[-–—~]\s*\(?\s*(\d+)\s*,\s*(\d+)\s*\)?$/i;

  function stripFences(text) {
    return String(text || '')
      .replace(/^\uFEFF/, '')
      .replace(/```[a-zA-Z]*\s*\n/g, '')
      .replace(/```/g, '');
  }

  /**
   * Parses the design script. Shape:
   *   title: ...
   *   area: x1,y1-x2,y2
   *   terrain:          (optional)
   *     rows...
   *   objects:
   *     id x y rotation
   */
  const TERRAIN_TYPES = {
    flat: 'flat', plain: 'flat', grass: 'flat', ground: 'flat', land: 'flat', 平: 'flat', 平地: 'flat', 草地: 'flat',
    mountain: 'mountain', hill: 'mountain', 山: 'mountain', 山体: 'mountain',
    water: 'water', 水: 'water', 水面: 'water',
    keep: 'keep', 保持: 'keep', 不改: 'keep',
  };

  const TERRAIN_RECT_RE = /^rect\s*[:(]?\s*\(?\s*(-?\d+)\s*,\s*(-?\d+)\s*\)?\s*(?:-|–|—|~|至)\s*\(?\s*(-?\d+)\s*,\s*(-?\d+)\s*\)?\s*[:：]?\s*([A-Za-z\u4e00-\u9fa5]+)(?:\s+(-?\d+))?/i;
  const TERRAIN_CELL_RE = /^cell\s*[:(]?\s*\(?\s*(-?\d+)\s*,\s*(-?\d+)\s*\)?\s*[:：]?\s*([A-Za-z\u4e00-\u9fa5]+)(?:\s+(-?\d+))?/i;

  function normalizeTerrainRow(line) {
    return line.replace(/[\s|,，、`]/g, '');
  }

  function parseTerrainEdit(line) {
    let m = TERRAIN_RECT_RE.exec(line);
    let kind = 'rect';
    if (!m) {
      m = TERRAIN_CELL_RE.exec(line);
      kind = 'cell';
    }
    if (!m) return { error: '地形指令看不懂：' + line };
    const type = TERRAIN_TYPES[String(m[kind === 'rect' ? 5 : 3]).toLowerCase()];
    if (!type) return { error: '地形类型只能是 flat / mountain / water：' + line };
    let x1;
    let y1;
    let x2;
    let y2;
    let levelValue;
    if (kind === 'rect') {
      x1 = +m[1]; y1 = +m[2]; x2 = +m[3]; y2 = +m[4];
      levelValue = m[6];
    } else {
      x1 = +m[1]; y1 = +m[2]; x2 = x1; y2 = y1;
      levelValue = m[4];
    }
    if (x1 > x2) [x1, x2] = [x2, x1];
    if (y1 > y2) [y1, y2] = [y2, y1];
    let level = levelValue === undefined ? (type === 'mountain' ? 1 : 0) : Number(levelValue);
    if (type === 'flat' || type === 'keep') level = 0;
    if (!Number.isInteger(level) || level < 0 || level > 9) return { error: '地形高度只能是 0–9：' + line };
    return { kind, x1, y1, x2, y2, type, level, line };
  }

  function terrainTokenFor(type, level) {
    if (type === 'flat') return null;
    if (type === 'mountain') return 't1:' + level;
    if (type === 'water') return 't2:' + level;
    return undefined;
  }

  function parseReply(text, opts) {
    const options = opts || {};
    const lines = stripFences(text).split(/\r?\n/);
    const out = { title: '', area: null, terrainRows: null, terrainEdits: null, terrainMode: null, objects: [], errors: [], warnings: [] };
    let mode = null;

    const addTerrainLine = (text) => {
      if (!text || /^[#/]{1,2}/.test(text) || /^共\s*\d+\s*行/.test(text) || /^（/.test(text)) return;
      if (text.includes(';') && /^(rect|cell)\b/i.test(text)) {
        for (const part of text.split(';')) addTerrainLine(part.trim());
        return;
      }
      if (/^(rect|cell)\b/i.test(text)) {
        if (out.terrainMode === 'grid') { out.errors.push('稀疏指令和整张网格不要混用：' + text); return; }
        out.terrainMode = 'sparse';
        const edit = parseTerrainEdit(text);
        if (edit.error) out.errors.push(edit.error);
        else out.terrainEdits.push(edit);
      } else {
        if (out.terrainMode === 'sparse' && out.terrainEdits.length) {
          out.errors.push('稀疏指令后面不能再写整张网格：' + text);
          return;
        }
        out.terrainMode = 'grid';
        out.terrainRows.push(normalizeTerrainRow(text));
      }
    };

    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      const trimmed = line.trim();
      if (!trimmed) continue;

      const title = /^title\s*:\s*(.+)$/i.exec(trimmed);
      if (title) { out.title = title[1].trim(); mode = null; continue; }

      const area = AREA_RE.exec(trimmed);
      if (area) {
        out.area = { x1: +area[1], y1: +area[2], x2: +area[3], y2: +area[4] };
        mode = null;
        continue;
      }
      const terrainHeader = /^terrain\s*:\s*(.*)$/i.exec(trimmed);
      if (terrainHeader) {
        mode = 'terrain';
        out.terrainRows = [];
        out.terrainEdits = [];
        out.terrainMode = null;
        addTerrainLine(terrainHeader[1].trim());
        continue;
      }
      if (/^objects\s*:/i.test(trimmed)) { mode = 'objects'; continue; }

      if (mode === 'terrain') {
        addTerrainLine(trimmed);
        continue;
      }
      if (mode === 'objects') {
        const parts = trimmed.split(/[\s,]+/).filter(Boolean);
        if (parts.length < 3) { out.errors.push('物件行格式不正确：' + trimmed); continue; }
        const [id, x, y, rot] = parts;
        const px = Number(x);
        const py = Number(y);
        let rotation = rot === undefined ? 0 : Number(rot);
        if (rotation === 90 || rotation === 180 || rotation === 270) rotation = rotation / 90;
        if (!Number.isInteger(px) || !Number.isInteger(py)) { out.errors.push('坐标不是整数：' + trimmed); continue; }
        if (![0, 1, 2, 3].includes(rotation)) { out.errors.push('旋转只能是 0–3：' + trimmed); continue; }
        out.objects.push({ id, x: px, y: py, rotation, line: trimmed });
        continue;
      }
    }

    if (!out.area) out.errors.push('缺少 area: x1,y1-x2,y2');
    else if (!options.mapWidth || !options.mapHeight) { /* bounds checked later */ }
    else {
      const a = out.area;
      if (a.x1 > a.x2 || a.y1 > a.y2) out.errors.push('area 的右下角要在左上角的右下方');
      if (a.x1 < 0 || a.y1 < 0 || a.x2 >= options.mapWidth || a.y2 >= options.mapHeight) {
        out.errors.push('area 超出了地图范围（0..' + (options.mapWidth - 1) + ', 0..' + (options.mapHeight - 1) + '）');
      }
    }

    if (out.terrainMode === 'sparse') {
      out.terrainRows = null;
      if (!out.terrainEdits.length) out.terrainEdits = null;
      if (out.terrainEdits && out.area) {
        for (const edit of out.terrainEdits) {
          if (edit.x1 < out.area.x1 || edit.y1 < out.area.y1 || edit.x2 > out.area.x2 || edit.y2 > out.area.y2) {
            out.errors.push('地形指令超出 area：' + edit.line);
          }
        }
      }
    } else if (out.terrainMode === 'grid') {
      out.terrainEdits = null;
      if (!out.terrainRows.length) out.terrainRows = null;
      else if (out.area) {
        const w = out.area.x2 - out.area.x1 + 1;
        const h = out.area.y2 - out.area.y1 + 1;
        let rows = out.terrainRows.slice(0, h);
        if (out.terrainRows.length !== h) {
          out.warnings.push('terrain 行数是 ' + out.terrainRows.length + '，应为 ' + h + '；已自动补齐/截断（补的是“保持原样”）');
        }
        while (rows.length < h) rows.push('.'.repeat(w));
        rows = rows.map((row, i) => {
          if (row.length === w) return row;
          out.warnings.push('terrain 第 ' + (i + 1) + ' 行宽度是 ' + row.length + '，应为 ' + w + '；已自动补齐/截断');
          return row.length < w ? row + '.'.repeat(w - row.length) : row.slice(0, w);
        });
        out.terrainRows = rows;
        for (const row of rows) {
          for (const ch of row) {
            if (tokenOfChar(ch) === undefined) { out.errors.push('terrain 出现不认识的字符「' + ch + '」'); break; }
          }
        }
      }
    } else {
      out.terrainRows = null;
      out.terrainEdits = null;
    }

    if (options.terrainAllowed === false && (out.terrainRows || out.terrainEdits)) {
      out.errors.push('这次不允许改地形，但回复里出现了 terrain 段');
      out.terrainRows = null;
      out.terrainEdits = null;
    }

    return out;
  }

  /* ── applying a design ─────────────────────────────────────────── */

  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }

  const hasTrait = (item, name) => Array.isArray(item.traits) && item.traits.some((t) => t === name || String(t).startsWith(name + ':'));

  function surfacesOf(item) {
    const traits = Array.isArray(item.traits) ? item.traits : [];
    const trait = traits.find((t) => String(t).startsWith('surfaces:'));
    if (!trait) return new Set(['ground']);
    const values = String(trait).slice('surfaces:'.length).split('/').filter(Boolean);
    return new Set(values.length ? values : ['ground']);
  }

  function editDistance(a, b) {
    const prev = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      let diag = prev[0];
      prev[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const old = prev[j];
        prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
        diag = old;
      }
    }
    return prev[b.length];
  }

  /** The closest catalog id, used only to explain likely wrong prefixes/typos. */
  function nearestCatalogId(id, catalog) {
    const lower = String(id).toLowerCase();
    const suffix = lower.includes('-') ? lower.slice(lower.indexOf('-') + 1) : lower;
    if (suffix) {
      const bySuffix = catalog.find((item) => item.id.toLowerCase().endsWith('-' + suffix));
      if (bySuffix) return bySuffix.id;
    }
    let best = null;
    let bestDistance = Infinity;
    for (const item of catalog) {
      const d = editDistance(lower, item.id.toLowerCase());
      if (d < bestDistance) { bestDistance = d; best = item.id; }
    }
    return best && bestDistance <= Math.max(3, Math.floor(lower.length * 0.3)) ? best : null;
  }

  /** Landmarks and objects already on the base map, as cell → owner label. */
  function occupancy(base, catalog) {
    const sizes = new Map();
    for (const item of catalog) sizes.set(item.id, item);
    const occupied = new Map();
    const put = (owner, x, y, w, h) => {
      for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) occupied.set((x + dx) + ',' + (y + dy), owner);
    };
    for (const l of base.landmarks || []) {
      put('地标 ' + l.id, Math.floor(Number(l.x)), Math.floor(Number(l.y)), Math.ceil(Number(l.width) || 1), Math.ceil(Number(l.height) || 1));
    }
    for (const obj of base.objects || []) {
      if (!obj || !obj.catalogId) continue;
      const item = sizes.get(obj.catalogId);
      put('已有物件 ' + obj.catalogId, Number(obj.x), Number(obj.y), item ? item.w : 1, item ? item.h : 1);
    }
    return occupied;
  }

  /** null when the whole footprint may stand there, else a reason code and owner. */
  function footprintProblem(base, item, x, y, occupied, area) {
    if (x < 0 || y < 0 || x + item.w > base.width || y + item.h > base.height) return { code: 'bounds' };
    if (area && (x < area.x1 || y < area.y1 || x + item.w - 1 > area.x2 || y + item.h - 1 > area.y2)) return { code: 'outside-area' };
    const waterOk = hasTrait(item, 'waterSpan');
    const stepOk = hasTrait(item, 'heightDrop') || hasTrait(item, 'waterSpan');
    const onSand = Array.isArray(item.traits) && item.traits.some((t) => String(t).includes('sand'));
    const surfaces = surfacesOf(item);
    const canGround = surfaces.has('ground') || surfaces.has('table');
    let terrainKey = null;
    let waterCount = 0;
    let total = 0;
    for (let dy = 0; dy < item.h; dy++) {
      for (let dx = 0; dx < item.w; dx++) {
        const cx = x + dx;
        const cy = y + dy;
        const index = cy * base.width + cx;
        total++;
        if (base.zones) {
          const zone = base.zones[index];
          if (zone !== 2 && !(zone === 1 && onSand)) return { code: 'zone' };
        }
        const token = base.tokens[index];
        const isWater = !!(token && token[0] === 't' && token[1] === '2');
        if (isWater) waterCount++;
        if (!stepOk) {
          const key = token ? token.split(':').slice(0, 2).join(':') : 'flat';
          if (terrainKey === null) terrainKey = key;
          else if (terrainKey !== key) return { code: 'step' };
        }
        const owner = occupied.get(cx + ',' + cy);
        if (owner) return { code: 'occupied', owner };
      }
    }
    if (!waterOk) {
      if (waterCount > 0 && waterCount < total) return { code: 'surface-mixed' };
      if (waterCount === total && total > 0 && !surfaces.has('water')) return { code: 'water' };
      if (waterCount === 0 && surfaces.has('water') && !canGround) return { code: 'needs-water' };
    }
    return null;
  }

  /** The nearest legal top-left corner for an item, spiralling out from where the AI put it. */
  function findLegalSpot(base, item, x, y, occupied, area) {
    for (let radius = 0; radius <= 24; radius++) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!footprintProblem(base, item, nx, ny, occupied, area)) return { x: nx, y: ny };
        }
      }
    }
    return null;
  }

  function applyDesign(base, design, catalog) {
    const result = { tokens: base.tokens.slice(), objects: [], errors: design.errors.slice(), warnings: (design.warnings || []).slice() };
    if (!design.area) return result;

    const a = design.area;
    if (design.terrainRows) {
      const badRows = new Set();
      design.terrainRows.forEach((row, r) => {
        for (let c = 0; c < row.length; c++) {
          const token = tokenOfChar(row[c]);
          if (token === undefined) continue;
          if (token === KEEP) continue;
          const x = a.x1 + c;
          const y = a.y1 + r;
          if (x < a.x1 || x > a.x2 || y < a.y1 || y > a.y2) continue;
          if (x < 0 || y < 0 || x >= base.width || y >= base.height) continue;
          if (base.zones && base.zones[y * base.width + x] !== 2) { badRows.add(r); continue; }
          result.tokens[y * base.width + x] = token === '_' ? null : token;
        }
      });
      for (const r of badRows) {
        result.errors.push('terrain 第 ' + (r + 1) + ' 行有改动落在海/沙滩/边界上；地形只能在草地（buildable）里改');
      }
    }
    if (design.terrainEdits) {
      for (const edit of design.terrainEdits) {
        const token = terrainTokenFor(edit.type, edit.level);
        if (token === undefined) continue;
        let bad = null;
        for (let y = edit.y1; y <= edit.y2 && !bad; y++) {
          for (let x = edit.x1; x <= edit.x2; x++) {
            if (x < a.x1 || x > a.x2 || y < a.y1 || y > a.y2) continue;
            if (x < 0 || y < 0 || x >= base.width || y >= base.height) continue;
            if (base.zones && base.zones[y * base.width + x] !== 2) { bad = { x, y }; break; }
          }
        }
        if (bad) {
          result.errors.push('地形 ' + edit.kind + ' ' + edit.x1 + ',' + edit.y1 + '-' + edit.x2 + ',' + edit.y2
            + ' 越过草地（' + bad.x + ',' + bad.y + ' 是海/沙滩/边界）；水/山只能在草地内画');
          continue;
        }
        for (let y = edit.y1; y <= edit.y2; y++) {
          for (let x = edit.x1; x <= edit.x2; x++) {
            if (x < a.x1 || x > a.x2 || y < a.y1 || y > a.y2) continue;
            if (x < 0 || y < 0 || x >= base.width || y >= base.height) continue;
            result.tokens[y * base.width + x] = token;
          }
        }
      }
    }

    const byId = new Map();
    for (const item of catalog) byId.set(item.id, item);

    const occupied = occupancy(base, catalog);
    const terrainBase = Object.assign({}, base, { tokens: result.tokens });

    design.objects.forEach((o, index) => {
      const item = byId.get(o.id);
      if (!item) {
        const near = nearestCatalogId(o.id, catalog);
        result.errors.push('目录里没有这个物件 id：' + o.id + (near ? '；你是不是想要 ' + near + '？' : ''));
        return;
      }
      if (o.x < a.x1 || o.y < a.y1 || o.x + item.w - 1 > a.x2 || o.y + item.h - 1 > a.y2) {
        result.errors.push('物件超出所选范围：「' + o.id + '」@ ' + o.x + ',' + o.y + '；请整个占地都放进 area ' + a.x1 + ',' + a.y1 + '-' + a.x2 + ',' + a.y2);
        return;
      }
      const problem = footprintProblem(terrainBase, item, o.x, o.y, occupied, null);
      if (problem) {
        const where = '「' + o.id + '」@ ' + o.x + ',' + o.y;
        const legal = findLegalSpot(terrainBase, item, o.x, o.y, occupied, a);
        const surfaces = surfacesOf(item);
        const waterOnly = surfaces.has('water') && !surfaces.has('ground') && !surfaces.has('table');
        const hint = legal
          ? '；建议移到 ' + legal.x + ',' + legal.y
          : (problem.code === 'needs-water' || waterOnly ? '；范围内没有合法水面，先在草地内挖水池' : '；范围内没有找到合法空地');
        if (problem.code === 'bounds') result.errors.push('物件超出地图：' + where + hint);
        else if (problem.code === 'zone') result.errors.push(where + ' 在不可建造区域（海/沙滩/边界）' + hint);
        else if (problem.code === 'water') result.errors.push(where + ' 压在水上' + hint);
        else if (problem.code === 'needs-water') result.errors.push(where + ' 只能放在水面上；请先在草地上挖水池' + hint);
        else if (problem.code === 'surface-mixed') result.errors.push(where + ' 占地一半在水一半在陆地，必须全部在水面或全部在陆地' + hint);
        else if (problem.code === 'step') result.errors.push(where + ' 跨高度/台阶，需要同一高度的平地' + hint);
        else if (problem.code === 'occupied') result.errors.push(where + ' 压住' + problem.owner + hint);
        else result.errors.push(where + ' 不能放在这里' + hint);
        return;
      }
      const groundToken = terrainBase.tokens[o.y * base.width + o.x];
      const elevation = groundToken && groundToken[0] === 't' ? Number(groundToken.split(':')[1]) || 0 : 0;
      result.objects.push({ id: 'ai-' + (index + 1), catalogId: o.id, x: o.x, y: o.y, rotation: o.rotation, elevation });
    });

    return result;
  }

  /** Footprint metadata the editor records for items whose current size differs from their baseline. */
  function recordFootprints(objects, catalog, baseline, isLandmark) {
    const byId = new Map();
    for (const item of catalog || []) if (item && item.id) byId.set(item.id, item);
    const seen = new Set();
    const out = {};
    for (const obj of objects || []) {
      const id = obj && obj.catalogId;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (typeof isLandmark === 'function' && isLandmark(id)) continue;
      const item = byId.get(id);
      if (!item) continue;
      const w = item.w !== undefined ? item.w : item.width;
      const h = item.h !== undefined ? item.h : item.height;
      if (typeof w !== 'number' || typeof h !== 'number') continue;
      const old = baseline && baseline[id];
      if (!Array.isArray(old) || old[0] !== w || old[1] !== h) out[id] = [w, h];
    }
    const outSorted = {};
    for (const id of Object.keys(out).sort()) outSorted[id] = out[id];
    return Object.keys(outSorted).length ? outSorted : undefined;
  }

  function buildSave(base, tokens, objects, options) {
    const all = (base.objects || []).filter((o) => o && o.catalogId).concat(objects);
    const wireObjects = all.map((o) => Object.assign({}, o, { rotation: wireRotation(o.rotation) }));
    const save = {
      format: 'petitmaker.map',
      version: 3,
      templateId: base.templateId,
      cells: rleEncode(tokens.map((t) => t || '_')),
      objects: wireObjects,
      metadata: { savedAt: new Date().toISOString() },
    };
    if (base.template) save.template = base.template;
    if (options && options.footprints && Object.keys(options.footprints).length) save.footprints = options.footprints;
    return save;
  }

  /** A rectangle of the map as text rows, with the ruler the model reads coordinates from.
   *  `marks` is an optional Set of "x,y" keys drawn as occupied cells. */
  function cropText(base, rect, marks) {
    const { x1, y1, x2, y2 } = rect;
    const w = x2 - x1 + 1;
    const tens = [];
    for (let c = 0; c < w; c++) {
      const x = x1 + c;
      tens.push(x % 10 === 0 ? '|' : ' ');
    }
    const header = '     ' + tens.join('');
    const nums = '     ' + Array.from({ length: w }, (_, c) => (x1 + c) % 10 === 0 ? '0' : ' ').join('');
    const rows = [header, nums];
    for (let y = y1; y <= y2; y++) {
      let line = '';
      for (let x = x1; x <= x2; x++) {
        if (marks && marks.has(x + ',' + y)) {
          line += 'o';
          continue;
        }
        const zone = base.zones[y * base.width + x];
        line += charOf(base.tokens[y * base.width + x], zone);
      }
      rows.push(String(y).padStart(3, ' ') + '  ' + line);
    }
    return rows.join('\n');
  }

  /* ── a tiny stored ZIP (icons are already compressed) ──────────── */

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /** Builds a ZIP with stored (uncompressed) entries from `{name, data: Uint8Array}`. */
  function zipStore(files) {
    const encoder = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = file.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034B50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      local.set(name, 30);
      parts.push(local, data);

      const cd = new Uint8Array(46 + name.length);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014B50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cd.set(name, 46);
      central.push(cd);
      offset += local.length + data.length;
    }
    const centralSize = central.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054B50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  const core = {
    MOUNTAIN, WATER,
    rleDecode, rleEncode, parseToken, charOf, tokenOfChar, normalizeRotation, wireRotation, recordFootprints,
    baseFromMap, baseFromSave, parseReply, applyDesign, buildSave, cropText,
    crc32, zipStore,
  };
  root.PMCore = core;
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
})(typeof globalThis !== 'undefined' ? globalThis : this);
