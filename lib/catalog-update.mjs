/**
 * Furniture metadata refresh foundation (v0.5, Wiki source only).
 *
 * Authority boundary:
 *  - The bundled official catalog (or a future explicitly enabled official
 *    adapter) is the ONLY source of furniture ids and identity fields.
 *  - The Wiki supplies enrichment for an id only when its Chinese item name
 *    uniquely matches an existing official item. Wiki-only rows are counted
 *    as pending names and never become ids or entries in the active catalog.
 *
 * This module writes a private sidecar cache. It does not mutate the shipped
 * catalog or the official preflight snapshot. The official network adapter is
 * intentionally disabled until its separate permission is recorded.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CATALOG_UPDATE_SCHEMA_VERSION = 1;
export const WIKI_FURNISHINGS_URL = 'https://wiki.biligame.com/xbgd/api.php?action=parse&page=%E5%AE%B6%E5%85%B7%E7%AD%9B%E9%80%89&prop=text%7Crevid&format=json&formatversion=2&origin=*';
export const WIKI_FURNISHINGS_PAGE = 'https://wiki.biligame.com/xbgd/%E5%AE%B6%E5%85%B7%E7%AD%9B%E9%80%89';
export const DEFAULT_WIKI_REFRESH_MS = 24 * 60 * 60 * 1000;
export const OFFICIAL_ADAPTER_NOT_ENABLED = Object.freeze({ state: 'disabled', reason: 'awaiting-explicit-official-permission-record' });

const COLOR = Object.freeze({
  '棕色': 'brown', '白色': 'white', '绿色': 'green', '黄色': 'yellow', '蓝色': 'blue', '橙色': 'orange',
  '黑色': 'black', '灰色': 'grey', '红色': 'red', '粉色': 'pink', '青色': 'cyan', '紫色': 'purple',
  '金色': 'gold', '银色': 'silver', '彩色': 'colorful',
});
const MATERIAL = Object.freeze({
  '木制': 'wood', '金属': 'metal', '布艺': 'fabric', '石制': 'stone', '藤草': 'rattan-and-straw',
  '陶瓷': 'ceramic', '纸制': 'paper', '玻璃': 'glass', '塑料': 'plastic', '毛绒': 'plush',
  '冰雪': 'ice-and-snow', '竹制': 'bamboo', '皮革': 'leather', '橡胶': 'rubber', '毛线': 'yarn',
});
const RARITY = Object.freeze({ '1': 'white', '3': 'blue', '4': 'purple', '5': 'gold', '6': 'miracle' });

export class CatalogUpdateError extends Error {
  constructor(code, message) { super(message); this.name = 'CatalogUpdateError'; this.code = code; }
}

function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
function splitTags(value) {
  return String(value || '').split(/[,，、]/).map((part) => part.trim()).filter(Boolean);
}
function canonicalTags(values, dictionary, axis) {
  return values.map((value) => {
    if (dictionary[value]) return dictionary[value];
    throw new CatalogUpdateError('E_WIKI_VOCABULARY', `unknown Wiki ${axis} label: ${value}`);
  });
}
function normalizeName(value) {
  return String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ');
}
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function writeJsonAtomic(target, value) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, target);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* consumed or not created */ }
    throw error;
  }
}

/** Parse data-param rows from the current rendered Wiki HTML. */
export function parseWikiFurnitureHtml(html) {
  if (typeof html !== 'string' || html.length < 1000) throw new CatalogUpdateError('E_WIKI_HTML', 'Wiki page HTML is missing or unexpectedly short');
  const rows = [];
  for (const match of html.matchAll(/<tr\s+([^>]*data-param\d[^>]*)>/g)) {
    const attrs = Object.fromEntries([...match[1].matchAll(/(data-[\w-]+)="([^"]*)"/g)].map((m) => [m[1], decodeEntities(m[2])]));
    if (!attrs['data-name']) continue;
    const category = attrs['data-param1'] || '';
    const subCategory = attrs['data-param2'] || '';
    const colors = canonicalTags(splitTags(attrs['data-param4']), COLOR, 'color');
    const materials = canonicalTags(splitTags(attrs['data-param5']), MATERIAL, 'material');
    const rarityRaw = attrs['data-param3'] || '';
    if (rarityRaw && !RARITY[rarityRaw]) throw new CatalogUpdateError('E_WIKI_VOCABULARY', `unknown Wiki rarity label: ${rarityRaw}`);
    rows.push({
      name: normalizeName(attrs['data-name']), wikiCategory: category, wikiSubCategory: subCategory || null,
      wikiSeriesName: attrs['data-param7'] || null, rarity: RARITY[rarityRaw] || null,
      colors, materials, wikiSize: attrs['data-param6'] || null,
      permanent: attrs['data-param12'] === '常驻' ? true : attrs['data-param12'] === '限时' ? false : null,
    });
  }
  if (!rows.length) throw new CatalogUpdateError('E_WIKI_PARSE', 'no furniture rows were found in the Wiki page; page layout may have changed');
  const names = new Set();
  for (const row of rows) { if (!row.name || names.has(row.name)) throw new CatalogUpdateError('E_WIKI_PARSE', 'Wiki rows contain an empty or duplicate name'); names.add(row.name); }
  return rows;
}

/**
 * Take only enrichment fields for unique name matches to existing official
 * items. Never emits id/name/category replacements and never invents an id.
 */
export function buildWikiEnrichment({ catalog, rows, catalogVersion, fetchedAt }) {
  if (!Array.isArray(catalog) || !catalog.length) throw new CatalogUpdateError('E_CATALOG_INPUT', 'official catalog input is missing');
  const officialByName = new Map();
  for (const item of catalog) {
    const name = normalizeName(item.zh);
    if (!officialByName.has(name)) officialByName.set(name, []);
    officialByName.get(name).push(item);
  }
  const byId = {};
  const ambiguousOfficialNames = [];
  const unmatchedWikiNames = [];
  let matchedRows = 0;
  for (const row of rows) {
    const matches = officialByName.get(row.name) || [];
    if (matches.length !== 1) {
      if (matches.length > 1) ambiguousOfficialNames.push({ name: row.name, officialIds: matches.map((x) => x.id) });
      else unmatchedWikiNames.push(row.name);
      continue;
    }
    const official = matches[0];
    matchedRows++;
    byId[official.id] = {
      officialId: official.id,
      materials: row.materials,
      wikiColorTags: row.colors,
      wikiCategory: row.wikiCategory,
      wikiSubCategory: row.wikiSubCategory,
      wikiSeriesName: row.wikiSeriesName,
      rarity: row.rarity,
      wikiSize: row.wikiSize,
      permanent: row.permanent,
    };
  }
  if (!matchedRows) throw new CatalogUpdateError('E_WIKI_MATCH', 'no Wiki rows matched unique official items; refusing to replace the previous enrichment');
  const materials = {}; const colors = {};
  for (const item of Object.values(byId)) {
    for (const m of item.materials) materials[m] = (materials[m] || 0) + 1;
    for (const c of item.wikiColorTags) colors[c] = (colors[c] || 0) + 1;
  }
  return {
    schemaVersion: CATALOG_UPDATE_SCHEMA_VERSION,
    generatedAt: fetchedAt,
    catalogVersion,
    officialIdPolicy: 'ids-and-identity-from-official-only',
    source: {
      page: WIKI_FURNISHINGS_PAGE, license: 'CC-BY-SA-4.0-or-compatible', attribution: '星布谷地WIKI（BWIKI）家具筛选贡献者',
      modified: 'Normalized multi-label metadata only; no furniture ids created from Wiki.',
    },
    stats: {
      officialItems: catalog.length, wikiRows: rows.length, matchedRows, enrichedOfficialItems: Object.keys(byId).length,
      wikiRowsWithoutUniqueOfficialMatch: unmatchedWikiNames.length + ambiguousOfficialNames.reduce((n, a) => n + 1, 0),
      materials: Object.fromEntries(Object.entries(materials).sort((a, b) => b[1] - a[1])),
      colors: Object.fromEntries(Object.entries(colors).sort((a, b) => b[1] - a[1])),
    },
    byId,
    // Names only. Deliberately no fake/placeholder ids for pending rows.
    pendingWikiNames: unmatchedWikiNames,
    ambiguousOfficialNames,
  };
}

export class CatalogUpdateService {
  constructor({ dataDir, catalog, catalogVersion, fetchImpl = fetch, now = () => new Date(), refreshIntervalMs = DEFAULT_WIKI_REFRESH_MS, wikiUrl = WIKI_FURNISHINGS_URL, requestTimeoutMs = 30000 }) {
    if (!dataDir) throw new Error('CatalogUpdateService needs dataDir');
    if (!Array.isArray(catalog) || !catalog.length) throw new Error('CatalogUpdateService needs the official catalog');
    this.dataDir = path.resolve(dataDir);
    this.cacheDir = path.join(this.dataDir, 'updates', 'catalog');
    this.stateFile = path.join(this.cacheDir, 'wiki-refresh-state.json');
    this.snapshotFile = path.join(this.cacheDir, 'wiki-furniture-snapshot.json');
    this.enrichmentFile = path.join(this.cacheDir, 'catalog-enrichment-by-official-id.json');
    this.catalog = catalog;
    this.catalogVersion = catalogVersion;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.refreshIntervalMs = refreshIntervalMs;
    this.wikiUrl = wikiUrl;
    this.requestTimeoutMs = requestTimeoutMs;
    this.inFlight = null;
    this.lastAutoKickAt = 0;
  }

  readState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      return { ok: false, state: 'invalid_state_file', error: String(error?.message || error) };
    }
  }
  readEnrichment() {
    try { return JSON.parse(fs.readFileSync(this.enrichmentFile, 'utf8')); } catch { return null; }
  }

  status() {
    const state = this.readState();
    // A failed latest attempt must not hide a previously successful on-disk
    // enrichment. The error state itself still reports the failure separately.
    const enrichment = this.readEnrichment();
    return {
      ok: !(state && state.ok === false),
      sources: {
        wiki: { state: state?.state || 'not_updated_yet', ...(state || {}) },
        official: { ...OFFICIAL_ADAPTER_NOT_ENABLED, idAuthority: 'ids-new-and-changed-only-from-official', bundledCatalogVersion: this.catalogVersion, bundledItems: this.catalog.length },
      },
      cacheDir: this.cacheDir,
      enrichmentAvailable: !!enrichment,
      cachedStats: enrichment?.stats || null,
      refreshIntervalMs: this.refreshIntervalMs,
    };
  }

  /** Low-level TTL helper retained for the service contract/tests. P0 audit removed every product auto-kick: tools now refresh only through explicit pm_catalog_update({refresh:true}). */
  kick() {
    if (this.inFlight) return;
    const state = this.readState();
    const nowMs = this.now().getTime();
    if (state && state.state === 'ready' && state.nextCheckAfter && Date.parse(state.nextCheckAfter) > nowMs) return;
    if (this.lastAutoKickAt && nowMs - this.lastAutoKickAt < 60000) return;
    this.lastAutoKickAt = nowMs;
    // All errors are recorded by refresh(); the extra catch guarantees a
    // background refresh can never become an unhandled rejection or block tools.
    void this.refresh().catch(() => {});
  }

  refresh() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.#refresh().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  async #refresh() {
    const startedAt = this.now().toISOString();
    try {
      const response = await this.fetchImpl(this.wikiUrl, {
        headers: { 'user-agent': 'PetitMakerDesignPlugin/0.5 catalog-metadata-refresh', 'accept-language': 'zh-CN' },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if (!response.ok) throw new CatalogUpdateError('E_WIKI_HTTP', `Wiki API returned HTTP ${response.status}`);
      const payloadText = await response.text();
      if (Buffer.byteLength(payloadText, 'utf8') > 20 * 1024 * 1024) throw new CatalogUpdateError('E_WIKI_SIZE', 'Wiki response exceeds 20 MB safety cap');
      let payload;
      try { payload = JSON.parse(payloadText); } catch { throw new CatalogUpdateError('E_WIKI_JSON', 'Wiki API did not return JSON'); }
      if (payload.error || !payload.parse || typeof payload.parse.text !== 'string') throw new CatalogUpdateError('E_WIKI_API', 'Wiki API response has no parse.text');
      const htmlBytes = Buffer.byteLength(payload.parse.text, 'utf8');
      if (htmlBytes > 15 * 1024 * 1024) throw new CatalogUpdateError('E_WIKI_SIZE', 'Wiki page HTML exceeds 15 MB safety cap');
      const rows = parseWikiFurnitureHtml(payload.parse.text);
      const now = this.now();
      const fetchedAt = now.toISOString();
      const enrichment = buildWikiEnrichment({ catalog: this.catalog, rows, catalogVersion: this.catalogVersion, fetchedAt });
      const rawHash = sha256(payload.parse.text);
      // Write derived files first, then the state pointer last. A killed refresh
      // can leave an orphan cache file but cannot advertise a partial success.
      writeJsonAtomic(this.snapshotFile, {
        schemaVersion: CATALOG_UPDATE_SCHEMA_VERSION, fetchedAt, source: enrichment.source,
        pageRevid: payload.parse.revid ?? null, rawHtmlSha256: rawHash, rows,
      });
      writeJsonAtomic(this.enrichmentFile, enrichment);
      const state = {
        state: 'ready', lastCheckedAt: fetchedAt, lastSuccessAt: fetchedAt,
        nextCheckAfter: new Date(now.getTime() + this.refreshIntervalMs).toISOString(),
        lastError: null, source: { ...enrichment.source, url: WIKI_FURNISHINGS_URL, pageRevid: payload.parse.revid ?? null, rawHtmlSha256: rawHash },
        officialAdapter: { ...OFFICIAL_ADAPTER_NOT_ENABLED, idAuthority: 'ids-new-and-changed-only-from-official' }, stats: enrichment.stats,
      };
      writeJsonAtomic(this.stateFile, state);
      return { ok: true, ...state };
    } catch (error) {
      // Preserve a previously successful enrichment pointer; only record the
      // failed attempt. No network error can delete or corrupt prior data.
      const message = String(error?.message || error);
      const state = { state: 'error', lastCheckedAt: startedAt, lastAttemptAt: this.now().toISOString(), lastError: { code: error?.code || 'E_CATALOG_UPDATE', message }, nextCheckAfter: new Date(this.now().getTime() + this.refreshIntervalMs).toISOString(), officialAdapter: { ...OFFICIAL_ADAPTER_NOT_ENABLED, idAuthority: 'ids-new-and-changed-only-from-official' } };
      try { writeJsonAtomic(this.stateFile, state); } catch { /* status read also reports an unreadable cache if disk is unavailable */ }
      return { ok: false, ...state };
    }
  }
}
