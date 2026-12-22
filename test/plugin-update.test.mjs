import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareVersions, PluginUpdateService } from '../lib/plugin-update.mjs';

const repo = 'FatePuppet267/petitmaker-design';
const assetName = 'petitmaker-design-0.6.0-dev.2.tgz';
const assetUrl = `https://github.com/${repo}/releases/download/v0.6.0-dev.2/${assetName}`;
const packageBytes = Buffer.from('synthetic update package bytes');
const digest = crypto.createHash('sha256').update(packageBytes).digest('hex');

function release(asset = {}) {
  return { tag_name: 'v0.6.0-dev.2', name: '测试更新', html_url: `https://github.com/${repo}/releases/tag/v0.6.0-dev.2`, published_at: '2026-12-23T00:00:00Z', body: 'notes', assets: [{ name: assetName, size: packageBytes.length, browser_download_url: assetUrl, digest: `sha256:${digest}`, ...asset }] };
}
function service(t, { releaseValue = release(), hash = digest, currentVersion = '0.6.0-dev' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-update-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installs = [];
  const get = async (url) => url.startsWith('https://api.github.com/') ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify(releaseValue)) } : { status: 200, headers: {}, body: Buffer.from(hash === digest ? packageBytes : Buffer.from('tampered bytes')) };
  const updater = new PluginUpdateService({ getPluginManager: () => ({ installBundle: async (file, options) => { installs.push({ file, options }); return { application: 'applied', stage: 'enable' }; } }), currentVersion, repo, dataDir: dir, get });
  return { dir, installs, updater };
}

test('version comparison handles prereleases and stable releases', () => {
  assert.equal(compareVersions('0.6.0-dev.2', '0.6.0-dev'), 1);
  assert.equal(compareVersions('0.6.0', '0.6.0-dev.2'), 1);
  assert.equal(compareVersions('0.6.0-dev', '0.6.0-dev'), 0);
  assert.equal(compareVersions('0.5.9', '0.6.0-dev'), -1);
});

test('update check only reports newer verified release and install delegates to official plugin manager', async (t) => {
  const { installs, updater } = service(t);
  const status = await updater.checkLatestRelease();
  assert.equal(status.ok, true); assert.equal(status.updateAvailable, true); assert.equal(status.latestVersion, '0.6.0-dev.2'); assert.equal(status.asset.digestAvailable, true);
  const result = await updater.installLatest();
  assert.equal(result.ok, true); assert.equal(result.version, '0.6.0-dev.2'); assert.equal(installs.length, 1);
  assert.equal(installs[0].options.expected.name, '@local/petitmaker-design'); assert.equal(installs[0].options.expected.version, '0.6.0-dev.2');
  assert.equal(installs[0].options.enabled, true);
});

test('updater refuses missing digest, digest mismatch and does not call installer', async (t) => {
  let s = service(t, { releaseValue: release({ digest: undefined }) }); let r = await s.updater.installLatest(); assert.equal(r.ok, false); assert.equal(r.code, 'E_UPDATE_NO_DIGEST'); assert.equal(s.installs.length, 0);
  s = service(t, { hash: '0'.repeat(64) }); r = await s.updater.installLatest(); assert.equal(r.ok, false); assert.equal(r.code, 'E_UPDATE_DIGEST'); assert.equal(s.installs.length, 0);
  const noUpdate = service(t, { currentVersion: '0.6.0-dev.2' }); r = await noUpdate.updater.installLatest(); assert.equal(r.ok, false); assert.equal(r.code, 'E_UPDATE_NOT_NEEDED'); assert.equal(noUpdate.installs.length, 0);
});

test('settings panel exposes explicit update check and confirmed install controls', () => {
  const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  for (const marker of ['data-plugin-update', "checkPluginUpdate", "installPluginUpdate", "api('plugin-update')", "action: 'install', confirmed: true"]) assert.ok(client.includes(marker), 'missing update UI marker: ' + marker);
});
