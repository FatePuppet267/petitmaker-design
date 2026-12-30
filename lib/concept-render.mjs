/**
 * Render a readable theme-zone concept sketch as a PNG (through an isolated
 * headless Edge page). The map base is a plain raster; zones, routes and nodes
 * are overlays so the user can discuss the framework without editing the map.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { findBrowser } from './preview-browser.mjs';
import { buildMapGrid } from './area-selection.mjs';

const CELL_COLORS = {
  '~': '#7cc0dd', ',': '#eed9a0', '.': '#a8d58d', '1': '#96c87f',
  '2': '#80ad6b', '3': '#969a6d', '4': '#ad9f84', '5': '#b9aa8e',
  '6': '#c5b8a0', '7': '#d0c4ae', '8': '#d9cfba', '9': '#e2dac8', '#': '#6e8c7b',
};
const ZONE_COLORS = ['#e4a75c', '#70bba0', '#7aa8df', '#d38db7', '#c5bd60', '#c58a70', '#81b7b3', '#af9bd6'];
const ROUTE_COLORS = { main: '#b6602b', secondary: '#5c7e63', path: '#a17a45', water: '#3d8fbf' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function num(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function colorOr(value, fallback) { return /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? value : fallback; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function pauseSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function readCompletePng(file, minBytes = 500) {
  try {
    const bytes = fs.readFileSync(file);
    const iend = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    return bytes.length >= minBytes && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a
      && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 && bytes.subarray(-8).equals(iend);
  } catch { return false; }
}

function conceptSvg({ base, area, tileSize, concept, tileLayout = null }) {
  const { grid, landmarks } = buildMapGrid(base);
  const w = base.width, h = base.height;
  const pad = Math.max(2, Math.round(Math.max(area.x2 - area.x1 + 1, area.y2 - area.y1 + 1) * 0.035));
  const vx = clamp(area.x1 - pad, 0, w - 1), vy = clamp(area.y1 - pad, 0, h - 1);
  const vx2 = clamp(area.x2 + pad, 0, w - 1), vy2 = clamp(area.y2 + pad, 0, h - 1);
  const vw = vx2 - vx + 1, vh = vy2 - vy + 1;
  const parts = [];
  const labelParts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="1200" height="${Math.round(1200 * vh / vw)}" role="img" aria-label="主题分区概念图" shape-rendering="crispEdges">`);
  parts.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#f5f0e5"/>`);
  for (let y = vy; y <= vy2; y++) for (let x = vx; x <= vx2; x++) {
    const ch = grid[y * w + x] || '.';
    parts.push(`<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${CELL_COLORS[ch] || CELL_COLORS['.']}"/>`);
  }
  for (const lm of landmarks || []) {
    const x = num(lm.x), y = num(lm.y), lw = Math.max(1, num(lm.width, 1)), lh = Math.max(1, num(lm.height, 1));
    if (x + lw < vx || y + lh < vy || x > vx2 || y > vy2) continue;
    parts.push(`<rect x="${x}" y="${y}" width="${lw}" height="${lh}" fill="#655446" opacity="0.82"/>`);
  }
  // Dim everything outside the chosen design area while keeping context visible.
  const ax = area.x1, ay = area.y1, aw = area.x2 - area.x1 + 1, ah = area.y2 - area.y1 + 1;
  parts.push(`<path d="M${vx},${vy}H${vx + vw}V${vy + vh}H${vx}Z M${ax},${ay}H${ax + aw}V${ay + ah}H${ax}Z" fill="#f7f4ed" fill-rule="evenodd" opacity="0.58"/>`);
  // Tile grid is deliberately faint: it is a construction unit, not a theme
  // zone. Prefer the same placement-aware rectangles that plan/tile work will
  // actually use, so the user's concept review matches construction reality.
  const gridSize = Number(tileSize) > 0 ? Number(tileSize) : 32;
  let tileRects = Array.isArray(tileLayout?.rects) ? tileLayout.rects : [];
  if (!tileRects.length) {
    tileRects = [];
    for (let y = ay; y <= area.y2; y += gridSize) for (let x = ax; x <= area.x2; x += gridSize) {
      tileRects.push({ x1: x, y1: y, x2: Math.min(area.x2, x + gridSize - 1), y2: Math.min(area.y2, y + gridSize - 1) });
    }
  }
  for (let i = 0; i < tileRects.length; i++) {
    const tile = tileRects[i];
    const tw = tile.x2 - tile.x1 + 1, th = tile.y2 - tile.y1 + 1;
    parts.push(`<rect x="${tile.x1}" y="${tile.y1}" width="${tw}" height="${th}" fill="none" stroke="#ffffff" stroke-opacity="0.62" stroke-width="0.15" stroke-dasharray="0.55 0.5"/>`);
    parts.push(`<text x="${tile.x1 + 0.45}" y="${tile.y1 + 1.55}" font-size="1.15" fill="#314331" opacity="0.78" font-family="Microsoft YaHei,Segoe UI,sans-serif">T${i + 1}</text>`);
  }
  parts.push(`<rect x="${ax}" y="${ay}" width="${aw}" height="${ah}" fill="none" stroke="#1f4f43" stroke-width="0.42"/>`);
  for (let i = 0; i < (concept.zones || []).length; i++) {
    const z = concept.zones[i];
    const b = z.bounds;
    const color = colorOr(z.color, ZONE_COLORS[i % ZONE_COLORS.length]);
    const zw = b.x2 - b.x1 + 1, zh = b.y2 - b.y1 + 1;
    parts.push(`<rect x="${b.x1}" y="${b.y1}" width="${zw}" height="${zh}" fill="${color}" fill-opacity="0.46" stroke="${color}" stroke-width="0.28"/>`);
    const cx = (b.x1 + b.x2) / 2, cy = (b.y1 + b.y2) / 2;
    const fs = clamp(Math.min(zw, zh) * 0.14, 1.1, 2.6);
    // Zone names are collected and drawn last so route ribbons and node
    // circles enrich the plan without ever painting over its labels.
    labelParts.push(`<text x="${cx}" y="${cy - 0.2}" text-anchor="middle" font-size="${fs.toFixed(2)}" font-weight="700" fill="#1f2c26" stroke="#ffffff" stroke-width="0.23" paint-order="stroke" stroke-linejoin="round" font-family="Microsoft YaHei,Segoe UI,sans-serif">${esc(z.id)} ${esc(z.name)}</text>`);
    labelParts.push(`<text x="${cx}" y="${cy + fs * 0.9}" text-anchor="middle" font-size="${(fs * 0.63).toFixed(2)}" fill="#1f2c26" stroke="#ffffff" stroke-width="0.19" paint-order="stroke" stroke-linejoin="round" font-family="Microsoft YaHei,Segoe UI,sans-serif">约 ${zw}×${zh} 格</text>`);
  }
  for (const route of concept.routes || []) {
    const points = (route.points || []).map((p) => `${num(p.x)},${num(p.y)}`).join(' ');
    if (!points) continue;
    const color = colorOr(route.color, ROUTE_COLORS[route.kind] || ROUTE_COLORS.path);
    parts.push(`<polyline points="${points}" fill="none" stroke="${color}" stroke-width="${clamp(num(route.width, 2) * 0.48, 0.36, 2.2)}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.88"/>`);
  }
  for (const node of concept.nodes || []) {
    const x = num(node.x), y = num(node.y), radius = clamp(num(node.radius, 2.5), 0.8, 12);
    const color = colorOr(node.color, node.kind === 'water' ? '#3d8fbf' : '#c55c4d');
    parts.push(`<circle cx="${x}" cy="${y}" r="${radius}" fill="${color}" fill-opacity="0.76" stroke="#ffffff" stroke-width="0.32"/>`);
  }
  parts.push(...labelParts);
  parts.push('</svg>');
  return { svg: parts.join(''), vw, vh };
}

export function renderConceptPreview({ base, area, tileSize, concept, tileLayout = null, pngPath }) {
  const out = path.resolve(pngPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { svg, vw, vh } = conceptSvg({ base, area, tileSize, concept, tileLayout });
  const zones = concept.zones || [];
  const zoneLegend = zones.map((z, i) => {
    const b = z.bounds;
    const color = colorOr(z.color, ZONE_COLORS[i % ZONE_COLORS.length]);
    return `<div class="zone"><span class="dot" style="background:${color}"></span><b>${esc(z.id)} ${esc(z.name)}</b> · ${b.x2 - b.x1 + 1}×${b.y2 - b.y1 + 1} 格${z.theme ? ` · ${esc(z.theme)}` : ''}</div>`;
  }).join('');
  const routeLegend = (concept.routes || []).map((r) => `<span class="pill">${esc(r.name)}（${r.kind === 'water' ? '水' : r.kind === 'main' ? '主路' : '支路'}，宽${esc(r.width)}格）</span>`).join('');
  const nodeLegend = (concept.nodes || []).map((n) => `${esc(n.name)}（${esc(n.x)},${esc(n.y)}）`).join(' · ');
  const html = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>主题分区概念图</title>',
    '<style>',
    '*{box-sizing:border-box} body{margin:0;padding:22px 28px 26px;background:#f8f5ee;color:#2d2b25;font-family:"Microsoft YaHei","Segoe UI",sans-serif}',
    'h1{font-size:27px;line-height:1.25;margin:0 0 6px} .sub{font-size:14px;line-height:1.55;color:#635a4c;margin:0 0 9px}',
    '.map svg{display:block;width:100%;height:auto;border:1px solid #cbc1aa;border-radius:12px;background:#f5f0e5}',
    '.legend{display:grid;grid-template-columns:1fr 1fr;gap:5px 24px;font-size:14px;line-height:1.45;margin-top:9px}',
    '.zone{white-space:nowrap;overflow:hidden;text-overflow:ellipsis} .dot{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:6px;vertical-align:-1px}',
    '.route{font-size:13px;line-height:1.6;color:#5d5344;margin-top:5px}.pill{display:inline-block;border:1px solid #cfc5b0;border-radius:12px;padding:1px 8px;margin-right:6px;white-space:nowrap}',
    '.foot{font-size:12px;color:#766c5a;margin-top:7px;line-height:1.5}.tag{display:inline-block;padding:2px 8px;border-radius:10px;background:#e9e1d2;margin-right:7px;color:#5a4f3e}',
    '</style></head><body>',
    `<h1>${esc(concept.title || '主题分区概念图')}</h1>`,
    `<p class="sub">${esc(concept.theme || '')}${concept.style ? ' · ' + esc(concept.style) : ''} · 讨论用概念草图，不是最终渲染或官方存档</p>`,
    `<div class="map">${svg}</div>`,
    `<div class="legend">${zoneLegend || '<span>（尚无主题分区）</span>'}</div>`,
    routeLegend ? `<div class="route">${routeLegend}</div>` : '',
    nodeLegend ? `<div class="route">节点：${nodeLegend}</div>` : '',
    `<div class="foot"><span class="tag">深绿实线</span>选中的设计范围　<span class="tag">白色虚线</span>施工分块网格（${tileLayout?.rects?.length ? `按可布置区域自适应，单块宽高均≤${Number(tileSize) || 32}格` : `${Number(tileSize) || 32} 格/块`}；仅作工程量参考，不是主题分区）　<span class="tag">彩色半透明块</span>主题分区　<span class="tag">棕/蓝线</span>路径与水系骨架</div>`,
    concept.notes ? `<p class="foot"><b>备注：</b>${esc(concept.notes)}</p>` : '',
    '</body></html>',
  ].join('\n');
  const htmlPath = out.replace(/\.png$/i, '.html');
  const svgPath = out.replace(/\.png$/i, '.svg');
  fs.writeFileSync(svgPath, svg, 'utf8');
  fs.writeFileSync(htmlPath, html, 'utf8');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-concept-profile-'));
  // Reserve room for labels/legend and the model-authored notes so the
  // screenshot never cuts off the explanatory text at the bottom.
  const mapHeight = Math.round(1344 * vh / vw);
  const notesLines = Math.ceil(String(concept.notes || '').length / 100);
  const estimateHeight = Math.min(2800, Math.max(1040, mapHeight + 220 + Math.ceil(Math.max(1, zones.length) / 2) * 24 + ((concept.routes || []).length ? 24 : 0) + ((concept.nodes || []).length ? 24 : 0) + notesLines * 18));
  try {
    const result = spawnSync(findBrowser(), [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--hide-scrollbars',
      `--user-data-dir=${profile}`, `--window-size=1400,${estimateHeight}`,
      `--screenshot=${out}`, '--virtual-time-budget=1500', pathToFileURL(htmlPath).href,
    ], { timeout: 30000, windowsHide: true });
    // Edge is a GUI-subsystem executable on Windows: its launcher can return
    // before the browser child finishes writing the screenshot. Wait for a
    // complete PNG (signature + dimensions + IEND) instead of racing the write.
    const deadline = Date.now() + 30000;
    while (!readCompletePng(out) && Date.now() < deadline) pauseSync(120);
    if (!readCompletePng(out)) {
      const detail = result.error ? result.error.message : String(result.stderr || '').slice(0, 300);
      throw new Error(`概念图渲染失败（Edge ${result.status ?? 'null'}：${detail}）`);
    }
  } finally {
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { pngPath: out, htmlPath, svgPath };
}
