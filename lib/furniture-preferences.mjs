/**
 * Project-local furniture preferences. The official catalog remains authority
 * for ids; Wiki enrichment is optional private metadata. Hard exclusions fail
 * closed when a relevant in-scope attribute is unknown. No UI checklists, no
 * catalog writes. A small, explicit name rule fills only unmistakable materials
 * (wood/iron/stone/rattan) in bridge/ramp/furniture and is labelled inferred.
 */
export const FURNITURE_MATERIALS = Object.freeze(['wood','metal','fabric','stone','rattan-and-straw','ceramic','paper','glass','plastic','plush','ice-and-snow','bamboo','leather','rubber','yarn']);
export const FURNITURE_COLORS = Object.freeze(['brown','white','green','yellow','blue','orange','black','grey','red','pink','cyan','purple','gold','silver','colorful']);
export const FURNITURE_CATEGORIES = Object.freeze(['furniture','decoration','utility','outdoor','greenery','flora','tree','crop','fixture','building','bridge','facility','other','ramp','road']);
export const MATERIAL_SCOPE = Object.freeze(['furniture','decoration','utility','outdoor','greenery','fixture','bridge','facility','other','ramp']);
/** Labels for the 9 official series without a verified Wiki Chinese name. They are explicitly provisional, never used as ids. */
export const SERIES_PROVISIONAL_ZH = Object.freeze({ 'fresh-start': '新生活', 'music-tiles': '音乐地砖', 'seaside-serenade': '潮间曲', 'emerald-garden': '绿野', 'glowspire': '映央', 'food-fair': '美食展', 'harvest': '收获', 'rattan': '藤编', 'snowmelt': '暖雪' });
const AXES = ['materials','colors','series','categories'];
const AXIS_MAP = { materials: 'excludeMaterials', colors: 'excludeColors', series: 'excludeSeries', categories: 'excludeCategories' };
function fail(message) { throw Object.assign(new Error(message), { code: 'E_FURNITURE_PREFERENCE' }); }
function stringList(value, name, allowed = null) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 30) fail(name + ' must be an array of at most 30 strings');
  const out = [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
  if (allowed && out.some((v) => !allowed.includes(v))) fail(name + ' contains an unknown tag');
  if (out.some((v) => v.length > 64)) fail(name + ' tag too long');
  return out;
}
/** Validate/normalize model-supplied structured preference groups. */
export function validateFurniturePreferences(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('preferences must be an object');
  const unknown = Object.keys(input).filter((k) => !['soft', 'hard'].includes(k));
  if (unknown.length) fail('unknown preferences field: ' + unknown.join(','));
  const soft = input.soft || {}, hard = input.hard || {};
  if (typeof soft !== 'object' || Array.isArray(soft) || typeof hard !== 'object' || Array.isArray(hard)) fail('soft/hard must be objects');
  if (Object.keys(soft).some((k) => !AXES.includes(k))) fail('unknown soft furniture preference axis');
  if (Object.keys(hard).some((k) => !Object.values(AXIS_MAP).includes(k))) fail('unknown hard furniture preference axis');
  const allowed = (axis) => axis === 'materials' ? FURNITURE_MATERIALS : axis === 'colors' ? FURNITURE_COLORS : axis === 'categories' ? FURNITURE_CATEGORIES : null;
  return {
    soft: Object.fromEntries(AXES.map((a) => [a, stringList(soft[a], 'soft.' + a, allowed(a))])),
    hard: Object.fromEntries(AXES.map((a) => [AXIS_MAP[a], stringList(hard[AXIS_MAP[a]], 'hard.' + AXIS_MAP[a], allowed(a))])),
  };
}
export function isFurniturePreferenceEmpty(p = {}) { return AXES.every((a) => !(p.soft?.[a]?.length) && !(p.hard?.[AXIS_MAP[a]]?.length)); }
/** Only explicit material words in these categories; never apply generic word guesses to figures/buildings. */
export function inferExplicitMaterials(item) {
  if (!['bridge', 'ramp', 'furniture'].includes(item.cat)) return null;
  const name = String(item.zh || '') + ' ' + String(item.en || '');
  if (/铁/.test(name) || /\biron\b/i.test(name)) return ['metal'];
  if (/藤编/.test(name) || /\brattan\b/i.test(name)) return ['rattan-and-straw'];
  if (/木/.test(name) || /teak|wood(?:en)?\b/i.test(name)) return ['wood'];
  if (/石/.test(name) || /\bstone\b/i.test(name)) return ['stone'];
  return null;
}
/** Build read-only lookup from official catalog + optional Wiki enrichment; no files are written. */
export function buildFurnitureTaxonomy(catalog, enrichment = null) {
  if (!Array.isArray(catalog)) throw new Error('catalog array required');
  const byId = new Map();
  for (const item of catalog) {
    const e = enrichment?.byId?.[item.id] || null;
    const scope = MATERIAL_SCOPE.includes(item.cat);
    let materials = Array.isArray(e?.materials) && e.materials.length ? e.materials : null;
    let materialSource = materials ? 'wiki-enrichment-cache' : 'unknown';
    if (!materials && scope) { const inferred = inferExplicitMaterials(item); if (inferred) { materials = inferred; materialSource = 'name-inferred-explicit'; } }
    byId.set(item.id, {
      id: item.id, zh: item.zh || item.en || '', en: item.en || '', category: item.cat || null,
      series: item.series || null, officialColors: Array.isArray(item.colors) ? item.colors : [],
      materials, materialSource, materialApplicability: !scope ? 'not-applicable' : materials ? 'known' : 'unknown',
      wikiColors: Array.isArray(e?.wikiColorTags) ? e.wikiColorTags : null,
      wikiSeriesName: e?.wikiSeriesName || null, seriesDisplayName: e?.wikiSeriesName || SERIES_PROVISIONAL_ZH[item.series] || null,
      seriesNameStatus: e?.wikiSeriesName ? 'wiki-verified-cache' : SERIES_PROVISIONAL_ZH[item.series] ? 'provisional-label' : 'unlabelled',
    });
  }
  return { byId, stats: {
    officialItems: byId.size, materialScoped: [...byId.values()].filter((x) => x.materialApplicability !== 'not-applicable').length,
    materialKnown: [...byId.values()].filter((x) => x.materials !== null).length,
    materialUnknownInScope: [...byId.values()].filter((x) => x.materialApplicability === 'unknown').length,
    materialUnknownOutsideScope: [...byId.values()].filter((x) => x.materialApplicability === 'not-applicable').length,
    nameInferred: [...byId.values()].filter((x) => x.materialSource === 'name-inferred-explicit').length,
  } };
}
function axisValues(tax, axis) {
  if (!tax) return [];
  if (axis === 'materials') return Array.isArray(tax.materials) ? tax.materials : [];
  if (axis === 'series') return tax.series ? [tax.series] : [];
  if (axis === 'categories') return tax.category ? [tax.category] : [];
  return [...new Set([...(tax.officialColors || []), ...(tax.wikiColors || [])])];
}
function exclusionReasons(tax, prefs) {
  const reasons = [];
  for (const axis of AXES) {
    const ex = prefs.hard[AXIS_MAP[axis]] || [];
    if (!ex.length) continue;
    const vals = axisValues(tax, axis);
    if (!vals.length) {
      // A hard material rule applies only to furnishing-side items. Flowers,
      // trees, crops, buildings and roads have no meaningful material tag and
      // must not disappear merely because they are not in the Wiki material set.
      if (axis !== 'materials' || tax.materialApplicability !== 'not-applicable') reasons.push('unknown_' + axis);
      continue;
    }
    const hit = ex.find((v) => vals.includes(v));
    if (hit) reasons.push(axis + ':' + hit);
  }
  return reasons;
}
/** Apply hard exclusions then stable soft ordering to compact catalog rows. */
export function applyFurniturePreferences(result, prefs, taxonomy) {
  if (!result || !Array.isArray(result.items)) return { ...result, ...(prefs && !isFurniturePreferenceEmpty(prefs) ? { preferences: { applied: true, affectsCountsOnlyAfterListing: true } } : {}) };
  if (!prefs || isFurniturePreferenceEmpty(prefs)) return { ...result, preferences: { applied: false } };
  let excludedCount = 0; const ranked = []; const excludedReasons = {};
  for (let index = 0; index < result.items.length; index++) {
    const row = result.items[index], tax = taxonomy.byId.get(row.id);
    if (!tax) { excludedCount++; excludedReasons.unknown_catalog_item = (excludedReasons.unknown_catalog_item || 0) + 1; continue; }
    const reasons = exclusionReasons(tax, prefs);
    if (reasons.length) { excludedCount++; for (const r of reasons) excludedReasons[r] = (excludedReasons[r] || 0) + 1; continue; }
    let score = 0; const matchedSoft = [];
    for (const axis of AXES) for (const w of prefs.soft[axis] || []) if (axisValues(tax, axis).includes(w)) { score += axis === 'materials' ? 3 : axis === 'colors' ? 2 : 1; matchedSoft.push(axis + ':' + w); }
    ranked.push({ row, index, score, matchedSoft, tax });
  }
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  return { ...result,
    items: ranked.map((x) => ({ ...x.row,
      classification: { materials: x.tax.materials, materialSource: x.tax.materialSource, materialApplicability: x.tax.materialApplicability, colors: axisValues(x.tax, 'colors'), seriesName: x.tax.seriesDisplayName, seriesNameVerified: !!x.tax.wikiSeriesName, seriesNameStatus: x.tax.seriesNameStatus },
      ...(prefs.soft && (x.score || Object.values(prefs.soft).some((a) => a.length)) ? { preference: { score: x.score, matched: x.matchedSoft } } : {}) })),
    total: ranked.length, matchedBeforePreferences: result.items.length, truncated: result.truncated || excludedCount > 0,
    preferences: { applied: true, soft: prefs.soft, hard: prefs.hard, excludedCount, excludedReasons },
    ...(ranked.length ? {} : { hint: 'No listed item satisfies the current furniture preferences. Ask the user whether to relax a hard exclusion; do not bypass it.' }) };
}
export function furniturePreferenceSummary(prefs) { if (!prefs || isFurniturePreferenceEmpty(prefs)) return { active: false }; return { active: true, soft: prefs.soft, hard: prefs.hard }; }
/** Snapshot official ids excluded under current enrichment; stored with project preferences for non-bypassable submission gates. */
export function computeHardExcludedIds(taxonomy, prefs) { if (!prefs || isFurniturePreferenceEmpty(prefs)) return []; const ids = []; for (const tax of taxonomy.byId.values()) if (exclusionReasons(tax, prefs).length) ids.push(tax.id); return ids.sort(); }
