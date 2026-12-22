#!/usr/bin/env node
/** Release provenance guard: inspect package.json files only; test evidence is not shipped. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const MEDIA = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.wav']);
function walk(root, dir = root) { const out = []; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (['.git', 'node_modules'].includes(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) out.push(...walk(root, p)); else out.push(path.relative(root, p).replace(/\\/g, '/')); } return out; }
function patternRegex(pattern) { return new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$'); }
export function auditReleaseAssets(root) {
  const p = path.resolve(root), pkg = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')), policy = JSON.parse(fs.readFileSync(path.join(p, 'licenses', 'asset-release-policy.json'), 'utf8'));
  const all = walk(p), included = new Set();
  for (const entry of pkg.files || []) { const child = path.join(p, entry); if (!/[*?]/.test(entry) && fs.existsSync(child) && fs.statSync(child).isDirectory()) { const prefix = entry.replace(/\/+$/, '') + '/'; for (const f of all) if (f.startsWith(prefix)) included.add(f); } else { const re = patternRegex(entry); for (const f of all) if (re.test(f)) included.add(f); } }
  const media = [...included].filter((f) => MEDIA.has(path.extname(f).toLowerCase())).sort();
  const allowed = new Set(policy.allowedPackagedMedia || []), violations = media.filter((f) => !allowed.has(f));
  const evidence = all.filter((f) => f.startsWith('test/') && MEDIA.has(path.extname(f).toLowerCase()));
  return { ok: violations.length === 0, packageFilesDeclared: pkg.files, packagedFileCount: included.size, packagedMedia: media, allowedPackagedMedia: [...allowed], violations, excludedTestMediaCount: evidence.length, excludedTestMediaBytes: evidence.reduce((n, f) => n + fs.statSync(path.join(p, f)).size, 0), vectorSources: [...included].filter((f) => f.toLowerCase().endsWith('.svg')), note: 'Only package.json files paths are audited. Empty allowlist means no raster/audio/video/font assets may ship; evidence must be registered first.' };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { const result = auditReleaseAssets(process.argv[2] || path.dirname(fileURLToPath(import.meta.url)) + '/..'); console.log(JSON.stringify(result, null, 2)); if (!result.ok) process.exitCode = 1; }
