/**
 * Small Chrome DevTools Protocol client used by the PetitMaker preview adapter.
 * It uses only Node built-ins: fetch, WebSocket and AbortSignal.
 * The browser itself is always an isolated headless Edge instance.
 */
import { setTimeout as delay } from 'node:timers/promises';

export { delay };

export class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    ws.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result);
      }
    };
    ws.onclose = () => {
      this.closed = true;
      for (const pending of this.pending.values()) pending.reject(new Error('CDP socket closed'));
      this.pending.clear();
    };
    ws.onerror = () => {
      if (!this.closed) for (const pending of this.pending.values()) pending.reject(new Error('CDP socket error'));
      this.pending.clear();
    };
  }

  static async connect(webSocketDebuggerUrl) {
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out opening the CDP websocket')), 15000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('Could not open the CDP websocket')); };
    });
    const cdp = new CDP(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    return cdp;
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP socket is closed (${method})`));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, options = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: options.awaitPromise ?? true,
      returnByValue: options.returnByValue ?? true,
      userGesture: options.userGesture ?? false,
    });
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description
        || result.exceptionDetails.exception?.value
        || result.exceptionDetails.text
        || 'evaluation failed';
      throw new Error(`Page evaluation failed: ${description}`);
    }
    return result.result?.value;
  }

  async waitFor(expression, timeoutMs = 15000, intervalMs = 250) {
    const started = Date.now();
    let last;
    while (Date.now() - started < timeoutMs) {
      try {
        last = await this.evaluate(expression);
        if (last) return last;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      await delay(intervalMs);
    }
    throw new Error(`Timed out waiting for a page condition (${expression.slice(0, 120)}). Last value: ${String(last).slice(0, 300)}`);
  }

  async navigate(url, timeoutMs = 45000) {
    await this.send('Page.navigate', { url });
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        const state = await this.evaluate('({ ready: document.readyState, href: location.href, length: (document.body?.innerText || "").length })');
        if (state.ready === 'complete' && state.length > 0) return state;
      } catch { /* navigation can destroy the execution context mid-flight */ }
      await delay(350);
    }
    throw new Error(`Timed out loading ${url}`);
  }

  async screenshot() {
    const result = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    return Buffer.from(result.data, 'base64');
  }

  async setFiles(selector, files) {
    const document = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = await this.send('DOM.querySelector', { nodeId: document.root.nodeId, selector });
    if (!found.nodeId) throw new Error(`No DOM node matched ${selector}`);
    await this.send('DOM.setFileInputFiles', { nodeId: found.nodeId, files });
  }

  close() {
    if (!this.closed) {
      try { this.ws.close(); } catch { /* ignore */ }
    }
    this.closed = true;
  }
}

/** Wait for the browser's DevTools HTTP endpoint and return its page target. */
export async function waitForPageTarget(port, timeoutMs = 30000) {
  const started = Date.now();
  let lastError = 'no attempt yet';
  while (Date.now() - started < timeoutMs) {
    try {
      const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      });
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
      if (page) return { version, page };
      lastError = 'no page target yet';
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(300);
  }
  throw new Error(`Edge did not expose a CDP page on port ${port}: ${lastError}`);
}
