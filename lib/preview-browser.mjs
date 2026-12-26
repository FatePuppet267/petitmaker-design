/**
 * Isolated headless-Edge adapter for the real PetitMaker site.
 *
 * It owns a disposable Edge profile, imports a full save through the site's
 * actual import dialog, switches to the real 3D view, and returns a PNG that
 * came from the page's 3D canvas. It never touches the user's normal browser
 * profile or downloads directory.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { CDP, waitForPageTarget } from './cdp.mjs';

const DEFAULT_SITE_URL = 'https://petitmaker.com.cn/';

/** Pan target for the official 3D viewer's left-drag. The vertical response is
 * shallower than horizontal at the overview camera, so use separate gains.
 * Verified against bottom-left and top-right projects in isolated Edge. */
export function regionalPanTarget(centerX, centerY, width, height, sx = 708, sy = 440) {
  const nx = Math.min(1, Math.max(0, Number(centerX) / Number(width)));
  const ny = Math.min(1, Math.max(0, Number(centerY) / Number(height)));
  return {
    sx, sy,
    ex: Math.round(sx - 900 * (nx - 0.5)),
    ey: Math.round(sy - 720 * (ny - 0.5)),
  };
}

/**
 * Pick how many official zoom-in clicks the regional near-view can take without
 * cropping the selected rectangle. Calibrated against the real 3D viewer:
 *  - 57×50 flat selection: 3 clicks keeps the whole design, 4 clips the west plaza;
 *  - 58×54 highland selection (relief 8): 2 clicks keeps every selected object,
 *    3 is already near the edge and 7/old default cropped most of the site.
 * At overview each click grows the view by about 1.325×. Reserve a larger margin
 * for taller relief because raised blocks occupy more screen height and shift
 * the silhouette toward the bottom edge.
 */
export function regionalZoomSteps(focus) {
  const mapW = Number(focus?.width) || 1;
  const mapH = Number(focus?.height) || 1;
  const selectionW = Math.max(1, Number(focus?.selectionWidth) || mapW);
  const selectionH = Math.max(1, Number(focus?.selectionHeight) || mapH);
  const span = Math.max(selectionW / mapW, selectionH / mapH);
  const relief = Math.max(0, Math.min(8, Number(focus?.relief) || 0));
  const fillBudget = Math.max(0.55, 0.86 - 0.02 * relief);
  const gainPerClick = 1.325;
  const raw = Math.log(fillBudget / Math.max(1e-6, span)) / Math.log(gainPerClick);
  return Math.max(0, Math.min(7, Math.floor(raw + 1e-9)));
}

/** Find a Chromium-family browser. A configured path wins; Edge is preferred. */
export function findBrowser(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.PETITMAKER_BROWSER_PATH,
    process.env.EDGE_PATH,
    process.env.BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return path.resolve(candidate);
    } catch { /* try the next candidate */ }
  }
  throw new Error('No Edge or Chrome executable found. Set PETITMAKER_BROWSER_PATH or the plugin browserPath config.');
}

/** Reserve a loopback port for this browser process, then release it to Edge. */
export async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function defaultDataDir() {
  return path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'petitmaker-design');
}

export class PreviewBrowser {
  /**
   * @param {object} options
   * @param {string} [options.dataDir]
   * @param {string} [options.browserPath]
   * @param {string} [options.siteUrl]
   */
  constructor(options = {}) {
    this.options = options;
    this.dataDir = path.resolve(options.dataDir || defaultDataDir());
    this.profileDir = path.join(this.dataDir, 'edge-profile');
    this.profileLock = path.join(this.dataDir, 'edge-profile.lock.json');
    this.shotsDir = path.join(this.dataDir, 'shots');
    this.child = null;
    this.cdp = null;
    this.port = null;
    this.stderrTail = '';
    this.sequence = 0;
    this.lock = Promise.resolve();
    this.readyPromise = null;
    this.lastFailure = null;
  }

  /** Serialize browser work. One headless page cannot run two imports at once. */
  enqueue(task) {
    const run = this.lock.then(task, task);
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Import an absolute save path into the isolated official site and capture
   * one clean overview of the real 3D view.
   * @param {string} savePath
   * @returns {Promise<{ path: string, bytes: Buffer, width: number, height: number }>}
   */
  preview3d(savePath, options = {}) {
    return this.enqueue(() => this.#preview3d(savePath, options));
  }

  async #preview3d(inputPath, options = {}) {
    if (!inputPath || typeof inputPath !== 'string') throw new Error('savePath is required');
    const savePath = path.resolve(inputPath);
    let stat;
    try { stat = await fsp.stat(savePath); } catch { throw new Error(`Save file was not found: ${savePath}`); }
    if (!stat.isFile() || stat.size === 0) throw new Error(`Save path is not a non-empty file: ${savePath}`);
    if (!/\.json$/i.test(savePath)) throw new Error(`Preview expects a .json save file: ${savePath}`);

    await this.#ensureStarted();
    try {
      await this.#ensureVisible();
      await this.#importSave(savePath);
      await this.#ensure3d();
      await this.#ensureVisible();
      await this.#clickButton('适应视图', 4000);
      await delay(1400);
      await this.#clearNotices();
      await this.#clickButton('隐藏界面', 4000);
      await delay(900);
      let bytes = await this.cdp.screenshot();
      // The official site can briefly show only its loading backdrop after the
      // mode switch. A captured loading card is not valid 3D evidence. Wait
      // for the scene to finish drawing and retry the capture in place.
      for (let attempt = 1; attempt <= 8 && looksLikeLoadingFrame(bytes); attempt++) {
        await delay(3000);
        bytes = await this.cdp.screenshot();
      }
      if (looksLikeLoadingFrame(bytes)) {
        throw new Error(`The official 3D view still looks like a blank loading frame after retries (${bytes.length} byte screenshot); refusing to record it as evidence.`);
      }
      const png = readPngSize(bytes);
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const shotPath = path.join(this.shotsDir, `pm3d-${stamp}-${String(++this.sequence).padStart(2, '0')}.png`);
      await fsp.mkdir(this.shotsDir, { recursive: true });
      await fsp.writeFile(shotPath, bytes);
      await this.#showVisibleUi().catch(() => {});
      let regional = null;
      if (options.regionalFocus) {
        try {
          const f = options.regionalFocus;
          const { sx, sy, ex, ey } = regionalPanTarget(f.centerX, f.centerY, f.width, f.height);
          const mouse = (type, x, y) => this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
          await mouse('mousePressed', sx, sy);
          for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', Math.round(sx + (ex - sx) * i / 10), Math.round(sy + (ey - sy) * i / 10)); await delay(35); }
          await mouse('mouseReleased', ex, ey);
          await delay(550);
          const zoomSteps = regionalZoomSteps(f);
          for (let i = 0; i < zoomSteps; i++) { await this.cdp.evaluate(`(()=>{const x=[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='放大');if(x)x.click();})()`); await delay(320); }
          await this.#clickButton('隐藏界面', 2000).catch(() => {});
          await delay(900);
          let detailBytes = await this.cdp.screenshot();
          for (let attempt = 1; attempt <= 4 && looksLikeLoadingFrame(detailBytes); attempt++) { await delay(2500); detailBytes = await this.cdp.screenshot(); }
          if (!looksLikeLoadingFrame(detailBytes)) {
            const detailPath = path.join(this.shotsDir, `pm3d-region-${stamp}-${String(++this.sequence).padStart(2, '0')}.png`);
            await fsp.writeFile(detailPath, detailBytes);
            regional = { path: detailPath, bytes: detailBytes, ...readPngSize(detailBytes), mode: 'real-3D-region-closeup' };
          }
        } catch (error) { regional = { error: String(error?.message || error) }; }
        await this.#showVisibleUi().catch(() => {});
        await delay(250);
      }
      this.lastFailure = null;
      return { path: shotPath, bytes, ...png, ...(regional ? { regional } : {}) };
    } catch (error) {
      let diagnosticPath;
      try {
        const bytes = await this.cdp.screenshot();
        diagnosticPath = path.join(this.shotsDir, `error-${Date.now()}.png`);
        await fsp.mkdir(this.shotsDir, { recursive: true });
        await fsp.writeFile(diagnosticPath, bytes);
      } catch { /* keep the original failure */ }
      this.lastFailure = { at: new Date().toISOString(), message: error instanceof Error ? error.message : String(error), diagnosticPath };
      await this.#shutdown().catch(() => {});
      const detail = diagnosticPath ? ` Diagnostic screenshot: ${diagnosticPath}.` : '';
      throw new Error(`Official-site 3D preview failed: ${error instanceof Error ? error.message : String(error)}${detail}`, { cause: error });
    }
  }

  async #ensureStarted() {
    if (this.child && this.cdp && !this.cdp.closed) return;
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.#start();
    try {
      await this.readyPromise;
    } catch (error) {
      this.readyPromise = null;
      await this.#shutdown().catch(() => {});
      const stderr = this.stderrTail ? ` Edge stderr tail: ${this.stderrTail.slice(-1600)}` : '';
      throw new Error(`${error instanceof Error ? error.message : String(error)}${stderr}`, { cause: error });
    }
  }

  async #start() {
    await fsp.mkdir(this.shotsDir, { recursive: true });
    await fsp.mkdir(this.profileDir, { recursive: true });
    const edge = findBrowser(this.options.browserPath);
    const port = await getFreePort();
    this.port = port;
    this.stderrTail = '';
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${this.profileDir}`,
      '--window-size=1440,1000',
      'about:blank',
    ];
    const child = spawn(edge, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    this.child = child;
    try { fs.writeFileSync(this.profileLock, JSON.stringify({ schemaVersion: 1, pid: process.pid, childPid: child.pid || null, startedAt: new Date().toISOString() }), 'utf8'); } catch { /* lock is advisory; cleanup must also inspect running child processes */ }
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-24000);
    });
    child.once('exit', (code, signal) => {
      if (this.child !== child) return;
      try { const lock = JSON.parse(fs.readFileSync(this.profileLock, 'utf8')); if (lock.pid === process.pid) fs.rmSync(this.profileLock, { force: true }); } catch {}
      this.lastExit = { code, signal, at: new Date().toISOString() };
      this.child = null;
      this.port = null;
      this.readyPromise = null;
      this.cdp?.close();
      this.cdp = null;
    });
    const { page } = await waitForPageTarget(port, 30000);
    this.cdp = await CDP.connect(page.webSocketDebuggerUrl);
    await this.cdp.send('Page.bringToFront');
    const siteUrl = this.options.siteUrl || DEFAULT_SITE_URL;
    await this.cdp.navigate(siteUrl, 45000);
    await this.#waitForAppReady(60000);
    await this.#dismissOnboarding();
  }

  /** Wait until the site's boot/progress screen is gone and its menu exists. */
  async #waitForAppReady(timeoutMs = 45000) {
    await this.cdp.waitFor(`(() => {
      const boot = !!document.querySelector('#petit-boot');
      const text = document.body.innerText || '';
      const menu = [...document.querySelectorAll('button')].some((el) => el.getAttribute('aria-label') === '打开菜单');
      return !boot && !text.includes('正在准备素材') && menu;
    })()`, timeoutMs);
    await delay(450);
  }

  /** Click one visible page button by its text or aria-label. */
  async #clickButton(label, timeoutMs = 6000) {
    const selectorLabel = JSON.stringify(label);
    const expression = `(() => {
      const isVisible = (el) => !!(el && el.getClientRects().length);
      const b = [...document.querySelectorAll('button')].find((el) => isVisible(el) && ((el.innerText || '').trim() === ${selectorLabel} || el.getAttribute('aria-label') === ${selectorLabel}));
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`;
    await this.cdp.waitFor(expression, timeoutMs);
    await delay(350);
    return true;
  }

  async #ensureVisible() {
    const shown = await this.cdp.evaluate(`(() => {
      const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && el.getAttribute('aria-label') === '显示界面');
      if (b) { b.click(); return true; }
      return false;
    })()`);
    if (shown) await delay(450);
  }

  async #showVisibleUi() {
    if (await this.#clickButton('显示界面', 1000)) return;
    // Some onboarding or transient state can swallow the clickable button; Escape is the site's own shortcut.
    for (const type of ['keyDown', 'keyUp']) {
      await this.cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {});
    }
    await delay(450);
  }

  /** Close site speech bubbles such as "farm plots exceed level" before taking the clean shot. */
  async #clearNotices() {
    for (let i = 0; i < 4; i++) {
      const closed = await this.cdp.evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && el.getAttribute('aria-label') === '关闭');
        if (b) { b.click(); return true; }
        return false;
      })()`).catch(() => false);
      if (!closed) return;
      await delay(350);
    }
  }

  async #dismissOnboarding() {
    const started = Date.now();
    let lastText = '';
    while (Date.now() - started < 60000) {
      let state;
      try {
        state = await this.cdp.evaluate(`(() => {
          const visible = (el) => !!el.getClientRects().length;
          const buttons = [...document.querySelectorAll('button')].filter(visible);
          const names = ['跳过', '开始建造', '好', '知道了', '关闭', '完整更新日志'];
          for (const name of names) {
            const b = buttons.find((el) => (el.innerText || '').trim() === name);
            if (b && !b.disabled) { b.click(); return { clicked: name, text: document.body.innerText.slice(0, 600) }; }
          }
          const button = buttons.find((el) => el.getAttribute('aria-label') === '打开菜单');
          return {
            clicked: null,
            hasMenu: !!button,
            boot: !!document.querySelector('#petit-boot'),
            text: document.body.innerText.slice(0, 1200),
          };
        })()`);
      } catch { await delay(500); continue; }
      lastText = state.text || '';
      if (state.boot) { await delay(500); continue; }
      if (state.clicked) { await delay(500); continue; }
      if (state.hasMenu && !lastText.includes('欢迎使用谷地工坊') && !lastText.includes('选择起始地形') && !lastText.includes('版本更新') && !lastText.includes('正在准备素材')) {
        await delay(650);
        return;
      }
      await delay(500);
    }
    throw new Error(`The site stayed on its onboarding screens too long. Page text: ${lastText.replace(/\s+/g, ' ').slice(0, 500)}`);
  }

  async #closeStaleDialog() {
    const hadDialog = await this.cdp.evaluate(`[...document.querySelectorAll('[role=dialog]')].some((el) => el.getClientRects().length)`);
    if (!hadDialog) return;
    for (let i = 0; i < 2; i++) {
      for (const type of ['keyDown', 'keyUp']) {
        await this.cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {});
      }
      await delay(200);
    }
    const remaining = await this.cdp.evaluate(`[...document.querySelectorAll('[role=dialog]')].filter((el) => el.getClientRects().length).map((el) => el.innerText.slice(0, 500))`);
    if (remaining.length) {
      const clicked = await this.cdp.evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && ['取消','关闭','返回编辑'].includes((el.innerText || '').trim()));
        if (b) { b.click(); return true; }
        return false;
      })()`);
      if (clicked) await delay(350);
    }
    const still = await this.cdp.evaluate(`[...document.querySelectorAll('[role=dialog]')].filter((el) => el.getClientRects().length).map((el) => el.innerText.slice(0, 500))`);
    if (still.length) throw new Error(`A site dialog could not be dismissed before import: ${still.join(' | ').slice(0, 500)}`);
  }

  async #openImportDialog() {
    await this.#closeStaleDialog();
    await this.#ensureVisible();
    const alreadyOpen = await this.cdp.evaluate(`!!document.querySelector('input[type=file][data-testid="import-file"]')`);
    if (!alreadyOpen) {
      const hasMenu = await this.cdp.evaluate(`!!document.querySelector('[role=menu]')`);
      if (!hasMenu) {
        const menuButton = await this.cdp.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && el.getAttribute('aria-label') === '打开菜单');
          if (b) { b.click(); return true; }
          return false;
        })()`);
        if (!menuButton) throw new Error('Could not find the site menu button (打开菜单).');
        await delay(400);
      }
      const clickedItem = await this.cdp.waitFor(`(() => {
        const item = [...document.querySelectorAll('[role=menuitem]')].find((el) => el.getClientRects().length && (el.innerText || '').trim() === '导入地图');
        if (item) { item.click(); return true; }
        return false;
      })()`, 6000);
      if (!clickedItem) throw new Error('Could not open the site import dialog.');
      await delay(450);
    }
    await this.cdp.waitFor(`!!document.querySelector('input[type=file][data-testid="import-file"]')`, 8000);
  }

  async #importSave(savePath) {
    await this.#openImportDialog();
    await this.cdp.evaluate(`(() => { const input = document.querySelector('input[type=file][data-testid="import-file"]'); if (input) input.value = ''; return true; })()`);
    await this.cdp.setFiles('input[type=file][data-testid="import-file"]', [savePath]);
    await this.cdp.waitFor(`(() => {
      const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && !el.disabled && /^(导入|替换)$/.test((el.innerText || '').trim()));
      if (b) { b.click(); return true; }
      return false;
    })()`, 10000);
    const started = Date.now();
    while (Date.now() - started < 40000) {
      let state;
      try {
        state = await this.cdp.evaluate(`({
          dialogs: [...document.querySelectorAll('[role=dialog]')].filter((el) => el.getClientRects().length).map((el) => (el.innerText || '').slice(0, 1500)),
          fileInput: !!document.querySelector('input[type=file][data-testid="import-file"]'),
          menuButton: !!([...document.querySelectorAll('button')].find((el) => el.getClientRects().length && el.getAttribute('aria-label') === '打开菜单')),
          boot: !!document.querySelector('#petit-boot'),
          text: document.body.innerText.slice(0, 600),
        })`);
      } catch { await delay(350); continue; }
      const dialogText = state.dialogs.join('\n');
      if (/修复地图|导入失败|无法导入|地图损坏|解析失败/.test(dialogText)) {
        throw new Error(`The site rejected the save or requires repair: ${dialogText.replace(/\s+/g, ' ').slice(0, 800)}${repairDialogGuidance(dialogText)}`);
      }
      if (state.dialogs.length === 0 && state.menuButton && !state.boot) {
        await delay(1000);
        return;
      }
      await delay(350);
    }
    throw new Error(`The site import did not finish within 40 seconds. Page text: ${await this.cdp.evaluate('document.body.innerText.slice(0, 600)').catch(() => 'unavailable')}`);
  }

  async #ensure3d() {
    await this.#waitForAppReady(45000);
    await this.#ensureVisible();
    const label = await this.cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && (el.getAttribute('aria-label') || '').startsWith('切换视图')); return b ? b.getAttribute('aria-label') : null; })()`);
    if (!label) throw new Error('Could not find the 2D/3D view toggle.');
    if (label.includes('当前为 2D')) {
      await this.cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && (el.getAttribute('aria-label') || '').startsWith('切换视图')); b.click(); return true; })()`);
      await this.cdp.waitFor(`(() => { const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && (el.getAttribute('aria-label') || '').startsWith('切换视图')); return !!b && (b.getAttribute('aria-label') || '').includes('当前为 3D'); })()`, 15000);
      await delay(3000);
    } else if (!label.includes('当前为 3D')) {
      throw new Error(`Unexpected view toggle label: ${label}`);
    } else {
      await delay(1200);
    }
    const after = await this.cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((el) => el.getClientRects().length && (el.getAttribute('aria-label') || '').startsWith('切换视图')); return b ? b.getAttribute('aria-label') : null; })()`);
    if (!after || !after.includes('当前为 3D')) throw new Error(`The site did not enter 3D mode (button: ${after}).`);
  }

  async #shutdown() {
    this.readyPromise = null;
    const child = this.child;
    const cdp = this.cdp;
    this.child = null;
    this.cdp = null;
    this.port = null;
    if (cdp) {
      try { await Promise.race([cdp.send('Browser.close'), delay(1800)]); } catch { /* browser may already be gone */ }
      cdp.close();
    }
    if (child && child.exitCode === null) {
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(2500)]);
      if (child.exitCode === null) {
        try { child.kill(); } catch { /* ignore */ }
        await delay(800);
      }
      if (child.exitCode === null && process.platform === 'win32') {
        try {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          await new Promise((resolve) => killer.once('exit', resolve));
        } catch { /* ignore */ }
      }
    }
    try { const lock = JSON.parse(fs.readFileSync(this.profileLock, 'utf8')); if (lock.pid === process.pid) fs.rmSync(this.profileLock, { force: true }); } catch {}
  }

  /** Stop the headless browser and let its profile be reused by the next call. */
  async close() {
    await this.enqueue(() => this.#shutdown());
  }
}

/** Advisory lock plus actual PID check. Stale lock or dead owner is reported, but missing lock is not proof of no external process. */
export function browserProfileUsage(dataDir) {
  const lockFile = path.join(path.resolve(dataDir), 'edge-profile.lock.json');
  try { const l = JSON.parse(fs.readFileSync(lockFile, 'utf8')); const pid = Number(l.pid); if (!Number.isInteger(pid) || pid < 1) return { inUse: null, stale: true, lockFile }; let alive = false; try { process.kill(pid, 0); alive = true; } catch (e) { alive = e?.code === 'EPERM'; } return { inUse: alive, stale: !alive, pid, lockFile }; } catch { return { inUse: null, stale: false, lockFile, reason: 'no ownership lock; process check required before cleanup' }; }
}

function readPngSize(bytes) {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  return { width: 0, height: 0 };
}

/** Turn the official site's generic repair dialog into actionable troubleshooting guidance for the model. */
export function repairDialogGuidance(dialogText) {
  const text = String(dialogText || '').replace(/\s+/g, ' ');
  if (!/修复地图|建造规则/.test(text)) return '';
  const count = (label) => { const m = new RegExp(`${label}\\s*(\\d+)\\s*个`).exec(text); return m ? Number(m[1]) : null; };
  const move = count('移动'); const pending = count('待放置');
  const summary = [move !== null ? `官方显示“移动 ${move} 个”` : '', pending !== null ? `“待放置 ${pending} 个”` : ''].filter(Boolean).join('、');
  return ` ${summary ? `（${summary}）` : ''}官方这个弹窗只给数量，不列对象 ID 或坐标；“物品”包括路径/道路、桥、建筑、树、灌木、花草和家具，不只是花草。请按这个顺序排查：① 路径/道路/桥是否经过高低差变化的格子、跨台阶或压在坡上（先检查路径与地形衔接）；② 建筑或大型树是否跨高度、占地冲突或压住地标/作物；③ 再检查花草和小摆件。不要只移动花朵。另请注意：本地兼容预检使用插件内置的官方规则快照；官网更新后快照可能滞后，本地预检通过不等于线上一定可放置，线上明确拒绝时应以实际排查为准。`;
}

/** Real rendered 1416×861 overviews are hundreds of KB; loading/blank frames compress to only a few KB. */
export function looksLikeLoadingFrame(bytes) {
  return !bytes || bytes.length < 30000;
}
