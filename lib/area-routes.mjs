/**
 * Same-origin HTTP endpoints used by the Client map picker.
 * They only expose the pending map/range and accept a validated rectangle;
 * the Agent still gets a real user message from the browser after confirmation.
 */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function sessionIdOf(request) {
  return new URL(request.url).searchParams.get('sessionId') || '';
}

import fs from 'node:fs';import path from 'node:path';
export function registerAreaRoutes(webServer, workflow) {
  const disposers = [];
  disposers.push(webServer.register({ kind: 'exact', path: '/petitmaker-design/api/evidence-current', resource: async (request) => {
    try { const sid = new URL(request.url).searchParams.get('sessionId') || ''; if (!/^session-[a-zA-Z0-9-]{8,}$/.test(sid)) return json({ capture: null }, 400); const dataDir = workflow.dataDir || workflow.engine?.dataDir; if (!dataDir) return json({ capture: null }); const ledger = JSON.parse(fs.readFileSync(path.join(dataDir, 'preview-ledger.json'), 'utf8')); const c = [...(ledger.captures || [])].reverse().find((x) => x.sessionId === sid); if (!c || !c.shotPath || !fs.existsSync(c.shotPath)) return json({ capture: null }); return json({ capture: { saveHash: c.saveHash, capturedAt: c.capturedAt, width: c.width, height: c.height, hasRegion: !!(c.regionalShotPath && fs.existsSync(c.regionalShotPath)), hasAudit: !!(c.areaAuditPreviewPath && fs.existsSync(c.areaAuditPreviewPath)), hasOverview: true } }); } catch { return json({ capture: null }); }
  } }));
  disposers.push(webServer.register({ kind: 'exact', path: '/petitmaker-design/api/evidence-preview', resource: async (request) => {
    try { const url = new URL(request.url); const hash = String(url.searchParams.get('hash') || ''); const requestedKind = url.searchParams.get('kind'); const kind = ['audit','region'].includes(requestedKind) ? requestedKind : '3d'; if (!/^[a-f0-9]{12,64}$/.test(hash)) return json({ error: 'invalid evidence hash' }, 400);
      const dataDir = workflow.dataDir || workflow.engine?.dataDir; if (!dataDir) throw new Error('no data directory'); const ledger = JSON.parse(fs.readFileSync(path.join(dataDir, 'preview-ledger.json'), 'utf8')); let capture = [...(ledger.captures || [])].reverse().find((c) => (c.saveHash || '').startsWith(hash)); if (!capture) return json({ error: 'evidence not found' }, 404);
      const file = kind === 'audit' ? capture.areaAuditPreviewPath : (kind === 'region' ? capture.regionalShotPath : capture.shotPath); if (!file || !fs.existsSync(file)) return json({ error: 'evidence file missing' }, 404); const root = path.resolve(dataDir); const resolved = path.resolve(file); const rel = path.relative(root, resolved); if (rel.startsWith('..') || path.isAbsolute(rel)) return json({ error: 'evidence path rejected' }, 403);
      return new Response(fs.readFileSync(resolved), { status: 200, headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } });
    } catch { return json({ error: 'evidence unavailable' }, 404); }
  } }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/area-pending',
    resource: async (request) => {
      const sessionId = sessionIdOf(request);
      if (!sessionId) return json({ pending: null }, 400);
      const record = workflow.selections.pending(sessionId);
      if (!record) return json({ pending: null });
      return json({ pending: {
        id: record.id, name: record.name, width: record.width, height: record.height, fullArea: record.fullArea,
        tileSizes: record.tileSizes, createdAt: record.createdAt, purpose: record.purpose || null, projectId: record.projectId || null, allowedArea: record.allowedArea || null, lastModifiedArea: record.lastModifiedArea || null, originX: record.originX || 0, originY: record.originY || 0, sourceWidth: record.sourceWidth || record.width, sourceHeight: record.sourceHeight || record.height,
        area: record.area || null, tileSize: record.tileSize || null,
      } });
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/area-map',
    resource: async (request) => {
      const url = new URL(request.url);
      const sessionId = url.searchParams.get('sessionId') || '';
      const id = url.searchParams.get('id') || '';
      const record = workflow.selections.get(sessionId, id);
      if (!record) return json({ error: '选区请求不存在或已过期' }, 404);
      return json({ id: record.id, name: record.name, width: record.width, height: record.height, originX: record.originX || 0, originY: record.originY || 0, sourceWidth: record.sourceWidth || record.width, sourceHeight: record.sourceHeight || record.height, grid: record.grid, landmarks: record.landmarks, fullArea: record.fullArea, purpose: record.purpose || null, allowedArea: record.allowedArea || null, lastModifiedArea: record.lastModifiedArea || null });
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/petitmaker-design/api/area-choice',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405; res.setHeader('allow', 'POST'); res.end(); return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1_000_000) throw new Error('request too large');
      }
      let input;
      try { input = JSON.parse(body); } catch { res.statusCode = 400; res.end('invalid JSON'); return; }
      try {
        const record = workflow.selections.choose(input.sessionId, input.id, input);
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify({ ok: true, area: record.area, tileSize: record.tileSize }));
      } catch (error) {
        res.statusCode = 400;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify({ ok: false, error: String(error?.message || error) }));
      }
    },
  }));
  return () => { for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* unload best effort */ } } };
}
