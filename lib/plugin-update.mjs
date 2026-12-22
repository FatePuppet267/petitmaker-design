/** Safe, opt-in update check/download for a GitHub Releases distributed plugin. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';

const MAX_JSON = 2 * 1024 * 1024;
const MAX_PACKAGE = 96 * 1024 * 1024;

function caBundle() {
  try { return [...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]; }
  catch { return undefined; }
}

function httpsGet(url, { headers = {}, maxBytes = MAX_JSON, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed; try { parsed = new URL(url); } catch { reject(Object.assign(new Error('更新地址无效'), { code: 'E_UPDATE_URL' })); return; }
    if (parsed.protocol !== 'https:') { reject(Object.assign(new Error('更新只允许 HTTPS 地址'), { code: 'E_UPDATE_URL' })); return; }
    const req = https.get(parsed, { headers: { 'User-Agent': 'petitmaker-design-updater', ...headers }, ca: caBundle() }, (res) => {
      const status = res.statusCode || 0;
      if ([301,302,303,307,308].includes(status) && res.headers.location) {
        res.resume();
        if (redirects <= 0) { reject(Object.assign(new Error('更新下载重定向次数过多'), { code: 'E_UPDATE_REDIRECT' })); return; }
        let next; try { next = new URL(res.headers.location, parsed).toString(); } catch { reject(Object.assign(new Error('更新重定向地址无效'), { code: 'E_UPDATE_URL' })); return; }
        httpsGet(next, { headers, maxBytes, redirects: redirects - 1 }).then(resolve, reject); return;
      }
      const chunks = []; let total = 0;
      res.on('data', (chunk) => { total += chunk.length; if (total > maxBytes) { req.destroy(Object.assign(new Error('更新文件过大，已取消'), { code: 'E_UPDATE_TOO_LARGE' })); return; } chunks.push(chunk); });
      res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(Object.assign(new Error('检查更新超时'), { code: 'E_UPDATE_TIMEOUT' })));
    req.on('error', reject);
  });
}

export function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value || '').trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] > y.nums[i] ? 1 : -1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  const n = Math.max(x.pre.length, y.pre.length);
  for (let i = 0; i < n; i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { if (Number(p) !== Number(q)) return Number(p) > Number(q) ? 1 : -1; }
    else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p > q ? 1 : -1;
  }
  return 0;
}

export class PluginUpdateService {
  constructor({ getPluginManager, currentVersion, repo, dataDir, pluginName = '@local/petitmaker-design', get = httpsGet }) {
    this.getPluginManager = getPluginManager;
    this.currentVersion = currentVersion;
    this.repo = String(repo || '').replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/^\/+|\/+$/g, '');
    this.dataDir = dataDir;
    this.pluginName = pluginName;
    this.get = get;
    this.lastCheck = null;
  }

  async checkLatestRelease() {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(this.repo)) return { ok: false, code: 'E_UPDATE_NO_REPO', message: '没有配置 GitHub 仓库，无法检查更新。' };
    const response = await this.get(`https://api.github.com/repos/${this.repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
    if (response.status === 404) return { ok: true, currentVersion: this.currentVersion, latestVersion: null, updateAvailable: false, message: '作者还没有发布 GitHub Release，暂时没有可更新版本。' };
    if (response.status === 403 && /rate limit/i.test(response.body.toString('utf8'))) return { ok: false, code: 'E_UPDATE_RATE_LIMIT', message: 'GitHub 检查更新次数暂时受限，请稍后再试；不会影响当前插件使用。' };
    if (response.status !== 200) return { ok: false, code: 'E_UPDATE_HTTP', message: `检查更新失败（GitHub 返回 HTTP ${response.status}）。` };
    let release; try { release = JSON.parse(response.body.toString('utf8')); } catch { return { ok: false, code: 'E_UPDATE_RESPONSE', message: 'GitHub 返回了无法读取的更新信息。' }; }
    const latestVersion = String(release.tag_name || '').replace(/^v/, '');
    if (!parseVersion(latestVersion)) return { ok: false, code: 'E_UPDATE_VERSION', message: '最新 Release 的版本号无法识别，未自动更新。' };
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find((x) => typeof x?.name === 'string' && /^petitmaker-design-.*\.tgz$/.test(x.name)) || null;
    const digest = typeof asset?.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(asset.digest) ? asset.digest.slice(7).toLowerCase() : null;
    const updateAvailable = compareVersions(latestVersion, this.currentVersion) > 0;
    const result = { ok: true, currentVersion: this.currentVersion, latestVersion, updateAvailable, releaseName: String(release.name || release.tag_name || ''), releaseUrl: String(release.html_url || ''), publishedAt: release.published_at || release.created_at || null, notes: String(release.body || '').slice(0, 1200), asset: asset ? { name: asset.name, size: Number(asset.size) || null, url: asset.browser_download_url, digest, digestAvailable: !!digest } : null };
    this.lastCheck = result;
    return result;
  }

  async installLatest() {
    const pm = this.getPluginManager?.();
    if (!pm || typeof pm.installBundle !== 'function') return { ok: false, code: 'E_UPDATE_UNAVAILABLE', message: '当前 DSH 没有提供插件安装服务，无法在页面内更新；请手动下载 Release。' };
    const status = await this.checkLatestRelease();
    if (!status.ok) return status;
    if (!status.updateAvailable) return { ok: false, code: 'E_UPDATE_NOT_NEEDED', message: '当前已经是最新版本，无需更新。' };
    if (!status.asset || typeof status.asset.url !== 'string' || !status.asset.url.startsWith(`https://github.com/${this.repo}/releases/download/`)) return { ok: false, code: 'E_UPDATE_ASSET', message: 'Release 中没有可识别的插件包，未更新。' };
    if (!status.asset.digest) return { ok: false, code: 'E_UPDATE_NO_DIGEST', message: '这个 Release 没有提供 GitHub SHA-256 校验值，为安全起见没有自动安装。请手动下载并核对后再安装。' };
    const dir = path.join(this.dataDir, 'updates'); fs.mkdirSync(dir, { recursive: true });
    const safeVersion = status.latestVersion.replace(/[^0-9A-Za-z._-]/g, '_');
    const file = path.join(dir, `petitmaker-design-${safeVersion}.tgz`);
    const download = await this.get(status.asset.url, { headers: { Accept: 'application/octet-stream' }, maxBytes: MAX_PACKAGE, redirects: 5 });
    if (download.status !== 200) return { ok: false, code: 'E_UPDATE_DOWNLOAD', message: `下载更新包失败（HTTP ${download.status}），当前版本未改动。` };
    const actual = crypto.createHash('sha256').update(download.body).digest('hex');
    if (actual !== status.asset.digest) return { ok: false, code: 'E_UPDATE_DIGEST', message: '下载的更新包 SHA-256 与 Release 声明不一致，已丢弃，当前版本未改动。' };
    if (status.asset.size && download.body.length !== status.asset.size) return { ok: false, code: 'E_UPDATE_SIZE', message: '下载的更新包大小与 Release 不一致，已丢弃，当前版本未改动。' };
    const temp = `${file}.${process.pid}.tmp`; fs.writeFileSync(temp, download.body); fs.renameSync(temp, file);
    try {
      const result = await pm.installBundle(file, { enabled: true, expected: { name: this.pluginName, version: status.latestVersion } });
      return { ok: true, version: status.latestVersion, previousVersion: this.currentVersion, application: result?.application || null, stage: result?.stage || null, warnings: Array.isArray(result?.warnings) ? result.warnings.slice(0, 5) : [], message: result?.application === 'failed' ? '更新安装失败，DSH 应已保留或恢复旧版本；请查看插件管理器结果。' : '更新已安装。请完全退出并重新打开 DSH 使新版本生效。' };
    } catch (err) { return { ok: false, code: err?.code || 'E_UPDATE_INSTALL', message: `更新安装失败：${String(err?.message || err).slice(0, 300)}` }; }
  }
}
