/** Same-origin settings API for explicit plugin update checks/installs. */
import { PluginUpdateService } from './plugin-update.mjs';

function json(res, status, value) { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(value)); }
async function bodyOf(req) { let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 4096) throw new Error('request too large'); } return body ? JSON.parse(body) : {}; }

export function registerPluginUpdateRoutes(webServer, options) {
  const service = new PluginUpdateService(options);
  const dispose = webServer.register({ kind: 'exact', path: '/petitmaker-design/api/plugin-update', handler: async (req, res) => {
    try {
      if (req.method === 'GET') {
        const result = await service.checkLatestRelease();
        json(res, result.ok ? 200 : 502, result); return;
      }
      if (req.method !== 'POST') { res.setHeader('allow', 'GET, POST'); json(res, 405, { ok: false, error: 'method not allowed' }); return; }
      const input = await bodyOf(req);
      if (input?.action !== 'install' || input?.confirmed !== true) { json(res, 400, { ok: false, error: '安装更新需要你在设置页明确点击确认（confirmed:true）。' }); return; }
      const result = await service.installLatest();
      json(res, result.ok ? 200 : 400, result); return;
    } catch (err) { json(res, 500, { ok: false, code: err?.code || 'E_UPDATE_FAILED', message: `检查或安装更新失败：${String(err?.message || err).slice(0, 300)}` }); }
  } });
  return dispose;
}
