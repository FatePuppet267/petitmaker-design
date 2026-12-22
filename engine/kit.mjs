/**
 * Headless design engine for the PetitMaker plugin.
 *
 * Loads the pure 0.9.8 design-kit core plus the bundled official snapshot and
 * exposes construction helpers for the workflow tools. Nothing here touches
 * the DOM or the network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(HERE, 'data', name), 'utf8');

const dataWindow = new Function('window', read('maps.js') + '\n' + read('catalog.js') + '\n' + read('footprint-baseline.js') + '\n' + read('rules.js') + '\nreturn window;')({});
const online = new Function('globalThis', read('online-preflight.js') + '\nreturn globalThis;')({});
const coreModule = { exports: {} };
new Function('module', 'exports', 'globalThis', fs.readFileSync(path.join(HERE, 'core.cjs'), 'utf8') + '\nreturn module.exports;')(coreModule, coreModule.exports, {});

export const Core = coreModule.exports;
export const MAPS = dataWindow.PM_MAPS;
export const CATALOG = dataWindow.PM_CATALOG;
export const BASELINE = dataWindow.PM_FOOTPRINT_BASELINE || {};
export const RULES = dataWindow.PM_RULES || '';
export const PREFLIGHT = online.PMOnlinePreflight;

if (!Core || !MAPS || !CATALOG || !PREFLIGHT) {
  throw new Error('PetitMaker engine failed to load its bundled data: ' + JSON.stringify({ core: !!Core, maps: !!MAPS, catalog: !!CATALOG, preflight: !!PREFLIGHT }));
}

export const CAT_NAMES = {
  building: '建筑', facility: '设施', furniture: '家具', decoration: '装饰', outdoor: '户外',
  greenery: '绿植', flora: '花卉', tree: '树木', fixture: '固定物', road: '道路铺装',
  ramp: '坡道', bridge: '桥', utility: '实用', crop: '作物', other: '其他',
};
export const CATS = Object.keys(CAT_NAMES).filter((category) => CATALOG.some((item) => item.cat === category));
export const BY_ID = new Map(CATALOG.map((item) => [item.id, item]));
export const CHUNK_SIZE = 16;
export const CHUNK_LOAD_LIMIT = 10000;
export const MIN_TERRAIN_CHANGE = 8;
export const BEACH_RULE = '沙滩（zone 1，地形图中的逗号 ,）只能放目录里带 ground:...sand 的物件；普通建筑、道路、铺装、树木、花草、家具、装饰等没有 sand 特性的物件都不能建在沙滩上；海/边界（zone 4，图中的 #）上不能放任何物件，也不能改地形。';
export const TERRAIN_GOAL_REQUIRED_NOTE = '必须逐块写 terrain_goals；非留白且有可改草地的块必须写实际改造动作（削平、抬高成台地、挖水池、做坡/台阶等），不能只写“保留山体/原地形”；只有留白块或确实没有可改草地的块才能写「保留原地形（原因：...）」；工具会检查；';
export const BIG_KINDS = ['车站', '到达广场', '商店', '住宅', '花园', '树林', '水景', '农田', '运动场', '观景台', '留白'];

export function cloneBase(base) {
  return JSON.parse(JSON.stringify(base));
}

/** Read a save file into a base shape, or a built-in map by id. */
export function baseFromInput({ basePath, mapId } = {}) {
  if (basePath) {
    const save = JSON.parse(fs.readFileSync(path.resolve(basePath), 'utf8'));
    return { base: Core.baseFromSave(save, MAPS), source: path.resolve(basePath) };
  }
  if (mapId) {
    if (!MAPS[mapId]) throw new Error(`Unknown built-in map "${mapId}". Known maps: ${Object.keys(MAPS).join(', ')}`);
    return { base: Core.baseFromMap(MAPS[mapId]), source: `builtin:${mapId}` };
  }
  throw new Error('Provide basePath (a .json save) or mapId (a built-in map).');
}

export function preflightSave(save) {
  let result;
  try {
    result = PREFLIGHT.preflightSave(save);
  } catch (error) {
    result = { ok: false, valid: false, error: 'preflight-exception', message: String(error?.message || error) };
  }
  result.valid = !!(result && result.ok && result.valid);
  return result;
}

export function buildSaveWithFootprints(base) {
  const landmarks = new Set((base.landmarks || []).map((landmark) => landmark && landmark.id).filter(Boolean));
  landmarks.add('__plaza__');
  const objects = base.objects || [];
  const footprints = Core.recordFootprints(objects, CATALOG, BASELINE, (id) => landmarks.has(id));
  return Core.buildSave(base, base.tokens, [], { footprints });
}

export function saveDataUrlSafe(value) {
  return JSON.parse(JSON.stringify(value));
}
