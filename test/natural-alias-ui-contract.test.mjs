import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.resolve(here, '..', 'client.js');
const clientText = fs.readFileSync(clientPath, 'utf8');

test('client bundle parses after the natural-alias UI change', () => {
  const result = spawnSync(process.execPath, ['--check', clientPath], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout || 'node --check client.js failed');
});

test('natural-alias list keeps accessible list semantics, per-alias descriptive remove names, source labels and test hooks (A3 retained)', () => {
  for (const marker of [
    "role: 'list'",
    "'aria-label': `用户确认过的自然叫法：${d.label || d.id}`",
    "role: 'listitem'",
    "'data-natural-alias': alias",
    "'data-alias-source': (c && c.source) || 'unknown'",
    "h('span', { style: { opacity: .72, fontSize: 11.5 } }, `（${alternateSourceLabel(c && c.source)} · ${when}）`)",
    "'aria-label': `移除自然叫法「${alias}」`",
    "manageAspect(d.id, 'removeAlternate', { alias })",
    "if (source === 'conversation') return '对话中由你确认';",
    "if (source === 'settings') return '在设置页确认';",
    "return '来源未记录（旧数据）';",
  ]) assert.ok(clientText.includes(marker), `client.js missing UI contract marker: ${marker}`);
  // The accessible name must contain the visible button text (WCAG label in name)
  // and identify which alias this repeated control removes.
  assert.match(clientText, /'aria-label': `移除自然叫法「\$\{alias\}」`[\s\S]{0,900}'移除'\)\);/);
  for (const withdrawn of ['aspectFocusRef', 'pm-aspect-status', 'data-plugin-live-region', 'data-remove-natural-alias', 'data-rename-aspect', 'data-add-internal-alias', 'data-remove-internal-alias']) assert.equal(clientText.includes(withdrawn), false, `withdrawn accessibility-only marker must be absent: ${withdrawn}`);
});

test('narrow-viewport memory selects are constrained with maxWidth and border-box so 320px reflow cannot spill (A4 retained)', () => {
  const markers = [
    "id: 'pm-memory-level'",
    "id: 'pm-cross-session-level'",
  ];
  for (const idMarker of markers) {
    const start = clientText.indexOf(idMarker);
    assert.ok(start >= 0, `client.js missing ${idMarker}`);
    const lineEnd = clientText.indexOf('\n', start);
    const line = clientText.slice(start, lineEnd);
    assert.ok(line.includes("maxWidth: '100%'"), `${idMarker} must set maxWidth 100%`);
    assert.ok(line.includes("boxSizing: 'border-box'"), `${idMarker} must set border-box sizing`);
  }
});
