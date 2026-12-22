/** Bundled, author-authorized starter pack. Read-only integrity gate; does not activate retrieval. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_STARTER_PACK_DIR = path.resolve(HERE, '..', 'starter-pack');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function fail(code, message) { throw Object.assign(new Error('starter pack: ' + message), { code }); }
/** Validate manifest, exact 70-record config, source hashes, and exact 70 authorized flat previews. */
export function loadStarterPack(root = DEFAULT_STARTER_PACK_DIR) {
  const dir = path.resolve(root); let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch (e) { fail('E_STARTER_MANIFEST', String(e?.message || e)); }
  if (manifest?.schemaVersion !== 1 || manifest?.name !== 'PetitMaker 谷地工坊 starter pack') fail('E_STARTER_MANIFEST', 'unexpected name or schemaVersion');
  if (manifest.blueprintsFile !== 'blueprints/examples.json') fail('E_STARTER_MANIFEST', 'unexpected blueprint config path');
  if (manifest.counts?.total !== 70 || manifest.counts?.examples !== 42 || manifest.counts?.practical !== 28 || manifest.counts?.previews !== 70 || manifest.counts?.previewBytes !== 6412020) fail('E_STARTER_MANIFEST', 'unexpected authorized counts');
  if (!Array.isArray(manifest.blueprints) || manifest.blueprints.length !== 70) fail('E_STARTER_MANIFEST', 'blueprint whitelist must contain 70 entries');
  if (!manifest.attribution?.includes('谷地工坊') || !manifest.attribution?.includes('版权归原作者所有')) fail('E_STARTER_MANIFEST', 'required attribution missing');
  const configFile = path.resolve(dir, manifest.blueprintsFile);
  if (configFile !== path.join(dir, 'blueprints', 'examples.json')) fail('E_STARTER_MANIFEST', 'config path escapes starter pack');
  let configBytes, live;
  try { configBytes = fs.readFileSync(configFile); live = JSON.parse(configBytes.toString('utf8')); } catch (e) { fail('E_STARTER_CONFIG', String(e?.message || e)); }
  if (sha(configBytes) !== manifest.blueprintsSha256) fail('E_STARTER_INTEGRITY', 'blueprint config SHA mismatch');
  if (live?.format !== 'petitmaker.blueprint' || live?.version !== 2 || !Array.isArray(live.records) || live.records.length !== 70) fail('E_STARTER_CONFIG', 'unexpected blueprint format/version/count');
  const byId = new Map(live.records.map((r) => [r.id, r]));
  const previewDir = path.resolve(dir, 'previews'); let previewBytes = 0; const entries = [];
  for (const listed of manifest.blueprints) {
    const record = byId.get(listed.id); if (!record) fail('E_STARTER_CONFIG', 'listed blueprint missing: ' + listed.id);
    if ((listed.kind === 'example' ? 42 : listed.kind === 'practical' ? 28 : 0) === 0) fail('E_STARTER_MANIFEST', 'unknown blueprint kind');
    if (sha(Buffer.from(JSON.stringify(record), 'utf8')) !== listed.recordSha256) fail('E_STARTER_INTEGRITY', 'record SHA mismatch: ' + listed.id);
    const rel = listed.preview?.file; if (typeof rel !== 'string' || rel !== 'previews/' + path.basename(rel) || !rel.endsWith('.flat.png')) fail('E_STARTER_MANIFEST', 'unsafe or unauthorized preview path for ' + listed.id);
    const file = path.resolve(dir, rel); if (path.dirname(file) !== previewDir) fail('E_STARTER_MANIFEST', 'preview escapes authorized dir');
    let bytes; try { bytes = fs.readFileSync(file); } catch (e) { fail('E_STARTER_PREVIEW', String(e?.message || e)); }
    if (bytes.length !== listed.preview.bytes || bytes.length < 8 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) fail('E_STARTER_INTEGRITY', 'invalid preview PNG: ' + listed.id);
    if (sha(bytes) !== listed.preview.sha256) fail('E_STARTER_INTEGRITY', 'preview SHA mismatch: ' + listed.id);
    previewBytes += bytes.length; entries.push({ id: listed.id, name: listed.name, kind: listed.kind, previewFile: rel, previewBytes: bytes.length, record });
  }
  if (new Set(entries.map((e) => e.id)).size !== 70 || byId.size !== 70) fail('E_STARTER_CONFIG', 'duplicate blueprint ids');
  if (entries.filter((e) => e.kind === 'example').length !== 42 || entries.filter((e) => e.kind === 'practical').length !== 28 || previewBytes !== manifest.counts.previewBytes) fail('E_STARTER_INTEGRITY', 'category or byte totals mismatch');
  return { ok: true, state: 'validated', dir, manifest, entries, attribution: manifest.attribution, counts: { ...manifest.counts, previewBytes } };
}
export function starterPackStatus() { try { const p = loadStarterPack(); return { ok: true, state: 'validated', records: p.counts.total, previews: p.counts.previews, examples: p.counts.examples, practical: p.counts.practical, attribution: p.attribution }; } catch (e) { return { ok: false, state: 'invalid', code: e?.code || 'E_STARTER', error: String(e?.message || e) }; } }
