import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOG } from '../engine/kit.mjs';
import { CatalogUpdateService, buildWikiEnrichment, parseWikiFurnitureHtml, CatalogUpdateError, OFFICIAL_ADAPTER_NOT_ENABLED } from '../lib/catalog-update.mjs';

function row({ name, category = '起居', sub = '座椅', rarity = '4', colors = '', materials = '木制', size = '1×1', series = '', permanent = '常驻' }) {
  return `<tr data-param1="${category}" data-param2="${sub}" data-param3="${rarity}" data-param4="${colors}" data-param5="${materials}" data-param6="${size}" data-param7="${series}" data-param12="${permanent}" data-param13="已收录" data-name="${name}"><td>ignored display cell</td></tr>`;
}
const FIXTURE_ROWS = [
  row({ name: '画室布椅', colors: '', materials: '布艺,木制', series: '画室' }),
  row({ name: '午后花园餐桌', category: '起居', sub: '桌子', rarity: '3', colors: '白色,黄色,蓝色', materials: '金属', series: '' }),
  row({ name: '未来插件里还没有的家具', category: '装饰物', sub: '摆件', colors: '金色,红色', materials: '玻璃,金属', series: '未来系列' }),
];
const FIXTURE_HTML = `<div>${FIXTURE_ROWS.join('')}${' '.repeat(1200)}</div>`;

test('Wiki parser normalizes the licensed classification vocabulary and rejects unknown labels', () => {
  const rows = parseWikiFurnitureHtml(FIXTURE_HTML);
  assert.equal(rows.length, 3);
  const chair = rows.find((r) => r.name === '画室布椅');
  assert.deepEqual(chair.materials, ['fabric', 'wood']);
  assert.deepEqual(chair.colors, []);
  assert.equal(chair.wikiSeriesName, '画室');
  assert.equal(chair.wikiCategory, '起居');
  assert.equal(chair.permanent, true);
  const future = rows.find((r) => r.name.startsWith('未来'));
  assert.deepEqual(future.materials, ['glass', 'metal']);
  assert.deepEqual(future.colors, ['gold', 'red']);
  assert.throws(() => parseWikiFurnitureHtml(`<div>${row({ name: 'x', materials: '未知材料' })}${' '.repeat(1200)}</div>`), (e) => e instanceof CatalogUpdateError && e.code === 'E_WIKI_VOCABULARY');
  assert.throws(() => parseWikiFurnitureHtml('<div>too short</div>'), (e) => e.code === 'E_WIKI_HTML');
});

test('enrichment is addressed only by existing official ids; a Wiki-only row stays a pending name with no invented id', () => {
  const rows = parseWikiFurnitureHtml(FIXTURE_HTML);
  const enrichment = buildWikiEnrichment({ catalog: CATALOG, rows, catalogVersion: 'test-official', fetchedAt: '2026-12-19T00:00:00.000Z' });
  assert.deepEqual(Object.keys(enrichment.byId).sort(), ['furniture-afternoon-garden-table', 'furniture-art-studio-fabric-chair']);
  const chair = enrichment.byId['furniture-art-studio-fabric-chair'];
  assert.equal(chair.officialId, 'furniture-art-studio-fabric-chair');
  assert.deepEqual(chair.materials, ['fabric', 'wood']);
  assert.equal(chair.wikiSeriesName, '画室');
  assert.equal('id' in chair, false);
  assert.equal('zh' in chair, false);
  assert.equal('cat' in chair, false);
  assert.equal(enrichment.officialIdPolicy, 'ids-and-identity-from-official-only');
  assert.deepEqual(enrichment.pendingWikiNames, ['未来插件里还没有的家具']);
  assert.equal(enrichment.stats.officialItems, 870);
  assert.equal(enrichment.stats.matchedRows, 2);
  assert.equal(enrichment.stats.wikiRowsWithoutUniqueOfficialMatch, 1);
  assert.equal(JSON.stringify(enrichment).includes('"id":"未来'), false);
  assert.equal(enrichment.stats.materials.wood, 1);
  assert.equal(enrichment.stats.materials.metal, 1);
});

test('background refresh caches a Wiki snapshot and enrichment atomically, respects TTL, and keeps prior success after network failure', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-catalog-update-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let nowMs = Date.parse('2026-12-19T00:00:00.000Z');
  let calls = []; let mode = 'ok';
  const fakeFetch = async (url, options) => {
    calls.push({ url: String(url), hasAbort: !!options?.signal, ua: options?.headers?.['user-agent'] });
    if (mode === 'http503') return { ok: false, status: 503, async text() { return 'unavailable'; } };
    if (mode === 'badjson') return { ok: true, status: 200, async text() { return 'not json'; } };
    return { ok: true, status: 200, async text() { return JSON.stringify({ parse: { title: '家具筛选', revid: 98765, text: FIXTURE_HTML } }); } };
  };
  const service = new CatalogUpdateService({ dataDir: path.join(root, 'data'), catalog: CATALOG, catalogVersion: 'test-official', fetchImpl: fakeFetch, now: () => new Date(nowMs), refreshIntervalMs: 86400000 });
  assert.equal(service.status().sources.wiki.state, 'not_updated_yet');
  assert.equal(service.status().sources.official.state, 'disabled');
  assert.deepEqual(service.status().sources.official, { ...OFFICIAL_ADAPTER_NOT_ENABLED, idAuthority: 'ids-new-and-changed-only-from-official', bundledCatalogVersion: 'test-official', bundledItems: 870 });
  const first = await service.refresh();
  assert.equal(first.ok, true);
  assert.equal(first.state, 'ready');
  assert.equal(first.stats.matchedRows, 2);
  assert.equal(first.source.rawHtmlSha256.length, 64);
  assert.equal(first.source.pageRevid, 98765);
  assert.equal(first.source.license, 'CC-BY-SA-4.0-or-compatible');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /wiki\.biligame\.com/);
  assert.equal(calls[0].hasAbort, true);
  for (const file of ['wiki-refresh-state.json', 'wiki-furniture-snapshot.json', 'catalog-enrichment-by-official-id.json']) assert.equal(fs.existsSync(path.join(service.cacheDir, file)), true);
  assert.equal(fs.readdirSync(service.cacheDir).some((name) => name.endsWith('.tmp')), false);
  assert.equal(service.status().enrichmentAvailable, true);
  service.kick();
  assert.equal(calls.length, 1, 'inside the 24h TTL the background kick does not hit the network again');
  nowMs += 86400001;
  service.kick();
  assert.ok(service.inFlight, 'stale cache starts a background refresh');
  await service.inFlight;
  assert.equal(calls.length, 2);
  assert.equal(service.status().sources.wiki.state, 'ready');
  const cachedBefore = fs.readFileSync(service.enrichmentFile, 'utf8');

  mode = 'http503';
  const failed = await service.refresh();
  assert.equal(failed.ok, false);
  assert.equal(failed.state, 'error');
  assert.match(failed.lastError.message, /HTTP 503/);
  assert.equal(service.status().sources.wiki.state, 'error');
  assert.equal(service.status().enrichmentAvailable, true, 'previous successful enrichment stays available');
  assert.equal(fs.readFileSync(service.enrichmentFile, 'utf8'), cachedBefore, 'failed refresh leaves prior cache bytes untouched');
  mode = 'badjson';
  const bad = await service.refresh();
  assert.equal(bad.ok, false);
  assert.match(bad.lastError.message, /did not return JSON/);
  assert.equal(calls.every((c) => c.url.includes('wiki.biligame.com')), true, 'official network adapter remains disabled and is never called');
  assert.equal(calls.length, 4, 'forced calls are not duplicated by kick');
});
