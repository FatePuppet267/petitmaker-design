/**
 * Render the final area-boundary audit as an exact 2D overview PNG.
 *
 * This is deliberately separate from the real official-site 3D screenshot:
 * the 3D capture proves what the built map looks like, while this image makes
 * the chosen area, outside context and data audit unambiguous. Both are
 * attached to the final review so the user never has to guess whether
 * something outside the selected area was added by the design.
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

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function n(value) { return Math.max(0, Number(value) || 0); }
function pauseSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function readCompletePng(file, minBytes = 500) {
  try {
    const bytes = fs.readFileSync(file);
    const iend = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    return bytes.length >= minBytes && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a
      && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 && bytes.subarray(-8).equals(iend);
  } catch { return false; }
}

function auditSvg({ workBase, area }) {
  const { grid } = buildMapGrid(workBase);
  const w = workBase.width, h = workBase.height;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="1400" height="${Math.round(1400 * h / w)}" role="img" aria-label="最终选区边界审计图" shape-rendering="crispEdges">`);
  parts.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="#f5f0e5"/>`);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ch = grid[y * w + x] || '.';
    parts.push(`<rect x="${x}" y="${y}" width="1.03" height="1.03" fill="${CELL_COLORS[ch] || CELL_COLORS['.']}"/>`);
  }
  // Dim outside the chosen area without hiding the original map context.
  const ax = area.x1, ay = area.y1, aw = area.x2 - area.x1 + 1, ah = area.y2 - area.y1 + 1;
  parts.push(`<path d="M0,0H${w}V${h}H0Z M${ax},${ay}H${ax + aw}V${ay + ah}H${ax}Z" fill="#f7f4ed" fill-rule="evenodd" opacity="0.56"/>`);
  // A white halo plus a high-contrast orange border stays readable over grass,
  // water, roofs and dark terrain alike.
  parts.push(`<rect x="${ax + 0.28}" y="${ay + 0.28}" width="${Math.max(0.1, aw - 0.56)}" height="${Math.max(0.1, ah - 0.56)}" fill="none" stroke="#ffffff" stroke-width="1.1" opacity="0.96"/>`);
  parts.push(`<rect x="${ax + 0.28}" y="${ay + 0.28}" width="${Math.max(0.1, aw - 0.56)}" height="${Math.max(0.1, ah - 0.56)}" fill="none" stroke="#e8590c" stroke-width="0.62"/>`);
  parts.push('</svg>');
  return parts.join('');
}

function auditHtml({ title, audit, svg }) {
  const a = audit || {};
  const clean = a.clean === true;
  const card = (label, value, note = '') => `<div class="card"><div class="k">${esc(label)}</div><div class="v">${esc(value)}</div><div class="n">${esc(note)}</div></div>`;
  return [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>最终选区边界审计</title>',
    '<style>',
    '*{box-sizing:border-box} body{margin:0;padding:22px 28px 24px;background:#f8f5ee;color:#2d2b25;font-family:"Microsoft YaHei","Segoe UI",sans-serif}',
    'h1{font-size:25px;line-height:1.25;margin:0 0 5px} .sub{font-size:13px;line-height:1.55;color:#635a4c;margin:0 0 10px}',
    '.map svg{display:block;width:100%;height:auto;border:1px solid #cbc1aa;border-radius:10px;background:#f5f0e5}',
    '.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:12px}.card{border:1px solid #d9ceb9;border-radius:10px;background:#fffaf1;padding:8px 11px}.k{font-size:12px;color:#6a5c49}.v{font-size:23px;font-weight:750;line-height:1.28}.n{font-size:11px;color:#7a705f;line-height:1.35}',
    '.verdict{margin-top:11px;padding:9px 12px;border-radius:9px;font-size:14px;font-weight:700}.ok{background:#e3f2e8;color:#175c36;border:1px solid #a8d5b7}.bad{background:#fde9e7;color:#9e2b20;border:1px solid #f0b3aa}',
    '.legend{font-size:12px;color:#5d5344;line-height:1.65;margin-top:8px}.tag{display:inline-block;padding:1px 8px;border-radius:10px;background:#ece3d3;margin-right:8px;color:#5a4f3e}.sw{display:inline-block;width:11px;height:11px;border-radius:2px;vertical-align:-1px;margin-right:4px}',
    '</style></head><body>',
    `<h1>最终选区边界审计 · ${esc(title || 'PetitMaker 设计')}</h1>`,
    `<p class="sub">底图与地形来自最终成图数据。选区内为设计结果；选区外变暗部分只是保留的原底图，不是本次新增。范围 ${esc(a.area || '')}，共 ${esc(n(a.areaCells))} 格。</p>`,
    `<div class="map">${svg}</div>`,
    '<div class="cards">',
    card('选区内地形改动', `${n(a.terrainChangedInside)} 格`, '设计在确认范围内改造的地形'),
    card('选区外地形改动', `${n(a.terrainChangedOutside)} 格`, '应为 0；非 0 即越界'),
    card('新增物件', `${n(a.newObjects)} 个`, `footprint 出界 ${n(a.newObjectsFootprintOutside)} 个`),
    card('原物件移动/删除', `${n(a.originalObjectsMovedOrRemoved)} 个`, `原物件 ${n(a.originalObjects)} 个；未知新增 ${n(a.unknownNewObjectIds)} 个`),
    '</div>',
    `<div class="verdict ${clean ? 'ok' : 'bad'}">${clean ? '数据审计通过：选区外没有新增设计改动。' : '数据审计发现越界项：请先修正设计，不要保存当前候选。'}</div>`,
    '<div class="legend"><span class="tag"><span class="sw" style="background:#e8590c"></span>橙色粗框＝用户确认的设计选区</span><span class="tag"><span class="sw" style="background:#c9c5b8"></span>变暗区域＝仅保留的原底图</span>　此图由成图数据精确绘制，是真实 3D 截图的选区边界对照；它不替代官方 3D。</div>',
    '</body></html>',
  ].join('\n');
}

export function renderAreaAuditPreview({ workBase, area, audit, title, pngPath }) {
  if (!workBase || !area) throw new Error('renderAreaAuditPreview requires workBase and the confirmed area.');
  const out = path.resolve(pngPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const svg = auditSvg({ workBase, area });
  const html = auditHtml({ title, audit, svg });
  const htmlPath = out.replace(/\.png$/i, '.html');
  const svgPath = out.replace(/\.png$/i, '.svg');
  fs.writeFileSync(svgPath, svg, 'utf8');
  fs.writeFileSync(htmlPath, html, 'utf8');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-area-audit-profile-'));
  const aspect = workBase.height / workBase.width;
  const estimateHeight = Math.min(2400, Math.max(900, Math.round(1344 * aspect + 290)));
  try {
    const result = spawnSync(findBrowser(), [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--hide-scrollbars',
      `--user-data-dir=${profile}`, `--window-size=1400,${estimateHeight}`,
      `--screenshot=${out}`, '--virtual-time-budget=1500', pathToFileURL(htmlPath).href,
    ], { timeout: 30000, windowsHide: true });
    const deadline = Date.now() + 30000;
    while (!readCompletePng(out) && Date.now() < deadline) pauseSync(120);
    if (!readCompletePng(out)) {
      const cause = result.error ? ` ${result.error.message}` : '';
      throw new Error(`选区边界审计图渲染失败（Edge ${result.status ?? 'null'}）：${String(result.stderr || cause).slice(0, 300)}`);
    }
  } finally {
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { pngPath: out, htmlPath, svgPath };
}
