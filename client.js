window.__ModuleLoader__.load({
  id: '@local/petitmaker-design',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;

    const COLORS = {
      '~': '#70b8d9',
      ',': '#ecd79d',
      '.': '#a6d487',
      '1': '#94c57b',
      '2': '#7eac69',
      '3': '#979a6c',
      '4': '#ad9f82',
      '5': '#b9a98b',
      '6': '#c2b49a',
      '7': '#cbbda5',
      '8': '#d4c8b2',
      '9': '#ddd3c0',
      '#': '#6f8b7a',
    };

    function api(path) {
      return '/petitmaker-design/api/' + path;
    }

    function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

    async function postChoice(sessionId, id, area, tileSize) {
      const res = await fetch(api('area-choice'), {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, id, area, tileSize }),
      });
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (!res.ok || !body || !body.ok) throw new Error((body && body.error) || `选择范围失败（HTTP ${res.status}）`);
      return body;
    }

    async function sendSelectionMessage(ctx, sessionId, message) {
      let borrowing = null;
      let binding = ctx.sessions.binding(sessionId);
      if (!binding) {
        borrowing = ctx.sessions.retain(sessionId, { source: 'controllerOperation' });
        await borrowing.ready;
        binding = borrowing.binding;
      }
      try {
        const result = await binding.session.prompt([{ type: 'text', text: message }], 'queue');
        if (!result || result.ok !== true) throw new Error((result && result.error && result.error.message) || '发送选区消息失败');
      } finally {
        if (borrowing) borrowing.release();
      }
    }

    function drawMap(canvas, map, selection) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const w = map.width, ht = map.height, cell = 4;
      canvas.width = w * cell;
      canvas.height = ht * cell;
      for (let y = 0; y < ht; y++) {
        for (let x = 0; x < w; x++) {
          const ch = map.grid[y * w + x] || '.';
          ctx.fillStyle = COLORS[ch] || COLORS['.'];
          ctx.fillRect(x * cell, y * cell, cell, cell);
        }
      }
      for (const landmark of map.landmarks || []) {
        if (!Number.isFinite(Number(landmark.x)) || !Number.isFinite(Number(landmark.y))) continue;
        ctx.fillStyle = 'rgba(85, 68, 56, 0.82)';
        ctx.fillRect(
          Math.max(0, Number(landmark.x)) * cell,
          Math.max(0, Number(landmark.y)) * cell,
          Math.max(1, Math.max(1, Number(landmark.width) || 1) * cell),
          Math.max(1, Math.max(1, Number(landmark.height) || 1) * cell),
        );
      }
      const ox = map.originX || 0, oy = map.originY || 0;
      if (map.allowedArea) { const m = /^(\d+),(\d+)-(\d+),(\d+)$/.exec(map.allowedArea); if (m) { ctx.strokeStyle = 'rgba(40,160,90,.95)'; ctx.lineWidth = 3; ctx.strokeRect((Number(m[1])-ox)*cell+1.5,(Number(m[2])-oy)*cell+1.5,(Number(m[3])-Number(m[1])+1)*cell-3,(Number(m[4])-Number(m[2])+1)*cell-3); } }
      if (selection) {
        const sx = Math.min(selection.x1, selection.x2) - ox, sy = Math.min(selection.y1, selection.y2) - oy;
        const ex = Math.max(selection.x1, selection.x2) - ox, ey = Math.max(selection.y1, selection.y2) - oy;
        ctx.fillStyle = 'rgba(255, 235, 80, 0.22)';
        ctx.fillRect(sx * cell, sy * cell, (ex - sx + 1) * cell, (ey - sy + 1) * cell);
        ctx.strokeStyle = '#ffdf38';
        ctx.lineWidth = 4;
        ctx.strokeRect(sx * cell, sy * cell, (ex - sx + 1) * cell, (ey - sy + 1) * cell);
      }
    }

    function makeRangePicker(ctx) {
      return function RangePicker(props) {
        const sessionId = props.sessionId || (props.session && props.session.sessionId) || null;
        const [pending, setPending] = useState(null);
        const [map, setMap] = useState(null);
        const [selection, setSelection] = useState(null);
        const [tileSize, setTileSize] = useState(32);
        const [sending, setSending] = useState(false);
        const [error, setError] = useState(null);
        const [sentId, setSentId] = useState(null);
        const [collapsed, setCollapsed] = useState(false);
        const dragRef = useRef(null);
        const canvasRef = useRef(null);
        const mapRequestRef = useRef(null);

        useEffect(() => {
          if (!sessionId) return undefined;
          let stopped = false;
          let timer = null;
          async function poll() {
            if (stopped) return;
            try {
              const res = await fetch(api('area-pending?sessionId=' + encodeURIComponent(sessionId)), {
                credentials: 'same-origin', cache: 'no-store',
              });
              if (res.ok) {
                const data = await res.json();
                if (!stopped) setPending((prev) => { const next = data && data.pending ? data.pending : null; if ((!prev && !next) || (prev && next && prev.id === next.id && prev.area === next.area && prev.tileSize === next.tileSize && prev.name === next.name && prev.purpose === next.purpose)) return prev; return next; });
              }
            } catch { /* route may be unavailable before the Host half is mounted */ }
            if (!stopped) timer = setTimeout(poll, pending ? 1800 : 2600);
          }
          poll();
          return () => { stopped = true; if (timer) clearTimeout(timer); };
        }, [sessionId]);

        useEffect(() => {
          if (!pending || !sessionId) { setMap(null); return undefined; }
          if (pending.id === sentId) return undefined;
          if (map && map.id === pending.id) return undefined;
          let cancelled = false;
          fetch(api('area-map?sessionId=' + encodeURIComponent(sessionId) + '&id=' + encodeURIComponent(pending.id)), { credentials: 'same-origin', cache: 'no-store' })
            .then((res) => res.json())
            .then((data) => { if (!cancelled && data && data.id) setMap(data); })
            .catch((e) => { if (!cancelled) setError(String(e.message || e)); });
          setSelection(pending.area ? parseArea(pending.area) : null);
          const options = pending.tileSizes || [16, 24, 32, 48, 64];
          setTileSize(pending.tileSize && options.includes(pending.tileSize) ? pending.tileSize : (options.includes(32) ? 32 : options[0]));
          setSentId(null);
          return () => { cancelled = true; };
        }, [pending && pending.id, sessionId]);

        useEffect(() => {
          if (map && canvasRef.current) drawMap(canvasRef.current, map, selection);
        }, [map, selection]);

        function parseArea(value) {
          const m = /^(\d+),(\d+)-(\d+),(\d+)$/.exec(String(value));
          return m ? { x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) } : null;
        }

        function locate(event) {
          const canvas = canvasRef.current;
          if (!canvas || !map) return null;
          const rect = canvas.getBoundingClientRect();
          if (!rect.width || !rect.height) return null;
          const x = Math.max(0, Math.min(map.width - 1, Math.floor((event.clientX - rect.left) / rect.width * map.width)));
          const y = Math.max(0, Math.min(map.height - 1, Math.floor((event.clientY - rect.top) / rect.height * map.height)));
          return { x: x + (map.originX || 0), y: y + (map.originY || 0) };
        }

        function onDown(event) {
          if (sending) return;
          const p = locate(event);
          if (!p) return;
          event.preventDefault();
          if (event.currentTarget.setPointerCapture) { try { event.currentTarget.setPointerCapture(event.pointerId); } catch {} }
          dragRef.current = p;
          setError(null);
          setSelection({ x1: p.x, y1: p.y, x2: p.x, y2: p.y });
        }
        function onMove(event) {
          if (!dragRef.current) return;
          const p = locate(event);
          if (!p) return;
          event.preventDefault();
          setSelection({ x1: dragRef.current.x, y1: dragRef.current.y, x2: p.x, y2: p.y });
        }
        function onUp(event) {
          if (!dragRef.current) return;
          dragRef.current = null;
          if (event.currentTarget.releasePointerCapture) { try { event.currentTarget.releasePointerCapture(event.pointerId); } catch {} }
        }

        const visible = pending && pending.id !== sentId;
        if (!visible) return null;
        const rect = selection ? {
          x1: Math.min(selection.x1, selection.x2), y1: Math.min(selection.y1, selection.y2),
          x2: Math.max(selection.x1, selection.x2), y2: Math.max(selection.y1, selection.y2),
        } : null;
        const cols = rect ? Math.ceil((rect.x2 - rect.x1 + 1) / tileSize) : 0;
        const rows = rect ? Math.ceil((rect.y2 - rect.y1 + 1) / tileSize) : 0;
        const tiles = cols * rows;
        const areaText = rect ? `${rect.x1},${rect.y1}-${rect.x2},${rect.y2}` : '';

        async function confirm() {
          if (!rect || !sessionId || sending) return;
          setSending(true);
          setError(null);
          try {
            await postChoice(sessionId, pending.id, areaText, tileSize);
            const message = pending.purpose === 'revision'
              ? `【同项目修订选区已确认】purpose=revision，projectId=${pending.projectId}，selectionId=${pending.id}，修订范围：${areaText}。底图是当前修改后的地图；这是原任务的局部返工，不是新任务。请调用 pm_status({action:"revision_plan",projectId:"${pending.projectId}",selectionId:"${pending.id}"}) 获取要重做的tileIds；不要调用 pm_start_work，不要重新询问范围或让用户输入坐标。修订提交后仍须重走全部门禁、真实3D与用户验收。`
              : `【2D选区已确认】selectionId=${pending.id}。用户在可勾画的 2D 地图上确认了设计范围：${areaText}，分块尺寸上限：${tileSize}（约 ${tiles} 块；实际切线由插件按可布置区域自适应）。请调用 pm_start_work，并传入 selectionId=${pending.id} 以及之前已商定的底图来源、theme、style、extra；不要重新询问范围或让用户输入坐标。`;
            await sendSelectionMessage(ctx, sessionId, message);
            setSentId(pending.id);
          } catch (e) {
            setError(String(e.message || e));
          } finally {
            setSending(false);
          }
        }

        const buttonStyle = {
          border: '1px solid rgba(127,127,127,.45)', background: 'rgba(127,127,127,.10)',
          color: 'inherit', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontSize: 12,
        };
        const small = { fontSize: 12, opacity: 0.82 };
        return h('section', {
          'aria-label': 'PetitMaker 2D 设计范围选择',
          style: { margin: '0 auto 8px', maxWidth: 920, width: '100%', border: '1px solid rgba(127,127,127,.38)', borderRadius: 12, padding: 12, boxSizing: 'border-box' },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('strong', { style: { fontSize: 14 } }, pending.purpose === 'revision' ? `在 2D 地图上框选同项目修订范围 · ${pending.name}` : `在 2D 地图上框选设计范围 · ${pending.name}`),
            h('span', { style: small }, `${pending.width}×${pending.height} 格`),
            h('span', { style: { flex: '1 1 auto' } }),
            h('button', { type: 'button', style: buttonStyle, onClick: () => setCollapsed(!collapsed) }, collapsed ? '展开地图' : '收起地图'),
          ),
          collapsed ? null : h(React.Fragment, null,
              h('p', { style: { ...small, margin: '8px 0' } }, pending.purpose === 'revision' ? `当前仅显示合法修订范围及周围缓冲，绿色边框内可框选${pending.lastModifiedArea ? '；上次修改范围 ' + pending.lastModifiedArea : ''}。底图是当前修改后的地图。` : '在地图上按住并拖动，框出要设计的一块矩形；不需要输入坐标。选区会按下方单块上限估算块数，切线将在规划前按可布置区域自适应。'),
            map
              ? h('canvas', {
                ref: canvasRef, 'aria-label': '可拖动选择设计范围的 2D 地图',
                style: { display: 'block', width: '100%', maxWidth: 760, height: 'auto', margin: '0 auto', cursor: 'crosshair', touchAction: 'none', border: '1px solid rgba(127,127,127,.35)', borderRadius: 8, imageRendering: 'pixelated' },
                onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp,
              })
              : h('div', { style: { ...small, padding: '24px 0', textAlign: 'center' } }, '正在载入 2D 地图…'),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 } },
              h('button', { type: 'button', style: buttonStyle, onClick: () => setSelection(pending.allowedArea ? parseArea(pending.allowedArea) : { x1: 0, y1: 0, x2: pending.width - 1, y2: pending.height - 1 }) }, pending.purpose === 'revision' ? '全部合法修订范围' : '整张地图'),
              h('button', { type: 'button', style: buttonStyle, onClick: () => setSelection(null) }, '清除选区'),
              h('label', { style: { ...small, display: 'inline-flex', alignItems: 'center', gap: 4 } }, '单块上限 ',
                h('select', {
                  value: tileSize, disabled: sending || pending.purpose === 'revision', style: { ...buttonStyle, padding: '3px 5px' },
                  onChange: (e) => setTileSize(Number(e.target.value)),
              }, [16, 24, 32, 48, 64].map((size) => h('option', { key: size, value: size }, `${size} 格以内`))),
              ),
              h('span', { style: { flex: '1 1 auto' } }),
              h('button', {
                type: 'button', disabled: !rect || sending || !map,
                style: { ...buttonStyle, opacity: !rect || sending || !map ? 0.45 : 1, cursor: !rect || sending ? 'not-allowed' : 'pointer', fontWeight: 600 },
                onClick: confirm,
              }, sending ? '正在发送…' : '确认选区并继续'),
            ),
            rect ? h('div', { style: { ...small, marginTop: 6 } }, `已选 ${rect.x2 - rect.x1 + 1}×${rect.y2 - rect.y1 + 1} 格 → 将分成 ${cols}×${rows}=${tiles} 块（按可布置区域自适应切线，每块最大 ${tileSize}×${tileSize}）`) : h('div', { style: { ...small, marginTop: 6 } }, '尚未选择范围。'),
            error ? h('div', { role: 'alert', style: { fontSize: 12, color: '#c34040', marginTop: 6 } }, error) : null,
            h('div', { style: { ...small, marginTop: 6 } }, '图例：蓝色=海/水，沙黄=沙滩，绿色=草地，棕灰=地形或地标。选区仅用于确定设计范围，不会立即改动地图。'),
          ),
        );
      };
    }

    /** Host-rendered evidence gallery. The enlarged viewer is portaled to document.body so it covers the whole viewport, not just the constrained conversation dock. */
    function makeEvidenceGallery() {
      return function EvidenceGallery(props) {
        const sessionId = props.sessionId || (props.session && props.session.sessionId) || null;
        const [capture, setCapture] = useState(null);
        const [open, setOpen] = useState(true);
        const [view, setView] = useState('region');
        const [maximized, setMaximized] = useState(false);
        const overlayRef = useRef(null);
        useEffect(() => {
          if (!sessionId) { setCapture(null); return undefined; }
          let stopped = false; let timer = null;
          async function poll() {
            try { const r = await fetch(api('evidence-current?sessionId=' + encodeURIComponent(sessionId)), { credentials: 'same-origin', cache: 'no-store' }); if (r.ok) { const d = await r.json(); if (!stopped) { const next = d && d.capture ? d.capture : null; setCapture((prev) => { if ((!prev && !next) || (prev && next && prev.saveHash === next.saveHash && prev.capturedAt === next.capturedAt && prev.hasRegion === next.hasRegion && prev.hasAudit === next.hasAudit)) return prev; return next; }); } } } catch { /* plugin host may be absent */ }
            if (!stopped) timer = setTimeout(poll, 2200);
          }
          poll(); return () => { stopped = true; if (timer) clearTimeout(timer); };
        }, [sessionId]);
        useEffect(() => { if (!maximized) return undefined; const onKey = (e) => { if (e.key === 'Escape') { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else setMaximized(false); } }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [maximized]);
        if (!capture || !capture.saveHash) return null;
        const src = (kind) => api('evidence-preview?hash=' + encodeURIComponent(capture.saveHash) + '&kind=' + kind + '&v=' + encodeURIComponent(capture.capturedAt || ''));
        const shown = view === 'region' && !capture.hasRegion ? '3d' : (view === 'audit' && !capture.hasAudit ? '3d' : view);
        const panel = { margin: '0 auto 8px', maxWidth: 920, width: '100%', maxHeight: 'min(62vh, 520px)', overflow: 'hidden', display: 'flex', flexDirection: 'column', border: '1px solid rgba(90,150,110,.55)', borderRadius: 12, padding: 10, boxSizing: 'border-box', background: 'rgba(90,150,110,.06)' };
        const caption = { region: '设计区真实 3D 近景 · 优先看这里判断局部修改', '3d': '官方站点真实 3D 全岛总览', audit: '橙色选区边界审计 · 选区内改动，区外保留原底图' };
        const labels = { region: '近景', '3d': '全岛总览', audit: '边界审计' };
        const tabs = ['region', '3d', 'audit'].filter((k) => k === '3d' || (k === 'region' ? capture.hasRegion : capture.hasAudit));
        const tabStyle = (active) => ({ border: active ? '1px solid rgba(50,130,90,.9)' : '1px solid rgba(127,127,127,.4)', background: active ? 'rgba(90,150,110,.22)' : 'transparent', color: 'inherit', borderRadius: 7, padding: '4px 11px', cursor: 'pointer', fontSize: 12.5, fontWeight: active ? 650 : 500 });
        const close = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); setMaximized(false); };
        const modal = maximized ? h('div', { ref: overlayRef, role: 'dialog', 'aria-modal': true, 'aria-label': '全屏查看真实预览图', onClick: close, style: { position: 'fixed', inset: 0, width: '100vw', height: '100vh', zIndex: 2147483000, background: 'rgba(0,0,0,.94)', display: 'flex', flexDirection: 'column', padding: 14, boxSizing: 'border-box' } },
          h('div', { style: { flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, color: '#fff' } }, h('strong', { style: { fontSize: 15 } }, caption[shown]), h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            h('button', { type: 'button', onClick: (e) => { e.stopPropagation(); const el = overlayRef.current; if (el && el.requestFullscreen) el.requestFullscreen().catch(() => {}); }, style: { border: '1px solid rgba(255,255,255,.55)', borderRadius: 8, background: 'rgba(35,35,35,.92)', color: '#fff', padding: '6px 12px', cursor: 'pointer', fontSize: 13 } }, '浏览器原生全屏'),
            h('button', { type: 'button', autoFocus: true, 'aria-label': '关闭全屏预览', onClick: (e) => { e.stopPropagation(); close(); }, style: { border: '1px solid rgba(255,255,255,.7)', borderRadius: 8, background: 'rgba(25,25,25,.94)', color: '#fff', padding: '6px 14px', cursor: 'pointer', fontSize: 13 } }, '关闭全屏预览 ×'))),
          h('div', { style: { flex: '1 1 auto', minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 10 } }, h('img', { src: src(shown), alt: caption[shown], onClick: (e) => e.stopPropagation(), style: { display: 'block', width: 'auto', height: 'auto', maxWidth: '97vw', maxHeight: '88vh', objectFit: 'contain', borderRadius: 8 } }))) : null;
        const regular = h('section', { 'data-worker-evidence': true, 'aria-label': '谷地设计师真实预览图', style: panel },
          h('div', { style: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, h('strong', { style: { fontSize: 13.5 } }, '谷地设计师 · 真实预览图'), h('span', { style: { fontSize: 11, opacity: .75 } }, `候选 ${String(capture.saveHash).slice(0, 12)} · ${capture.capturedAt || ''}`), h('span', { style: { flex: '1 1 auto' } }), h('button', { type: 'button', onClick: () => setOpen(!open), style: { border: '1px solid rgba(127,127,127,.4)', borderRadius: 7, padding: '3px 9px', background: 'transparent', color: 'inherit', cursor: 'pointer' } }, open ? '收起预览图' : '展开预览图')),
          open ? h(React.Fragment, null,
            h('div', { role: 'tablist', 'aria-label': '选择预览图', style: { flex: '0 0 auto', display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' } }, tabs.map((k) => h('button', { key: k, type: 'button', role: 'tab', 'aria-selected': shown === k, onClick: () => setView(k), style: tabStyle(shown === k) }, labels[k]))),
            h('div', { style: { flex: '0 1 auto', minHeight: 0, overflow: 'hidden', textAlign: 'center', marginTop: 6 } }, h('button', { type: 'button', title: '点击全屏查看', 'aria-label': '全屏查看当前预览图', onClick: () => setMaximized(true), style: { display: 'inline-block', maxWidth: '100%', padding: 0, border: 'none', background: 'transparent', cursor: 'zoom-in', borderRadius: 8 } }, h('img', { src: src(shown), alt: caption[shown], style: { display: 'block', width: 'auto', maxWidth: '100%', height: 'auto', maxHeight: 'min(43vh, 385px)', objectFit: 'contain', margin: '0 auto', borderRadius: 8 } }))),
            h('div', { style: { flex: '0 0 auto', fontSize: 11.5, opacity: .78, marginTop: 5, textAlign: 'center' } }, `${caption[shown]} · 点击图片可全屏查看，也可用上方按钮切换。`)) : null);
        return h(React.Fragment, null, regular, modal ? createPortal(modal, document.body) : null);
      };
    }

    function makeReferenceSettings() {
      const palette = {
        border: '1px solid rgba(127,127,127,.32)',
        surface: 'rgba(127,127,127,.075)',
        muted: 'rgba(127,127,127,.92)',
        button: 'rgba(127,127,127,.14)',
        accent: '#4b9b79',
      };
      const buttonStyle = {
        border: palette.border, background: palette.button, color: 'inherit', borderRadius: 9,
        padding: '8px 16px', cursor: 'pointer', fontSize: 13, fontWeight: 600,
      };
      return function ReferenceSettings() {
        const [data, setData] = useState(null);
        const [form, setForm] = useState(null);
        const [loading, setLoading] = useState(true);
        const [saving, setSaving] = useState(false);
        const [notice, setNotice] = useState(null);
        const [error, setError] = useState(null);
        const [items, setItems] = useState([]);
        const [starterItems, setStarterItems] = useState([]);
        const [imagePreview, setImagePreview] = useState(null);
        const [autonomyLevel, setAutonomyLevel] = useState('guided');
        const [memoryLevel, setMemoryLevel] = useState('off');
        const [crossSessionLevel, setCrossSessionLevel] = useState('manual');
        const [profileAspectLevel, setProfileAspectLevel] = useState('off');
        const [candidateReviewLevel, setCandidateReviewLevel] = useState('off');
        const [fileLifecycleLevel, setFileLifecycleLevel] = useState('off');
        const [memorySaving, setMemorySaving] = useState(false);
        const [memoryNotice, setMemoryNotice] = useState(null);
        const [experienceBusy, setExperienceBusy] = useState(null);
        const [experienceNotice, setExperienceNotice] = useState(null);
        const [experienceDeleteConfirm, setExperienceDeleteConfirm] = useState(null);
        const [experienceDraftStatement, setExperienceDraftStatement] = useState('');
        const [experienceDraftScope, setExperienceDraftScope] = useState('');
        const [experienceCreating, setExperienceCreating] = useState(false);
        const [experienceEditingId, setExperienceEditingId] = useState(null);
        const [experienceEditStatement, setExperienceEditStatement] = useState('');
        const [experienceEditScope, setExperienceEditScope] = useState('');
        const [experienceSavingEdit, setExperienceSavingEdit] = useState(false);
        const [maintenance, setMaintenance] = useState(null);
        const [maintenanceBusy, setMaintenanceBusy] = useState(false);
        const [quarantine, setQuarantine] = useState([]);
        const [restoreBusy, setRestoreBusy] = useState(null);
        const [purgeTarget, setPurgeTarget] = useState(null);
        const [purgeDraft, setPurgeDraft] = useState('');
        const [pluginUpdate, setPluginUpdate] = useState(null);
        const [pluginUpdateNotice, setPluginUpdateNotice] = useState(null);
        const [pluginUpdateBusy, setPluginUpdateBusy] = useState(false);
        const [aspectDefs, setAspectDefs] = useState([]);
        const [aspectBusy, setAspectBusy] = useState(false);
        const [itemsLoading, setItemsLoading] = useState(false);
        const [manageError, setManageError] = useState(null);
        const [manageNotice, setManageNotice] = useState(null);
        const [editingId, setEditingId] = useState(null);
        const [editDraft, setEditDraft] = useState({ title: '', note: '', tags: '' });
        const [confirmingId, setConfirmingId] = useState(null);
        const [approvalId, setApprovalId] = useState(null);
        const [approvalDraft, setApprovalDraft] = useState({ mode: 'aspectOnly', aspects: {} });
        const [approvalSuggestions, setApprovalSuggestions] = useState([]);
        const [approvalSuggestionNote, setApprovalSuggestionNote] = useState('');
        const [approvalSuggestBusy, setApprovalSuggestBusy] = useState(false);
        const [feedbackReasonId, setFeedbackReasonId] = useState(null);
        const [moreId, setMoreId] = useState(null);
        const [cropId, setCropId] = useState(null);
        const [cropAspect, setCropAspect] = useState('');
        const [cropBox, setCropBox] = useState(null);
        const [cropNatural, setCropNatural] = useState(null);
        const [cropBusy, setCropBusy] = useState(false);
        const [cropError, setCropError] = useState(null);
        const cropDragRef = useRef(null);
        const [busyId, setBusyId] = useState(null);
        useEffect(() => { if (!imagePreview) return undefined; const close = (e) => { if (e.key === 'Escape') setImagePreview(null); }; window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close); }, [imagePreview]);
        const aspectOptions = [
          ['layout', '布局与分区'], ['palette', '配色与氛围'], ['planting', '植物搭配'], ['materials', '景石道路材质'],
          ['furnitureDensity', '家具种类与密度'], ['terrain', '地形与高差'], ['localFeature', '入口焦点局部'], ['buildQuality', '施工与预检质量'],
        ];

        async function loadItems() {
          setItemsLoading(true);
          setManageError(null);
          try {
            const response = await fetch(api('reference-items'), { credentials: 'same-origin', cache: 'no-store' });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || `读取参考库内容失败（HTTP ${response.status}）`);
            setItems(Array.isArray(body.items) ? body.items : []);
            setStarterItems(Array.isArray(body.starterItems) ? body.starterItems : []);
          } catch (err) {
            setManageError(String((err && err.message) || err));
            setItems([]);
            setStarterItems([]);
          } finally { setItemsLoading(false); }
        }

        async function readSettings(showSpinner = true) {
          if (showSpinner) setLoading(true);
          setError(null);
          try {
            const response = await fetch(api('reference-settings'), { credentials: 'same-origin', cache: 'no-store' });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!response.ok || !body || !body.settingsView) throw new Error((body && body.error) || `读取设置失败（HTTP ${response.status}）`);
            setData(body);
            setForm({ ...body.settingsView.settings });
            setAutonomyLevel(body.capabilities?.settings?.creationAutonomy || 'guided');
          setMemoryLevel(body.capabilities?.settings?.experienceMemory || 'off');
            setMaintenance(body.maintenance || null);
            setQuarantine(Array.isArray(body.quarantine) ? body.quarantine : []);
            setCrossSessionLevel(body.capabilities?.settings?.crossSessionTaskMemory || 'off');
            setProfileAspectLevel(body.capabilities?.settings?.profileAspectCompletion || 'off');
            setCandidateReviewLevel(body.capabilities?.settings?.candidateReview || 'off');
            setFileLifecycleLevel(body.capabilities?.settings?.fileLifecycle || 'off');
            if (body.library && body.library.enabled && body.library.initialized) await loadItems();
            else setItems([]);
            if (body.library && body.library.enabled && body.library.initialized) await loadAspectDefs();
            else setAspectDefs([]);
          } catch (err) {
            setError(String((err && err.message) || err));
          } finally {
            setLoading(false);
          }
        }

        useEffect(() => { readSettings(); }, []);

        async function loadAspectDefs() {
          try { const r = await fetch(api('reference-aspect-definitions'), { credentials: 'same-origin', cache: 'no-store' }); const b = await r.json().catch(() => null); if (r.ok && b?.ok) setAspectDefs(Array.isArray(b.definitions) ? b.definitions : []); } catch { /* settings page keeps working if vocabulary endpoint unavailable */ }
        }

        async function manageAspect(id, action, extra = {}) {
          if (aspectBusy) return; setAspectBusy(true); setNotice(null); setError(null);
          try {
            const r = await fetch(api('reference-aspect-definitions'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action, ...extra }) });
            const b = await r.json().catch(() => null);
            if (!r.ok || !b?.ok) throw new Error(b?.error || '词表操作失败');
            setAspectDefs(Array.isArray(b.definitions) ? b.definitions : []);
            setNotice('全局方面词表已更新：' + action + '。旧审批文本和历史没有改写。');
          } catch (err) {
            setError(String(err?.message || err));
          } finally { setAspectBusy(false); }
        }

        function alternateConfirmation(d, alias) {
          const norm = (v) => String(v || '').trim().toLowerCase();
          const stored = Array.isArray(d.alternateConfirmations) ? d.alternateConfirmations : [];
          const hit = stored.find((x) => x && norm(x.alias) === norm(alias));
          if (hit) return hit;
          const logs = (Array.isArray(d.changeLog) ? d.changeLog : []).filter((x) => x && x.action === 'addAlternate' && norm(x.to) === norm(alias));
          const last = logs[logs.length - 1];
          return last ? { alias, confirmedAt: last.at || null, actor: last.actor || 'user-confirmed', source: 'legacy-record' } : null;
        }
        function alternateSourceLabel(source) {
          if (source === 'conversation') return '对话中由你确认';
          if (source === 'settings') return '在设置页确认';
          return '来源未记录（旧数据）';
        }

        function change(key, value) {
          setNotice(null);
          setError(null);
          setForm((current) => {
            const next = { ...current, [key]: value };
            if (key === 'allowReferenceLibrary' && !value) next.autoUpdateReferenceLibrary = false;
            return next;
          });
        }

        async function quarantineSafeCaches() {
          if (maintenanceBusy) return; setMaintenanceBusy(true); setError(null);
          try { const response = await fetch(api('storage-quarantine'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'quarantine-safe', confirmed: true }) }); const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.error || '移入回收站失败'); setQuarantine(body.quarantine || []); setMaintenance(body.maintenance || null); setNotice(`已由你的确认将 ${body.moved} 个可重建缓存移入回收站，未永久删除；可在下方校验并恢复。`); } catch (err) { setError(String(err?.message || err)); } finally { setMaintenanceBusy(false); }
        }
        async function purgeQuarantined(batchId, typed) {
          if (restoreBusy) return; const ageMs = Date.now() - Date.parse((quarantine.find((q) => q.batchId === batchId) || {}).createdAt || '');
          if (fileLifecycleLevel !== 'manual') { setError('本地文件维护能力已关闭；不能永久删除，已有回收站仍可校验恢复。'); return; }
          if (!(ageMs >= 30 * 86400000)) { setError('冷却期尚未满30天，不能永久删除。'); return; }
          if (typed !== batchId) { setNotice('批次ID不一致，已取消，未删除任何文件。'); return; }
          setRestoreBusy('purge:' + batchId); setError(null);
          try {
            const response = await fetch(api('storage-quarantine'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'purge', batchId, confirmBatchId: batchId, confirmed: true }) });
            const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.error || '永久删除失败');
            setQuarantine(Array.isArray(body.quarantine) ? body.quarantine : []); setPurgeTarget(null); setPurgeDraft('');
            setNotice(`已永久删除该回收站批次的 ${body.purgedFiles ?? 0} 个文件，释放 ${((body.purgedBytes || 0) / 1048576).toFixed(2)} MB。未触碰其他批次或受保护数据。`);
          } catch (err) { setError(String(err?.message || err)); }
          finally { setRestoreBusy(null); }
        }
        async function restoreQuarantined(batchId) {
          if (restoreBusy) return; setRestoreBusy(batchId); setError(null);
          try { const response = await fetch(api('storage-quarantine'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore', batchId }) }); const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.error || '恢复失败'); setQuarantine(body.quarantine || []); setNotice(`已校验并恢复 ${body.restored?.length || 0} 个文件；未覆盖任何现有文件。`); } catch (err) { setError(String(err?.message || err)); } finally { setRestoreBusy(null); }
        }
        async function acknowledgeMaintenance() {
          if (maintenanceBusy) return; setMaintenanceBusy(true);
          try { const response = await fetch(api('storage-maintenance'), { method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shown: true }) }); const body = await response.json().catch(() => null); if (!response.ok || !body?.acknowledged) throw new Error(body?.error || '记录维护提醒失败'); setMaintenance(body.maintenance); setNotice('已记录本次维护提醒。没有移动或删除任何文件。'); } catch (err) { setError(String(err?.message || err)); } finally { setMaintenanceBusy(false); }
        }
        async function save() {
          if (!form || saving) return;
          setSaving(true); setNotice(null); setError(null);
          try {
            const response = await fetch(api('reference-settings'), {
              method: 'PUT', credentials: 'same-origin', cache: 'no-store',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(form),
            });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!response.ok || !body || body.saved !== true) throw new Error((body && body.error) || `保存失败（HTTP ${response.status}）`);
            setData(body);
            setForm({ ...body.settingsView.settings });
            if (body.library && body.library.enabled && body.library.initialized) await loadItems();
            else setItems([]);
            setNotice('已保存。开关对下一次工具调用或下次读取立即生效，无需刷新页面。');
          } catch (err) {
            setError(String((err && err.message) || err));
          } finally {
            setSaving(false);
          }
        }
        async function saveCapabilitySetting(field, level, previous, setter, notice, options = {}) {
          if (memorySaving) return;
          if (field === 'creationAutonomy' && level === 'delegated' && !window.confirm('委托完成（实验性）：模型会自行选择底图/范围并推进到成品，可能调用更多生成/视觉工具、更耗时；仍不会自动保存，也不会自动允许地形变更。确定选择此档吗？')) return;
          setter(level); setMemorySaving(true); setMemoryNotice(null);
          try {
            const payload = { creationAutonomy: autonomyLevel, experienceMemory: memoryLevel, crossSessionTaskMemory: crossSessionLevel, profileAspectCompletion: profileAspectLevel, candidateReview: candidateReviewLevel, fileLifecycle: fileLifecycleLevel }; payload[field] = level;
            const response = await fetch(api('capability-settings'), { method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
            const body = await response.json().catch(() => null); if (!response.ok || !body?.saved) throw new Error(body?.error || `保存失败（HTTP ${response.status}）`);
            setData((current) => current ? { ...current, capabilities: body.capabilities } : current); setMemoryNotice(typeof notice === 'function' ? notice(level) : notice);
            if (options.after) await options.after();
          } catch (err) { setter(previous); setMemoryNotice(String(err?.message || err)); }
          finally { setMemorySaving(false); }
        }
        async function saveAutonomyLevel(level) { return saveCapabilitySetting('creationAutonomy', level, autonomyLevel, setAutonomyLevel, (l) => l === 'guided' ? '已保存为按步骤协作（默认）。你仍掌握底图、地形许可、范围、方案确认、验收与保存。' : l === 'assisted' ? '已保存为给我推荐。模型可建议底图/范围/地形，但必须你确认才开工。' : '已保存为委托完成（实验性）。后续任务需你明确允许才按此档执行；不会自动保存。'); }
        async function saveCrossSessionLevel(level) { return saveCapabilitySetting('crossSessionTaskMemory', level, crossSessionLevel, setCrossSessionLevel, '已保存。跨会话交接只读按需派生，不自动切换项目。'); }
        async function saveMemoryLevel(level) { return saveCapabilitySetting('experienceMemory', level, memoryLevel, setMemoryLevel, '已保存。经验记忆独立于参考库；关闭不删除已有卡片。'); }
        function applyExperienceResult(body) { setData((current) => current ? { ...current, experience: body.experience, ...(body.capabilities ? { capabilities: body.capabilities } : {}) } : current); }
        async function actExperience(id, action) {
          if (experienceBusy) return;
          setExperienceBusy(id); setExperienceNotice(null);
          try {
            const response = await fetch(api('experience-cards'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action, ...(action === 'delete' ? { confirmed: true } : {}) }) });
            const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.error || `操作失败（HTTP ${response.status}）`);
            applyExperienceResult(body);
            if (action === 'delete') { setExperienceDeleteConfirm(null); setExperienceNotice('已永久删除这张已停用的设计心得，不能恢复。'); }
            else if (action === 'confirm') setExperienceNotice('已确认生效。以后相关设计任务中，这张设计心得才可能被参考。');
            else if (action === 'disable') setExperienceNotice('已停用。这张卡不会提供给模型，之后可再次确认或永久删除。');
            else setExperienceNotice('已记录变更。');
          } catch (err) { setExperienceNotice(String(err?.message || err)); }
          finally { setExperienceBusy(null); }
        }
        async function createExperienceCandidate() {
          if (experienceCreating) return; setExperienceCreating(true); setExperienceNotice(null);
          try {
            const response = await fetch(api('experience-cards'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'propose', statement: experienceDraftStatement, scope: experienceDraftScope }) });
            const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.error || `保存失败（HTTP ${response.status}）`);
            applyExperienceResult(body); setExperienceDraftStatement(''); setExperienceDraftScope('');
            setExperienceNotice(body.duplicate === true ? '已有相同或相近的候选，已保留原来的卡片；未自动生效。' : '已保存为候选卡，但还没有生效。请在下方核对后点“确认生效”。');
          } catch (err) { setExperienceNotice(String(err?.message || err)); }
          finally { setExperienceCreating(false); }
        }
        function beginExperienceEdit(card) { setExperienceEditingId(card.id); setExperienceEditStatement(card.statement || ''); setExperienceEditScope(card.scope || ''); setExperienceNotice(null); }
        function cancelExperienceEdit() { setExperienceEditingId(null); setExperienceEditStatement(''); setExperienceEditScope(''); }
        async function saveExperienceEdit(id) {
          if (experienceSavingEdit) return; setExperienceSavingEdit(true); setExperienceNotice(null);
          try {
            const response = await fetch(api('experience-cards'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'edit', id, statement: experienceEditStatement, scope: experienceEditScope }) });
            const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.error || `保存失败（HTTP ${response.status}）`);
            applyExperienceResult(body); cancelExperienceEdit(); setExperienceNotice('修改已保存为候选；仍需你点“确认生效”后才会用于以后设计。');
          } catch (err) { setExperienceNotice(String(err?.message || err)); }
          finally { setExperienceSavingEdit(false); }
        }
        async function saveProfileAspectLevel(level) { return saveCapabilitySetting('profileAspectCompletion', level, profileAspectLevel, setProfileAspectLevel, '已保存。关闭只停止后续画像/观察草稿/自定义方面/补完操作，不删除已有数据，也不影响基础方面审批。'); }
        async function saveCandidateReviewLevel(level) { return saveCapabilitySetting('candidateReview', level, candidateReviewLevel, setCandidateReviewLevel, '已保存。候选审阅关闭时不会把隐藏/未认可素材作为候选发给模型；开启后也仅在你明确要求或同意时最多看3条候选。'); }
        async function saveFileLifecycleLevel(level) { return saveCapabilitySetting('fileLifecycle', level, fileLifecycleLevel, setFileLifecycleLevel, '已保存。关闭时停止新维护扫描/移入回收站/永久删除，已有回收站仍可校验恢复；开启也只在你明确点击确认后才执行，不自动清理。', { after: () => readSettings(false) }); }

        async function checkPluginUpdate() {
          if (pluginUpdateBusy) return; setPluginUpdateBusy(true); setPluginUpdateNotice(null);
          try {
            const response = await fetch(api('plugin-update'), { credentials: 'same-origin', cache: 'no-store' }); const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.message || body?.error || '检查更新失败');
            setPluginUpdate(body);
            setPluginUpdateNotice(body.latestVersion ? (body.updateAvailable ? `发现新版本 ${body.latestVersion}（当前 ${body.currentVersion}）。` : `当前已是最新版本 ${body.currentVersion}。`) : (body.message || '暂时没有可更新版本。'));
          } catch (err) { setPluginUpdateNotice(`无法检查更新：${String(err?.message || err)}`); }
          finally { setPluginUpdateBusy(false); }
        }
        async function installPluginUpdate() {
          if (pluginUpdateBusy || !pluginUpdate?.updateAvailable) return; setPluginUpdateBusy(true); setPluginUpdateNotice(null);
          try {
            const response = await fetch(api('plugin-update'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'install', confirmed: true }) }); const body = await response.json().catch(() => null); if (!response.ok || !body?.ok) throw new Error(body?.message || body?.error || '更新失败');
            setPluginUpdate((prev) => prev ? { ...prev, updateAvailable: false, currentVersion: body.version || prev.latestVersion } : prev); setPluginUpdateNotice(body.message || `已安装 ${body.version}；请重启 DSH 生效。`);
          } catch (err) { setPluginUpdateNotice(`更新未完成：${String(err?.message || err)}。请检查插件管理结果，或手动下载 Release。`); }
          finally { setPluginUpdateBusy(false); }
        }
        async function mutateItem(id, path, payload, message) {
          setBusyId(id); setManageError(null); setManageNotice(null);
          try {
            const response = await fetch(api(path), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || `操作失败（HTTP ${response.status}）`);
            setEditingId(null); setConfirmingId(null);
            setManageNotice(message);
            await loadItems();
            return true;
          } catch (err) { setManageError(String((err && err.message) || err)); return false; }
          finally { setBusyId(null); }
        }

        async function saveEdit(item) {
          const tags = editDraft.tags.split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean);
          const ok = await mutateItem(item.id, 'reference-update', { id: item.id, title: editDraft.title, note: editDraft.note, tags }, '已保存你的标题、备注与标签修改。');
          if (ok) await readSettings(false);
        }

        async function toggleHidden(item) {
          const hidden = !item.hidden;
          await mutateItem(item.id, 'reference-update', { id: item.id, hidden }, hidden ? '已隐藏：保留本地副本，但后续检索不再返回它。' : '已恢复：后续检索可再次返回此参考。');
        }

        async function enableReference(item) {
          if (item.hidden && item.approvals) {
            const saved = item.approvals;
            await mutateItem(item.id, 'reference-approval', { id: item.id, mode: saved.mode, aspects: saved.aspects || {} }, '已按之前保存的参考范围审批重新显示；不会把只借鉴的方面自动改成整体。');
          } else await toggleHidden(item);
        }

        async function toggleFeedback(item, verdict, reason) {
          if (verdict === 'not_helpful' && !reason) {
            if (item.feedback === 'not_helpful') { setFeedbackReasonId(null); await mutateItem(item.id, 'reference-feedback', { id: item.id, verdict: 'clear' }, '已清除反馈：排序权重恢复普通。'); return; }
            setFeedbackReasonId(feedbackReasonId === item.id ? null : item.id); setManageError(null); setManageNotice(null); return;
          }
          const next = reason ? 'not_helpful' : (item.feedback === verdict ? 'clear' : verdict);
          const message = reason === 'irrelevant' ? '已记录：这次不相关，只写入本地历史，不改变该参考的全局权重，也不删除或隐藏它。'
            : reason === 'taskConstraint' ? '已记录：本次项目约束，只写入本地历史，不降低该参考在以后其他任务中的权重。'
            : reason === 'personalPreference' ? '已记录长期偏好：以后同等相关的检索会降低排序，但不会删除或永久禁用。'
            : next === 'helpful' ? '已标记有帮助：以后同等相关的检索会优先考虑它。'
            : next === 'not_helpful' ? '已标记不合适：以后同等相关的检索会降低它的排序，但不会删除或永久禁用。' : '已清除反馈：排序权重恢复普通。';
          const ok = await mutateItem(item.id, 'reference-feedback', { id: item.id, verdict: next, ...(reason ? { reason } : {}) }, message);
          if (ok) setFeedbackReasonId(null);
        }

        function openApproval(item) {
          setEditingId(null); setConfirmingId(null); setManageNotice(null); setManageError(null);
          const old = item.approvals || { mode: 'aspectOnly', aspects: {} };
          setApprovalDraft({ mode: old.mode || 'aspectOnly', aspects: Object.fromEntries(Object.entries(old.aspects || {}).map(([k, v]) => [k, { approval: v.approval || 'neutral', statement: v.statement || '', ...(v.label ? { label: v.label } : {}), ...(v.definition ? { definition: v.definition } : {}) }])) });
          setApprovalSuggestions([]); setApprovalSuggestionNote(''); setApprovalSuggestBusy(true);
          fetch(api('reference-suggestions?id=' + encodeURIComponent(item.id)), { credentials: 'same-origin', cache: 'no-store' }).then(async (r) => { const b = await r.json(); if (!r.ok || !b.ok) throw new Error((b && b.error) || '读取候选失败'); setApprovalSuggestions(Array.isArray(b.aspects) ? b.aspects : []); setApprovalSuggestionNote(b.note || ''); }).catch((err) => setApprovalSuggestionNote('自动候选暂不可用：' + String((err && err.message) || err))).finally(() => setApprovalSuggestBusy(false));
          setApprovalId(approvalId === item.id ? null : item.id);
        }

        function approvalOptionsFor(item) {
          const allowed = item.referenceProfile?.allowedPurposes;
          const builtin = new Set(aspectOptions.map(([key]) => key));
          const existing = { ...(item.approvals?.aspects || {}), ...(approvalDraft.aspects || {}) };
          const custom = Object.entries(existing).filter(([key]) => !builtin.has(key)).map(([key, value]) => [key, value?.label || key]);
          const builtins = aspectOptions.filter(([key]) => !allowed || allowed.includes(key) || approvalDraft.aspects?.[key]);
          return [...new Map([...builtins, ...custom]).entries()];
        }

        function positiveAspectKeys(item) { return Object.entries(item.approvals?.aspects || {}).filter(([, v]) => v.approval === 'positive' && v.statement).map(([k]) => k); }
        function toggleCrop(item) {
          if (cropId === item.id) { setCropId(null); setCropBox(null); cropDragRef.current = null; setCropError(null); return; }
          const keys = positiveAspectKeys(item); setCropId(item.id); setCropAspect(keys[0] || ''); setCropBox(null); setCropNatural(null); setCropError(keys.length ? null : '请先保存至少一个带短句的正向方面，再框选只对应这个方面的局部。'); cropDragRef.current = null;
        }
        function cropPoint(e, natural) { const rect = e.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(natural.width, Math.round((e.clientX - rect.left) / rect.width * natural.width))), y: Math.max(0, Math.min(natural.height, Math.round((e.clientY - rect.top) / rect.height * natural.height))) }; }
        function cropDown(e) {
          if (!cropNatural || !cropAspect || e.button !== 0) return; const p = cropPoint(e, cropNatural); cropDragRef.current = { ...p }; setCropBox({ x1: p.x, y1: p.y, x2: p.x, y2: p.y }); setCropError(null); e.preventDefault();
        }
        function cropMove(e) { if (!cropDragRef.current || !cropNatural) return; const p = cropPoint(e, cropNatural), a = cropDragRef.current; setCropBox({ x1: Math.min(a.x, p.x), y1: Math.min(a.y, p.y), x2: Math.max(a.x, p.x), y2: Math.max(a.y, p.y) }); }
        function cropUp() { cropDragRef.current = null; }
        async function saveCrop(item) {
          if (!cropBox || !cropAspect) return; setCropBusy(true); setCropError(null);
          try {
            const response = await fetch(api('reference-crop'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: item.id, aspect: cropAspect, ...cropBox }) });
            let body = null; try { body = await response.json(); } catch { body = null; }
            if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || `裁剪保存失败（HTTP ${response.status}）`);
            setManageNotice(`已保存「${(aspectOptions.find(([k]) => k === cropAspect) || [])[1] || cropAspect}」获批局部（${body.asset.width}×${body.asset.height}）。只有明确请求该方面时才附这张图，原图未改。`); setCropId(null); setCropBox(null); await loadItems();
          } catch (err) { setCropError(String((err && err.message) || err)); } finally { setCropBusy(false); }
        }

        async function saveApproval(item) {
          const aspects = {};
          for (const [key, v] of Object.entries(approvalDraft.aspects || {})) {
            if (!v || v.approval === 'neutral') continue;
            aspects[key] = { approval: v.approval, ...(v.label ? { label: v.label } : {}), ...(v.definition ? { definition: v.definition } : {}), ...(v.statement && v.statement.trim() ? { statement: v.statement.trim() } : {}) };
          }
          if (approvalDraft.mode === 'aspectOnly' && !Object.values(aspects).some((v) => v.approval === 'positive' && v.statement)) { setManageError('只借鉴部分至少需要保存一条带短句的正向方面。'); return; }
          if (approvalDraft.mode === 'quarantine') { const ok = await mutateItem(item.id, 'reference-approval', { id: item.id, mode: 'quarantine', aspects: {} }, '已标为不进入正面检索：管理页仍保留，普通 pm_reference_find 不会返回它。'); if (ok) setApprovalId(null); return; }
          const message = approvalDraft.mode === 'overall' ? '已设为整体可借鉴：后续检索可按普通参考返回核心卡与附图。' : '已保存方面审批：正向检索只返回你明确认可的正向短句，且不发送作品原图或未认可的方面。';
          const ok = await mutateItem(item.id, 'reference-approval', { id: item.id, mode: approvalDraft.mode, aspects }, message);
          if (ok) { setApprovalId(null); await readSettings(false); }
        }

        async function deleteConfirmed(item) {
          const ok = await mutateItem(item.id, 'reference-delete', { id: item.id, confirmId: item.id }, '已从参考库删除该副本。原设计项目、地图库和最终证据不受影响。');
          if (ok) await readSettings(false);
        }

        function manageButton(label, onClick, item, danger = false, disabled = false) {
          return h('button', {
            type: 'button', onClick, disabled: disabled || busyId === item.id,
            style: { ...buttonStyle, padding: '5px 10px', fontSize: 12, fontWeight: 500, ...(danger ? { color: '#b93f3f', borderColor: 'rgba(190,70,70,.45)', background: 'rgba(190,70,70,.08)' } : {}), opacity: disabled || busyId === item.id ? 0.5 : 1 },
          }, busyId === item.id ? '处理中…' : label);
        }

        function renderManagement() {
          const mText = { fontSize: 12, lineHeight: 1.6, color: 'inherit', opacity: 0.78 };
          const inputStyle = { width: '100%', boxSizing: 'border-box', border: palette.border, borderRadius: 7, background: 'rgba(127,127,127,.08)', color: 'inherit', padding: '7px 9px', fontSize: 12.5, fontFamily: 'inherit' };
          const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
          const fmtDate = (v) => { if (!v) return '未记录'; const d = new Date(v); return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN', { hour12: false }); };
          return h('div', { style: { ...card, marginTop: 12 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('div', { style: { fontSize: 13.5, fontWeight: 650 } }, `参考库内容（${items.length}）`),
              h('span', { style: { flex: '1 1 auto' } }),
              h('button', { type: 'button', onClick: loadItems, disabled: itemsLoading || !!busyId, style: { ...buttonStyle, padding: '5px 10px', fontSize: 12, fontWeight: 500, opacity: itemsLoading ? 0.55 : 1 } }, itemsLoading ? '读取中…' : '刷新内容')),
            h('div', { style: { ...mText, margin: '5px 0 10px' } }, '新参考默认隐藏。普通使用只需点“用于参考”；作品会被保存在本地，删除也只删库副本，不动原项目或原文件。通常不用逐项设置：你在对话里说明“布局好但家具太密，不要照搬”等，模型会自动保存为只借鉴认可方面。需要手动调整时再点“更多操作”，里面提供方面审批、取色、反馈和删除。'),
            manageNotice ? h('div', { role: 'status', style: { border: '1px solid rgba(75,155,121,.4)', background: 'rgba(75,155,121,.09)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 9 } }, manageNotice) : null,
            manageError ? h('div', { role: 'alert', style: { border: '1px solid rgba(210,80,80,.4)', background: 'rgba(210,80,80,.09)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 9 } }, manageError) : null,
            itemsLoading && !items.length ? h('div', { style: mText }, '正在读取本地参考…') : null,
            !itemsLoading && !items.length && !manageError ? h('div', { style: { ...mText, padding: '10px 0' } }, '还没有参考。可以通过 pm_add_reference 显式加入素材；开启自动更新并在成图被接受后，新参考会默认隐藏保存在这里，等你在本页逐条恢复后才参与检索。') : null,
            h('div', { style: { display: 'grid', gap: 10 } },
              items.map((item) => {
                const editing = editingId === item.id;
                const approving = approvalId === item.id;
                const confirming = confirmingId === item.id;
                const isWork = item.kind === 'works';
                const imageUrl = api('reference-image?id=' + encodeURIComponent(item.id));
                return h('article', { key: item.id, 'data-reference-id': item.id, 'aria-label': (isWork ? '已验收作品 ' : '用户参考 ') + item.title, style: { border: palette.border, borderRadius: 10, padding: 12, background: item.hidden ? 'rgba(127,127,127,.035)' : 'rgba(127,127,127,.055)', opacity: item.hidden ? 0.72 : 1 } },
                  h('div', { style: { display: 'flex', gap: 12, alignItems: 'flex-start' } },
                    h('img', { src: imageUrl, alt: item.title, title: '点击查看大图', loading: 'lazy', onClick: () => setImagePreview({ src: imageUrl, title: item.title, detail: `${item.kindLabel || ''} · ${item.attribution || '本地参考副本'} · 点击背景或按 Esc 关闭` }), style: { width: 108, height: 72, objectFit: 'cover', objectPosition: 'center', borderRadius: 7, border: palette.border, background: 'rgba(127,127,127,.1)', flex: '0 0 auto', cursor: 'zoom-in' } }),
                    h('div', { style: { minWidth: 0, flex: '1 1 auto' } },
                      h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: 11, fontWeight: 650, borderRadius: 999, padding: '2px 8px', background: isWork ? 'rgba(75,155,121,.16)' : 'rgba(86,134,190,.16)' } }, item.kindLabel || (isWork ? '已验收作品' : '用户提供的素材')),
                        item.hidden ? h('span', { style: { fontSize: 11, borderRadius: 999, padding: '2px 8px', background: 'rgba(127,127,127,.18)' } }, '已隐藏') : null,
                        h('strong', { style: { fontSize: 13.5, wordBreak: 'break-word' } }, item.title)),
                      h('div', { style: { ...mText, marginTop: 3, wordBreak: 'break-word' } }, isWork ? `主题：${item.theme || '未记录'} · 风格：${item.style || '未记录'}` : `原始文件：${item.originalTitle || '未记录'}`),
                      h('div', { style: { ...mText, fontSize: 11.5, wordBreak: 'break-word' } }, `${fmtDate(isWork ? item.acceptedAt : item.addedAt)} · ${fmtBytes(item.bytes)} · ${item.fileCount} 个文件 · ${item.id}`),
                      item.referenceProfile ? h('div', { style: { ...mText, fontSize: 11.5, marginTop: 3 } }, `画像：${item.referenceProfile.domain} · ${item.referenceProfile.view} · ${item.referenceProfile.spatialTransfer}${item.referenceProfile.confidence ? ' · 置信 ' + item.referenceProfile.confidence : ''}；可借：${(item.referenceProfile.allowedPurposes || []).join('、') || '未指定'}。${item.referenceProfile.usageBoundary || ''}`) : null,
                      item.modelObservation ? h('div', { role: 'note', style: { ...mText, fontSize: 11.5, marginTop: 3, padding: '5px 7px', borderRadius: 6, background: 'rgba(210,150,60,.1)' } }, `模型观察草稿（未认可，不进入检索或方面审批）：${(item.modelObservation.claims || []).join('；')} · 置信 ${item.modelObservation.confidence}`) : null,
                      (item.usedReferences && item.usedReferences.length) ? h('div', { style: { ...mText, fontSize: 11.5 } }, `登记采用：${item.usedReferences.map((r) => r.title || r.id).join('、')}`) : null,
                      (item.usedByWorkIds && item.usedByWorkIds.length) ? h('div', { style: { ...mText, fontSize: 11.5 } }, `被 ${item.usedByWorkIds.length} 件归档作品登记采用`) : null)),
                  !editing ? h('div', { style: { marginTop: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12.5, lineHeight: 1.7 } }, isWork ? item.referenceCard : (item.note || '（无备注）')) : null,
                  !editing && item.tags && item.tags.length ? h('div', { style: { marginTop: 7, display: 'flex', gap: 5, flexWrap: 'wrap' } }, item.tags.map((tag) => h('span', { key: tag, style: { fontSize: 11.5, border: palette.border, borderRadius: 999, padding: '1px 8px', opacity: 0.82 } }, '#' + tag))) : null,
                  editing ? h('div', { style: { marginTop: 10, display: 'grid', gap: 8 } },
                    h('label', { style: { ...mText, fontWeight: 600 } }, '标题', h('input', { type: 'text', value: editDraft.title, maxLength: 120, disabled: busyId === item.id, 'aria-label': '编辑标题', onChange: (e) => setEditDraft((d) => ({ ...d, title: e.target.value })), style: { ...inputStyle, marginTop: 3 } })),
                    h('label', { style: { ...mText, fontWeight: 600 } }, '备注（最多1000字符）', h('textarea', { value: editDraft.note, maxLength: 1000, rows: 3, disabled: busyId === item.id, 'aria-label': '编辑备注', onChange: (e) => setEditDraft((d) => ({ ...d, note: e.target.value })), style: { ...inputStyle, marginTop: 3, resize: 'vertical' } })),
                    h('label', { style: { ...mText, fontWeight: 600 } }, '标签（逗号或顿号分隔，最多12个）', h('input', { type: 'text', value: editDraft.tags, disabled: busyId === item.id, 'aria-label': '编辑标签', placeholder: '例如：自然、留白、暖棕', onChange: (e) => setEditDraft((d) => ({ ...d, tags: e.target.value })), style: { ...inputStyle, marginTop: 3 } })),
                    h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap' } }, manageButton('保存修改', () => saveEdit(item), item), manageButton('取消编辑', () => { setEditingId(null); setManageError(null); }, item))) : null,
                  feedbackReasonId === item.id && !editing && !approving ? h('div', { role: 'group', 'aria-label': '不合适的原因', style: { marginTop: 9, border: palette.border, borderRadius: 8, padding: 10, display: 'grid', gap: 7 } },
                    h('div', { style: { ...mText, fontWeight: 650, color: 'inherit' } }, '这份参考为什么“不合适”？'),
                    h('div', { style: { ...mText, fontSize: 11.5 } }, '不是所有不合适都该降低作品以后的权重。“本次无关／项目约束”只记本地历史；只有明确“以后都少用”才作为长期软偏好。若只是某个方面不好，去方面审批只保留认可的方面，避免整件埋没。'),
                    h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap' } },
                      manageButton('与本次需求无关（不改权重）', () => toggleFeedback(item, 'not_helpful', 'irrelevant'), item),
                      manageButton('本次项目约束（不改权重）', () => toggleFeedback(item, 'not_helpful', 'taskConstraint'), item),
                      manageButton('以后都少用（长期偏好）', () => toggleFeedback(item, 'not_helpful', 'personalPreference'), item),
                      manageButton('某方面有问题 → 去方面审批', () => { setFeedbackReasonId(null); openApproval(item); }, item),
                      manageButton('取消', () => setFeedbackReasonId(null), item))) : null,
                  cropId === item.id && !editing && !approving ? h('div', { 'data-reference-crop': item.id, style: { marginTop: 9, border: palette.border, borderRadius: 8, padding: 10, display: 'grid', gap: 7 } },
                    h('div', { style: { ...mText, fontWeight: 650, color: 'inherit' } }, '框选局部（高级：只把这一块用于明确方面的参考）'),
                    h('div', { style: { ...mText, fontSize: 11.5 } }, '先在“方面审批”保存正向短句，再在这里选择该方面，按住鼠标拖动框出干净局部，最后点保存。只保存并附这张裁剪派生图；原图和未框选区域不改变。若框里仍包含不好的家具/颜色，请缩小框或退回纯文字。'),
                    positiveAspectKeys(item).length ? h('label', { style: { ...mText, fontWeight: 600 } }, '这张局部只证明哪个正向方面？',
                      h('select', { 'aria-label': '裁剪所属方面', value: cropAspect, disabled: cropBusy, onChange: (e) => setCropAspect(e.target.value), style: { ...buttonStyle, marginLeft: 7, padding: '4px 7px', fontSize: 11.5 } }, positiveAspectKeys(item).map((k) => h('option', { key: k, value: k }, (aspectOptions.find(([x]) => x === k) || [])[1] || k)))) : null,
                    h('div', { style: { position: 'relative', display: 'inline-block', maxWidth: '100%', cursor: cropAspect ? 'crosshair' : 'not-allowed', userSelect: 'none', touchAction: 'none' }, onMouseDown: cropDown, onMouseMove: cropMove, onMouseUp: cropUp, onMouseLeave: cropUp },
                      h('img', { src: imageUrl, alt: '可框选局部的参考原图', draggable: false, onLoad: (e) => setCropNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight }), style: { display: 'block', maxWidth: 'min(100%, 420px)', width: 'auto', height: 'auto', pointerEvents: 'none', borderRadius: 6, border: palette.border } }),
                      cropBox && cropNatural && cropBox.x2 > cropBox.x1 && cropBox.y2 > cropBox.y1 ? h('div', { 'aria-hidden': true, style: { position: 'absolute', left: `${cropBox.x1 / cropNatural.width * 100}%`, top: `${cropBox.y1 / cropNatural.height * 100}%`, width: `${(cropBox.x2 - cropBox.x1) / cropNatural.width * 100}%`, height: `${(cropBox.y2 - cropBox.y1) / cropNatural.height * 100}%`, border: '2px solid #e8590c', background: 'rgba(232,89,12,.12)', pointerEvents: 'none', boxSizing: 'border-box' } }) : null),
                    cropNatural ? h('div', { style: { ...mText, fontSize: 11.5 } }, cropBox && cropBox.x2 > cropBox.x1 ? `原图像素框：x ${cropBox.x1}–${cropBox.x2}，y ${cropBox.y1}–${cropBox.y2}（${cropBox.x2 - cropBox.x1}×${cropBox.y2 - cropBox.y1}）` : `原图 ${cropNatural.width}×${cropNatural.height}，请在图上按住鼠标左键拖动框选。`) : null,
                    cropError ? h('div', { role: 'alert', style: { fontSize: 12, color: '#b93f3f' } }, cropError) : null,
                    h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap' } },
                      h('button', { type: 'button', disabled: cropBusy || !cropAspect || !cropBox || cropBox.x2 - cropBox.x1 < 2 || cropBox.y2 - cropBox.y1 < 2, onClick: () => saveCrop(item), style: { ...buttonStyle, padding: '5px 10px', fontSize: 12, opacity: cropBusy || !cropAspect || !cropBox || cropBox.x2 - cropBox.x1 < 2 || cropBox.y2 - cropBox.y1 < 2 ? 0.5 : 1 } }, cropBusy ? '保存中…' : '保存为获批局部'),
                      manageButton('取消框选', () => toggleCrop(item), item))) : null,
                  approving && !editing ? h('div', { style: { marginTop: 10, border: palette.border, borderRadius: 8, padding: 10, display: 'grid', gap: 8 } },
                    h('div', { style: { ...mText, fontWeight: 650, color: 'inherit' } }, '参考范围审批（只影响模型参考，不删除证据）'),
                    h('div', { style: { ...mText, fontSize: 11.5 } }, '整体可借鉴：允许普通检索返回完整核心卡与附图。只借鉴部分：默认只发送下面标为“正向”的方面短句，不发送整图、完整核心卡或负面表述。隔离：管理页保留，但不进入普通正面检索。保存即设为可见；之后“隐藏”可再次暂停。'),
                    h('label', { style: { ...mText, fontWeight: 600 } }, '审批方式',
                      h('select', { value: approvalDraft.mode, disabled: busyId === item.id, 'aria-label': '审批方式', onChange: (e) => setApprovalDraft((d) => ({ ...d, mode: e.target.value })), style: { ...inputStyle, marginTop: 3 } },
                        h('option', { value: 'overall' }, '整体可借鉴（允许整图）'), h('option', { value: 'aspectOnly' }, '只借鉴明确认可的部分（默认纯文字）'), h('option', { value: 'quarantine' }, '隔离：不进入正面检索'))),
                    approvalDraft.mode === 'aspectOnly' ? h('div', { style: { display: 'grid', gap: 7 } },
                      approvalSuggestBusy ? h('div', { role: 'status', style: { ...mText, fontSize: 11.5 } }, '正在从归档结构准备可选候选…（未生效，也可直接忽略自行填写）') : null,
                      (!approvalSuggestBusy && approvalSuggestionNote) ? h('div', { style: { ...mText, fontSize: 11.5 } }, approvalSuggestionNote) : null,
                      approvalOptionsFor(item).map(([key, label]) => {
                        const val = (approvalDraft.aspects || {})[key] || { approval: 'neutral', statement: '' };
                        const suggestion = approvalSuggestions.find((s) => s.aspect === key);
                        return h('div', { key, style: { border: palette.border, borderRadius: 7, padding: 7, display: 'grid', gap: 5 } },
                          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 12 } }, label),
                            h('select', { 'aria-label': label + '评价', value: val.approval, disabled: busyId === item.id, onChange: (e) => setApprovalDraft((d) => ({ ...d, aspects: { ...(d.aspects || {}), [key]: { ...val, approval: e.target.value } } })), style: { ...buttonStyle, padding: '3px 6px', fontSize: 11.5 } },
                              h('option', { value: 'neutral' }, '不评价'), h('option', { value: 'positive' }, '值得借鉴'), h('option', { value: 'negative' }, '不要照搬'))),
                          val.approval !== 'neutral' ? h('input', { type: 'text', value: val.statement || '', maxLength: 180, disabled: busyId === item.id, 'aria-label': label + '短句', placeholder: '用一句话写清具体可借鉴／不要照搬什么（正向必须填写）', onChange: (e) => setApprovalDraft((d) => ({ ...d, aspects: { ...(d.aspects || {}), [key]: { ...val, statement: e.target.value } } })), style: inputStyle }) : null,
                          suggestion ? h('div', { style: { ...mText, fontSize: 11.5 } }, `自动候选（尚未生效）：${suggestion.statement} `, h('button', { type: 'button', disabled: busyId === item.id, onClick: () => setApprovalDraft((d) => ({ ...d, aspects: { ...(d.aspects || {}), [key]: { approval: 'positive', statement: suggestion.statement } } })), style: { ...buttonStyle, padding: '2px 7px', fontSize: 11 } }, '填入为正向候选')) : null);
                      })) : null,
                    h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap' } }, manageButton('保存审批', () => saveApproval(item), item), manageButton('取消', () => { setApprovalId(null); setManageError(null); }, item))) : null,
                  !editing ? h('div', { style: { marginTop: 9, display: 'flex', gap: 7, flexWrap: 'wrap' } },
                    manageButton('编辑', () => { setEditingId(item.id); setApprovalId(null); setMoreId(null); setConfirmingId(null); setManageNotice(null); setManageError(null); setEditDraft({ title: item.title, note: item.note || '', tags: (item.tags || []).join('、') }); }, item),
                    manageButton(item.hidden ? '用于参考' : '暂时隐藏', () => item.hidden ? enableReference(item) : toggleHidden(item), item),
                    manageButton(moreId === item.id ? '收起更多' : '更多操作', () => { const opening = moreId !== item.id; setMoreId(opening ? item.id : null); if (!opening) { setApprovalId(null); setFeedbackReasonId(null); setCropId(null); setCropBox(null); setCropError(null); cropDragRef.current = null; } setConfirmingId(null); setManageNotice(null); setManageError(null); }, item)) : null,
                  !editing && moreId === item.id ? h('div', { style: { marginTop: 9, paddingTop: 9, borderTop: palette.border, display: 'flex', gap: 7, flexWrap: 'wrap' } },
                    manageButton(approving ? '收起审批' : '方面审批', () => openApproval(item), item),
                    manageButton(cropId === item.id ? '收起框选' : '框出局部…', () => toggleCrop(item), item),
                    manageButton(item.feedback === 'helpful' ? '✓ 有帮助' : '有帮助', () => toggleFeedback(item, 'helpful'), item),
                    manageButton(item.feedback === 'not_helpful' ? '✓ 不合适' : '不合适', () => toggleFeedback(item, 'not_helpful'), item),
                    manageButton(confirming ? '取消删除' : '删除…', () => setConfirmingId(confirming ? null : item.id), item, true)) : null,
                  confirming && !editing ? h('div', { role: 'alert', style: { marginTop: 9, border: '1px solid rgba(190,70,70,.4)', background: 'rgba(190,70,70,.08)', borderRadius: 8, padding: 10, fontSize: 12.5 } },
                    h('div', null, `确认从参考库永久删除「${item.title}」？会移除${isWork ? '该作品的本地副本、成图和笔记' : '该素材的本地副本及元数据'}，不能恢复；不会删除原始设计项目、地图库或原文件。`),
                    h('div', { style: { marginTop: 8, display: 'flex', gap: 7 } }, manageButton('确认永久删除', () => deleteConfirmed(item), item, true), manageButton('取消', () => setConfirmingId(null), item))) : null);
              })),
            starterItems.length ? h('details', { 'data-starter-blueprints': true, style: { marginTop: 12, border: palette.border, borderRadius: 10, padding: 11 } },
              h('summary', { style: { cursor: 'pointer', fontSize: 13, fontWeight: 650 } }, `谷地工坊授权 Starter 蓝图（${starterItems.length} 条，默认隐藏；已恢复 ${starterItems.filter((x) => !x.hidden).length} 条）`),
              h('div', { style: { ...mText, margin: '7px 0' } }, starterItems[0].attribution || '内置蓝图与预览素材来自谷地工坊PetitMaker，版权归原作者所有', '。这里是70条授权的示例/实用地形；展开只用于查看，逐条点“用于参考”后才参与蓝图检索。不会返回完整原始结构体给模型。'),
              h('div', { style: { display: 'grid', gap: 6, marginTop: 7, maxHeight: 440, overflowY: 'auto' } },
                starterItems.map((bp) => h('div', { key: bp.id, 'data-starter-id': bp.id, style: { display: 'flex', gap: 9, alignItems: 'center', border: palette.border, borderRadius: 8, padding: 6, opacity: bp.hidden ? 0.72 : 1 } },
                  h('img', { src: api('reference-image?id=' + encodeURIComponent(bp.id)), alt: bp.title, title: '点击查看大图', loading: 'lazy', onClick: () => setImagePreview({ src: api('reference-image?id=' + encodeURIComponent(bp.id)), title: bp.title, detail: `${bp.kindLabel || '谷地工坊蓝图'} · ${bp.attribution || ''} · 点击背景或按 Esc 关闭` }), style: { width: 56, height: 42, objectFit: 'cover', borderRadius: 5, border: palette.border, flex: '0 0 auto', cursor: 'zoom-in' } }),
                  h('div', { style: { flex: '1 1 auto', minWidth: 0 } }, h('div', { style: { fontSize: 12.5, fontWeight: 600, overflowWrap: 'anywhere' } }, bp.title), h('div', { style: { ...mText, fontSize: 11.5 } }, `${bp.kindLabel} · ${bp.hidden ? '已隐藏' : '可用于蓝图检索'} · ${bp.id}`)),
                  manageButton(bp.hidden ? '用于参考' : '暂时隐藏', () => bp.hidden ? enableReference(bp) : toggleHidden(bp), bp))))) : null);
        }

        if (loading && !data) {
          return h('section', { 'aria-label': '谷地设计师参考库设置', style: { maxWidth: 760, padding: '8px 0', color: 'inherit' } },
            h('div', { style: { fontSize: 13, opacity: 0.78 } }, '正在读取参考图设置…'));
        }
        if (!form) {
          return h('section', { 'aria-label': '谷地设计师参考库设置', style: { maxWidth: 760, padding: '8px 0', color: 'inherit' } },
            h('div', { role: 'alert', style: { color: '#c34a4a', fontSize: 13 } }, error || '设置暂不可用'),
            h('button', { type: 'button', style: { ...buttonStyle, marginTop: 12 }, onClick: () => readSettings() }, '重试'));
        }
        const view = data && data.settingsView;
        const library = data && data.library;
        const muted = { fontSize: 12.5, lineHeight: 1.7, color: 'inherit', opacity: 0.78 };
        const card = { border: palette.border, background: palette.surface, borderRadius: 12, padding: 16, marginTop: 12 };
        const checkRow = { display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' };
        const check = { width: 17, height: 17, marginTop: 2, accentColor: palette.accent, flex: '0 0 auto' };
        const pathValue = form.referenceLibraryPath || '';
        let stateText = '尚未读取到参考库状态。';
        let stateTone = 'normal';
        if (library) {
          if (library.state === 'disabled') stateText = '参考图功能已关闭：不会扫描、初始化或保存新的参考素材；以前保存的文件不会被删除。';
          else if (library.state === 'pending_initialization') stateText = '已允许使用参考图。下一次使用谷地设计师工具时，会在这里准备本地文件夹；不会下载任何内容。';
          else if (library.state === 'ready_without_starter_pack' || library.state === 'ready_with_starter_pack') stateText = library.state === 'ready_with_starter_pack' ? `本地库已初始化，已校验并保存 ${library.starterPack.records} 条谷地工坊授权 starter 蓝图（42示例＋28实用地形）的隐藏本地副本。它们默认隐藏，展开下方《谷地工坊授权 Starter 蓝图》逐条点“用于参考”后，才会在 kinds:["blueprints"] 的蓝图检索中返回（不会混入默认参考检索）。来源与署名：${library.starterPack.attribution}。验收自动归档${library.autoUpdateRequested ? '已开启；新条目默认隐藏，需在下方恢复检索。' : '未开启；可在上方允许后勾选。'}` : `本地库已初始化。starter pack 尚未安装或校验失败；验收自动归档${library.autoUpdateRequested ? '已开启：你明确接受成图后会本地保存该作品、可见设计思路与实际采用的参考，新条目默认隐藏，需在下方参考库内容逐条恢复检索。' : '未开启；可在上方允许后勾选。'}`;
          else { stateTone = 'error'; stateText = (library && library.error) || '参考库状态异常，请检查路径或读取错误。'; }
        }
        return h('section', { 'aria-label': '谷地设计师参考库设置', style: { maxWidth: 760, width: '100%', padding: '4px 0 24px', color: 'inherit', boxSizing: 'border-box' } },
          h('h2', { style: { fontSize: 18, margin: '0 0 6px', fontWeight: 650 } }, '谷地设计师 · 参考图与灵感库'),
          h('p', { style: { ...muted, margin: '0 0 12px' } }, '这里保存你允许模型参考的图片和作品。素材只存在本机；当你使用参考时，选中的图片和摘要会发给当前模型服务商，不会上传到公共网站，也不会修改地图库。内置示例素材见下方说明。'),
          error ? h('div', { role: 'alert', style: { border: '1px solid rgba(210,80,80,.45)', background: 'rgba(210,80,80,.1)', color: 'inherit', borderRadius: 9, padding: '9px 12px', fontSize: 13, marginBottom: 10 } }, error) : null,
          view && view.needsRepair ? h('div', { role: 'alert', style: { border: '1px solid rgba(210,150,60,.5)', background: 'rgba(210,150,60,.1)', borderRadius: 9, padding: '9px 12px', fontSize: 13, marginBottom: 10 } },
            `设置文件需要修复：${view.error || '无法读取'}。下面的表单显示安全默认值；保存将用有效内容修复设置文件，不会触碰参考素材。`) : null,
          notice ? h('div', { role: 'status', style: { border: '1px solid rgba(75,155,121,.45)', background: 'rgba(75,155,121,.1)', borderRadius: 9, padding: '9px 12px', fontSize: 13, marginBottom: 10 } }, notice) : null,
          h('div', { style: { ...card, marginTop: 0 } },
            h('label', { style: checkRow },
              h('input', { type: 'checkbox', checked: !!form.allowReferenceLibrary, onChange: (e) => change('allowReferenceLibrary', e.target.checked), style: check, 'aria-describedby': 'pm-ref-allow-help' }),
              h('span', null,
                h('strong', { style: { fontSize: 14 } }, '允许使用参考图与灵感库'),
                h('div', { id: 'pm-ref-allow-help', style: muted }, '默认关闭。开启后，下一次工作流工具调用会检查保存位置并准备本地库。关闭时不会读取、写入或把参考素材附加给模型；已有文件保留。'))),
            h('div', { style: { height: 1, background: 'rgba(127,127,127,.2)', margin: '14px 0' } }),
            h('label', { style: { ...checkRow, cursor: form.allowReferenceLibrary ? 'pointer' : 'not-allowed', opacity: form.allowReferenceLibrary ? 1 : 0.55 } },
              h('input', { type: 'checkbox', checked: !!form.autoUpdateReferenceLibrary, disabled: !form.allowReferenceLibrary || saving, onChange: (e) => change('autoUpdateReferenceLibrary', e.target.checked), style: check, 'aria-describedby': 'pm-ref-auto-help' }),
              h('span', null,
                h('strong', { style: { fontSize: 14 } }, '验收成品后，自动保存为参考'),
                h('div', { id: 'pm-ref-auto-help', style: muted }, '要先打开参考库才能用。开启后，你明确接受成图时，会把这张作品、可见的设计思路和实际采用的参考保存在本机；你不接受或要修改的版本不会保存。新保存的作品默认不参与检索，要在下方列表点“恢复检索”后，以后的对话才可能参考它。不会自动存档聊天附件，不会上传公共网站，也不会改地图库；以后被选用时会发给当前模型。'))),
            h('div', { style: { height: 1, background: 'rgba(127,127,127,.2)', margin: '14px 0' } }),
            h('label', { htmlFor: 'pm-ref-path', style: { display: 'block', fontSize: 14, fontWeight: 600, marginBottom: 6 } }, '参考库文件夹放在哪里'),
            h('input', {
              id: 'pm-ref-path', type: 'text', value: pathValue, spellCheck: false, autoComplete: 'off', disabled: saving,
              placeholder: (view && view.defaultPath) || '留空使用工作区内默认位置',
              onChange: (e) => change('referenceLibraryPath', e.target.value),
              style: { width: '100%', boxSizing: 'border-box', border: palette.border, borderRadius: 8, background: 'rgba(127,127,127,.08)', color: 'inherit', padding: '9px 11px', fontSize: 13, outline: 'none' },
            }),
            h('div', { style: { ...muted, marginTop: 6 } }, '留空＝使用默认位置：', (view && view.defaultPath) || '当前工作区下的 .petitmaker-design/reference-library'),
            view ? h('div', { style: { ...muted, wordBreak: 'break-all' } }, '当前生效位置：', view.effectivePath || '（设置文件需要修复）') : null,
            view && view.ok && !view.insideWorkspace ? h('div', { role: 'note', style: { marginTop: 8, fontSize: 12.5, borderRadius: 8, padding: '8px 10px', background: 'rgba(210,150,60,.12)', border: '1px solid rgba(210,150,60,.35)' } }, '注意：这个位置在当前工作区之外；请确认确实希望把本地参考素材保存到那里。') : null,
            h('div', { style: { display: 'flex', gap: 9, alignItems: 'center', flexWrap: 'wrap', marginTop: 16 } },
              h('button', { type: 'button', style: { ...buttonStyle, opacity: saving ? 0.55 : 1, cursor: saving ? 'wait' : 'pointer' }, disabled: saving, onClick: save }, saving ? '正在保存…' : '保存设置'),
              h('button', { type: 'button', style: { ...buttonStyle, background: 'transparent', fontWeight: 500 }, disabled: saving || loading, onClick: () => readSettings(false) }, loading ? '正在读取…' : '重新读取状态'),
              pathValue ? h('button', { type: 'button', style: { border: 'none', background: 'transparent', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', fontSize: 12.5, opacity: 0.8 }, disabled: saving, onClick: () => change('referenceLibraryPath', '') }, '清空自定义路径') : null)),
          h('div', { style: { ...card } },
            h('div', { style: { fontSize: 13.5, fontWeight: 650, marginBottom: 6 } }, '当前状态'),
            h('div', { role: 'status', style: { fontSize: 13, lineHeight: 1.65, color: stateTone === 'error' ? '#c34a4a' : 'inherit' } }, stateText),
            library && library.initialized ? h('div', { style: { ...muted, marginTop: 5 } }, `本地素材 ${library.counts.userReferences} 条 · 已验收作品 ${library.counts.acceptedWorks} 条 · 设计笔记 ${library.counts.notes} 条 · 蓝图 ${library.counts.blueprints} 条`) : null,
            h('div', { style: { ...muted, fontSize: 11.5, marginTop: 8, wordBreak: 'break-all' } }, '设置文件：', (view && view.settingsFile) || (data && data.settingsView && data.settingsView.settingsFile) || ''),
            h('div', { style: { ...muted, fontSize: 11.5, marginTop: 4 } }, '当前开发预览包含：本地参考库、授权自谷地工坊的 Starter Pack（70条，默认不启用检索）、你明确要求时的图片归档、验收后自动归档、项目家具偏好和后台资料缓存。Starter Pack 只是可选参考，效果尚未验证，不代表能稳定提升设计质量；官方家具网络更新仍等待明确许可。')),
          quarantine.length ? h('div', { 'data-storage-quarantine': true, style: { ...card } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, `回收站 · ${quarantine.length} 个批次可恢复`),
            h('div', { style: muted }, '文件只在 .trash 中等待，尚未永久删除。恢复前会核对哈希与字节；若原位置已有新文件则拒绝覆盖。维护能力关闭时恢复入口仍可用；开启 manual 后满30天冷却才显示永久删除。'),
            quarantine.map((q) => { const ageMs = Date.now() - Date.parse(q.createdAt || ''); const cooled = ageMs >= 30 * 86400000; return h('div', { key: q.batchId, style: { ...muted, marginTop: 8, fontSize: 12 } }, `${q.createdAt} · ${q.entries.length} 文件 · ${(q.totalBytes / 1048576).toFixed(2)} MB · ${q.reason || ''} · ${fileLifecycleLevel !== 'manual' ? '维护能力关闭中（仍可校验恢复）' : cooled ? '冷却期已满30天' : '冷却中（需满30天），永久删除尚不可用'} `, h('button', { type: 'button', disabled: !!restoreBusy, onClick: () => restoreQuarantined(q.batchId), style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, marginLeft: 5 } }, restoreBusy === q.batchId ? '恢复中…' : '校验并恢复'), (cooled && fileLifecycleLevel === 'manual') ? h('button', { type: 'button', disabled: !!restoreBusy, onClick: () => { setPurgeTarget(purgeTarget === q.batchId ? null : q.batchId); setPurgeDraft(''); setNotice(null); setError(null); }, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, marginLeft: 5, background: 'transparent' } }, restoreBusy === 'purge:' + q.batchId ? '删除中…' : '永久删除…') : null, purgeTarget === q.batchId ? h('div', { 'data-purge-confirm': true, style: { ...muted, marginTop: 6, padding: '7px 9px', border: '1px solid rgba(210,80,80,.45)', borderRadius: 8, lineHeight: 1.7 } }, '警告：永久删除后不可恢复。请完整输入下面的批次 ID 以确认：', h('code', { style: { userSelect: 'text', display: 'inline-block', margin: '0 4px' } }, q.batchId), h('input', { type: 'text', value: purgeDraft, disabled: !!restoreBusy, 'aria-label': '输入完整批次ID确认永久删除', placeholder: '在这里粘贴或输入完整批次ID', onChange: (e) => setPurgeDraft(e.target.value), style: { ...buttonStyle, display: 'block', width: '100%', maxWidth: 520, boxSizing: 'border-box', padding: '5px 8px', marginTop: 4, fontFamily: 'monospace', fontWeight: 400 } }), h('button', { type: 'button', disabled: !!restoreBusy || purgeDraft !== q.batchId, onClick: () => purgeQuarantined(q.batchId, purgeDraft), style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, marginTop: 5, marginRight: 6, background: 'rgba(210,80,80,.16)', opacity: (!!restoreBusy || purgeDraft !== q.batchId) ? 0.5 : 1 } }, restoreBusy === 'purge:' + q.batchId ? '删除中…' : '确认永久删除（不可恢复）'), h('button', { type: 'button', disabled: !!restoreBusy, onClick: () => { setPurgeTarget(null); setPurgeDraft(''); }, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, marginTop: 5, background: 'transparent' } }, '取消')) : null); })) : null,
          fileLifecycleLevel === 'manual' && maintenance && maintenance.due ? h('div', { 'data-storage-maintenance': true, role: 'status', style: { ...card } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, '可以清理的缓存（只读提示）'),
            h('div', { style: muted }, `发现了 ${maintenance.candidateFiles} 个可以重新生成的缓存或临时文件，约 ${(maintenance.candidateBytes / 1048576).toFixed(1)} MB。我们不会自动处理；只有你点击确认后，才会把这些文件移到可恢复的回收站。要永久删除，仍要等满30天并再次确认。忽略提醒不算同意。`),
            h('div', { style: { ...muted, marginTop: 5, fontSize: 11.5 } }, (maintenance.batches || []).map((b) => `${b.storageClass}：${b.files} 文件 / ${(b.bytes / 1048576).toFixed(1)} MB${b.requiresConfirmation ? '（需明确确认）' : ''}`).join('；')),
            maintenance.browser && maintenance.browser.inUse === null ? h('div', { style: { ...muted, marginTop: 5, fontSize: 11.5 } }, '浏览器缓存占用状态未知，未列为可处理候选。') : null,
            h('div', { style: { marginTop: 8, display: 'flex', gap: 7, flexWrap: 'wrap' } }, h('button', { type: 'button', disabled: maintenanceBusy, onClick: quarantineSafeCaches, style: { ...buttonStyle, padding: '4px 10px', fontSize: 12 } }, maintenanceBusy ? '处理中…' : '确认将安全缓存移入回收站（可恢复，非永久删除）'), h('button', { type: 'button', disabled: maintenanceBusy, onClick: acknowledgeMaintenance, style: { ...buttonStyle, padding: '4px 10px', fontSize: 12, background: 'transparent' } }, '知道了，暂不处理'))) : null,
          data.capabilities ? h('div', { 'data-memory-capability': true, style: { ...card } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, '模型记忆与协作方式'),
            h('div', { style: muted }, '模型只记住你确认过的简短设计心得，下次做别的花园时可以参考。它不保存聊天全文，也不保存参考图片。参考图功能关掉后，这些记忆仍可单独使用；被用到的心得会发给当前模型，本地文件不会整份上传。'),
            h('label', { htmlFor: 'pm-creation-autonomy', style: { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 10, marginBottom: 5 } }, '模型工作自主度'),
            h('select', { id: 'pm-creation-autonomy', 'aria-label': '模型工作自主度', value: autonomyLevel, disabled: memorySaving, onChange: (e) => saveAutonomyLevel(e.target.value), style: { ...buttonStyle, padding: '6px 10px', cursor: 'pointer', maxWidth: '100%', boxSizing: 'border-box' } },
              (data.capabilities.definitions?.creationAutonomy?.levels || []).map((level) => h('option', { key: level.id, value: level.id }, `${level.label}（${level.id}）`))),
            h('div', { 'data-autonomy-detail': true, style: { ...muted, marginTop: 6, fontSize: 12 } }, (data.capabilities.definitions?.creationAutonomy?.levels || []).find((x) => x.id === autonomyLevel)?.detail || ''),
            h('div', { style: { ...muted, marginTop: 4, fontSize: 11.5 } }, '这一项只决定新任务里谁拿主意，不会顺便开放改地形、参考图、记忆、验收或保存。默认是你一步一步确认，最稳妥。'),
            h('label', { htmlFor: 'pm-memory-level', style: { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 10, marginBottom: 5 } }, '要多主动记住设计心得'),
            h('select', { id: 'pm-memory-level', 'aria-label': '经验卡记忆等级', value: memoryLevel, disabled: memorySaving, onChange: (e) => saveMemoryLevel(e.target.value), style: { ...buttonStyle, padding: '6px 10px', cursor: 'pointer', maxWidth: '100%', boxSizing: 'border-box' } },
              (data.capabilities.definitions?.experienceMemory?.levels || []).map((level) => h('option', { key: level.id, value: level.id }, `${level.label}（${level.id}）`))),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } }, (data.capabilities.definitions?.experienceMemory?.levels || []).find((x) => x.id === memoryLevel)?.detail || ''),
            h('label', { htmlFor: 'pm-cross-session-level', style: { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 10, marginBottom: 5 } }, '在不同对话里找回旧项目的程度'),
            h('select', { id: 'pm-cross-session-level', 'aria-label': '跨会话项目记忆等级', value: crossSessionLevel, disabled: memorySaving, onChange: (e) => saveCrossSessionLevel(e.target.value), style: { ...buttonStyle, padding: '6px 10px', cursor: 'pointer', maxWidth: '100%', boxSizing: 'border-box' } }, (data.capabilities.definitions?.crossSessionTaskMemory?.levels || []).map((level) => h('option', { key: level.id, value: level.id }, `${level.label}（${level.id}）`))),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } }, (data.capabilities.definitions?.crossSessionTaskMemory?.levels || []).find((x) => x.id === crossSessionLevel)?.detail || ''),
            memoryNotice ? h('div', { role: 'status', style: { ...muted, marginTop: 6, fontSize: 12 } }, memoryNotice) : null,
            data.experience && data.experience.available ? h('div', { 'data-experience-cards': true, role: 'group', 'aria-label': '经验卡本地存储管理', style: { marginTop: 12, borderTop: '1px solid rgba(127,127,127,.2)', paddingTop: 10 } },
              h('div', { style: { fontSize: 13, fontWeight: 650 } }, `经验卡本地存储${data.experience.enabled ? `（${data.experience.cards.length}）` : ''}`),
              data.experience.enabled ? h('div', { 'data-experience-create': true, style: { marginTop: 8, padding: '8px 10px', border: '1px dashed rgba(127,127,127,.35)', borderRadius: 8 } },
                h('label', { htmlFor: 'pm-experience-statement', style: { display: 'block', fontSize: 12, fontWeight: 600 } }, '新增候选经验卡（只保存你写的短原则）'),
                h('input', { id: 'pm-experience-statement', type: 'text', value: experienceDraftStatement, maxLength: 180, disabled: experienceCreating, placeholder: '例如：花园设计优先考虑低维护暖色植物', 'aria-label': '候选经验卡原则（1–180字符）', onChange: (e) => setExperienceDraftStatement(e.target.value), style: { width: '100%', boxSizing: 'border-box', border: palette.border, borderRadius: 8, background: 'rgba(127,127,127,.08)', color: 'inherit', padding: '7px 9px', fontSize: 12, outline: 'none', marginTop: 4 } }),
                h('label', { htmlFor: 'pm-experience-scope', style: { display: 'block', fontSize: 12, fontWeight: 600, marginTop: 6 } }, '适用范围（可选，最多120字符）'),
                h('input', { id: 'pm-experience-scope', type: 'text', value: experienceDraftScope, maxLength: 120, disabled: experienceCreating, placeholder: '例如：花园设计', 'aria-label': '候选经验卡适用范围（可选）', onChange: (e) => setExperienceDraftScope(e.target.value), style: { width: '100%', boxSizing: 'border-box', border: palette.border, borderRadius: 8, background: 'rgba(127,127,127,.08)', color: 'inherit', padding: '7px 9px', fontSize: 12, outline: 'none', marginTop: 4 } }),
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 7 } },
                  h('button', { type: 'button', disabled: experienceCreating || !experienceDraftStatement.trim(), onClick: createExperienceCandidate, style: { ...buttonStyle, padding: '4px 10px', fontSize: 12, opacity: experienceCreating || !experienceDraftStatement.trim() ? 0.55 : 1 } }, experienceCreating ? '保存中…' : '保存为候选卡（未生效）')),
                h('div', { style: { ...muted, marginTop: 5, fontSize: 11.5, lineHeight: 1.6 } }, '只创建本地候选，不会自动生效或进入模型检索；保存后仍须点击这张卡的“确认生效”。')) : null,
              !data.experience.enabled ? h('div', { role: 'status', style: { ...muted, marginTop: 5, fontSize: 12, lineHeight: 1.6 } }, data.experience.note || '设计心得功能现在关闭或无法读取；以前保存的卡片还在，但不会提供给模型。')
                : data.experience.cards.length ? data.experience.cards.map((card) => h('div', { key: card.id, 'data-experience-card': card.id, style: { ...muted, marginTop: 8, fontSize: 12, lineHeight: 1.6 } },
                  h('div', {}, h('strong', {}, card.status === 'active' ? '已生效' : card.status === 'candidate' ? '候选（未生效）' : '已停用'), ` · ${card.scope || '无适用范围'} · ${card.id}`),
                  h('div', { style: { color: 'inherit', fontSize: 12.5 } }, card.statement),
                  card.status === 'candidate' && experienceEditingId === card.id ? h('div', { 'data-experience-edit': true, style: { marginTop: 6, padding: '7px 9px', border: '1px solid rgba(127,127,127,.35)', borderRadius: 8 } },
                    h('label', { htmlFor: `pm-experience-edit-statement-${card.id}`, style: { display: 'block', fontSize: 12, fontWeight: 600 } }, '编辑候选原则（1–180字符）'),
                    h('input', { id: `pm-experience-edit-statement-${card.id}`, type: 'text', value: experienceEditStatement, maxLength: 180, disabled: experienceSavingEdit, 'aria-label': `编辑候选经验卡原则：${card.id}`, onChange: (e) => setExperienceEditStatement(e.target.value), style: { width: '100%', boxSizing: 'border-box', border: palette.border, borderRadius: 8, background: 'rgba(127,127,127,.08)', color: 'inherit', padding: '7px 9px', fontSize: 12, outline: 'none', marginTop: 4 } }),
                    h('label', { htmlFor: `pm-experience-edit-scope-${card.id}`, style: { display: 'block', fontSize: 12, fontWeight: 600, marginTop: 5 } }, '编辑适用范围（可选，最多120字符）'),
                    h('input', { id: `pm-experience-edit-scope-${card.id}`, type: 'text', value: experienceEditScope, maxLength: 120, disabled: experienceSavingEdit, 'aria-label': `编辑候选经验卡适用范围：${card.id}`, onChange: (e) => setExperienceEditScope(e.target.value), style: { width: '100%', boxSizing: 'border-box', border: palette.border, borderRadius: 8, background: 'rgba(127,127,127,.08)', color: 'inherit', padding: '7px 9px', fontSize: 12, outline: 'none', marginTop: 4 } }),
                    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
                      h('button', { type: 'button', disabled: experienceSavingEdit || !experienceEditStatement.trim(), onClick: () => saveExperienceEdit(card.id), style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, opacity: experienceSavingEdit || !experienceEditStatement.trim() ? 0.55 : 1 } }, experienceSavingEdit ? '保存中…' : '保存修改（仍未生效）'),
                      h('button', { type: 'button', disabled: experienceSavingEdit, onClick: cancelExperienceEdit, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, background: 'transparent' } }, '取消修改')),
                    h('div', { style: { ...muted, marginTop: 4, fontSize: 11.5 } }, '只有候选可编辑；保存后仍需你点击“确认生效”。')) : h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 } },
                    card.status !== 'active' ? h('button', { type: 'button', disabled: experienceBusy === card.id, onClick: () => actExperience(card.id, 'confirm'), 'aria-label': `确认经验卡生效：${card.statement}`, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5 } }, experienceBusy === card.id ? '处理中…' : '确认生效') : null,
                    card.status === 'candidate' ? h('button', { type: 'button', disabled: experienceBusy === card.id, onClick: () => beginExperienceEdit(card), 'aria-label': `编辑候选经验卡：${card.statement}`, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, background: 'transparent' } }, '编辑') : null,
                    card.status !== 'disabled' ? h('button', { type: 'button', disabled: experienceBusy === card.id, onClick: () => actExperience(card.id, 'disable'), 'aria-label': `停用经验卡：${card.statement}`, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, background: 'transparent' } }, experienceBusy === card.id ? '处理中…' : (card.status === 'candidate' ? '暂不采用（停用）' : '停用')) : null,
                    card.status === 'disabled' ? (experienceDeleteConfirm === card.id ? [
                      h('button', { key: 'confirm-delete', type: 'button', disabled: experienceBusy === card.id, onClick: () => actExperience(card.id, 'delete'), 'aria-label': `确认永久删除经验卡：${card.statement}`, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, background: 'transparent' } }, experienceBusy === card.id ? '删除中…' : '确认永久删除（不可恢复）'),
                      h('button', { key: 'cancel-delete', type: 'button', disabled: experienceBusy === card.id, onClick: () => { setExperienceDeleteConfirm(null); setExperienceNotice(null); }, 'aria-label': `取消删除经验卡：${card.statement}`, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, background: 'transparent' } }, '取消'),
                    ] : h('button', { key: 'delete', type: 'button', disabled: experienceBusy === card.id, onClick: () => { setExperienceDeleteConfirm(card.id); setExperienceNotice('再次点击“确认永久删除（不可恢复）”才会删除这张已停用经验卡；删除后不能恢复。'); }, 'aria-label': `永久删除经验卡：${card.statement}`, style: { ...buttonStyle, padding: '3px 9px', fontSize: 11.5, background: 'transparent' } }, experienceBusy === card.id ? '处理中…' : '永久删除')) : null))) : h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } }, '还没有经验卡。'),
              experienceNotice ? h('div', { role: 'status', style: { ...muted, marginTop: 6, fontSize: 12 } }, experienceNotice) : null,
              h('div', { style: { ...muted, marginTop: 6, fontSize: 11.5, lineHeight: 1.6 } }, '候选/已停用卡不会进入模型检索——候选和已停用的卡片都不会提供给模型；只有你在这里点击“确认生效”（或明确要求模型确认）后，这张心得才会用于以后设计。被用到的心得短句会发给当前模型；页面上的操作由你在本机完成。')) : null,
            h('div', { style: { ...muted, marginTop: 6, fontSize: 11 } }, '关闭后不会使用或新增设计心得，也不会自动确认任何候选项。')) : null,
          data.capabilities ? h('div', { 'data-profile-aspect-capability': true, style: { ...card, marginTop: 12 } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, '参考图的特点与补充说明'),
            h('div', { style: muted }, '让模型记录它实际从参考图里看到的风格、颜色、布局等特点，也有助于补充你确认过的描述。它不会改原图，也不会自动认可参考。参考图功能打开后，这一项仍默认关闭，需要你单独决定。'),
            h('label', { htmlFor: 'pm-profile-aspect-level', style: { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 10, marginBottom: 5 } }, '要记录多少参考图特点'),
            h('select', { id: 'pm-profile-aspect-level', 'aria-label': '参考画像、动态方面与补完素材等级', value: profileAspectLevel, disabled: memorySaving, onChange: (e) => saveProfileAspectLevel(e.target.value), style: { ...buttonStyle, padding: '6px 10px', cursor: 'pointer', maxWidth: '100%', boxSizing: 'border-box' } },
              (data.capabilities.definitions?.profileAspectCompletion?.levels || []).map((level) => h('option', { key: level.id, value: level.id }, `${level.label}（${level.id}）`))),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } }, (data.capabilities.definitions?.profileAspectCompletion?.levels || []).find((x) => x.id === profileAspectLevel)?.detail || ''),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 11 } }, '只影响参考图特点的记录和补充建议，不会改原图、隐藏状态或你的认可决定。关闭只是不再做新记录，以前的记录仍保留，也不会自动删除。')) : null,
          data.capabilities ? h('div', { 'data-candidate-review-capability': true, style: { ...card, marginTop: 12 } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, '一次看少量旧参考候选'),
            h('div', { style: muted }, '当你说想找匹配的旧参考或灵感，或同意看看少量候选时，模型才会查看最多3条旧参考的简短笔记、特点摘要和真实图片。即使这些参考还没公开，也可以作为候选给你看；候选不代表你认可或采用，不选也没关系。'),
            h('label', { htmlFor: 'pm-candidate-review-level', style: { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 10, marginBottom: 5 } }, '给不给看旧参考候选'),
            h('select', { id: 'pm-candidate-review-level', 'aria-label': '少量参考候选审阅等级', value: candidateReviewLevel, disabled: memorySaving, onChange: (e) => saveCandidateReviewLevel(e.target.value), style: { ...buttonStyle, padding: '6px 10px', cursor: 'pointer', maxWidth: '100%', boxSizing: 'border-box' } },
              (data.capabilities.definitions?.candidateReview?.levels || []).map((level) => h('option', { key: level.id, value: level.id }, `${level.label}（${level.id}）`))),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } }, (data.capabilities.definitions?.candidateReview?.levels || []).find((x) => x.id === candidateReviewLevel)?.detail || ''),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 11 } }, '关闭只是不让模型主动拿旧参考候选给你看；你自己明确搜索已认可的参考仍可正常用。开启后也只在你要求时看少量候选，不会把整个参考库都发出去。')) : null,
          data.capabilities ? h('div', { 'data-file-lifecycle-capability': true, style: { ...card, marginTop: 12 } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, '本地缓存清理与回收站'),
            h('div', { style: muted }, '这里只会检查可以重新生成的缓存和过期临时文件，并提供可恢复的回收站；不会把项目、地图、参考原图或交付物当成清理对象。默认关闭。你可以选择只在点击确认后清理，或允许它每隔至少7天自动把可重新生成的缓存移到回收站。两种方式都不会自动永久删除，也不会因为你不理会提醒就当作同意。'),
            h('label', { htmlFor: 'pm-file-lifecycle-level', style: { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 10, marginBottom: 5 } }, '缓存清理方式'),
            h('select', { id: 'pm-file-lifecycle-level', 'aria-label': '本地文件维护与回收站等级', value: fileLifecycleLevel, disabled: memorySaving, onChange: (e) => saveFileLifecycleLevel(e.target.value), style: { ...buttonStyle, padding: '6px 10px', cursor: 'pointer', maxWidth: '100%', boxSizing: 'border-box' } },
              (data.capabilities.definitions?.fileLifecycle?.levels || []).map((level) => h('option', { key: level.id, value: level.id }, `${level.label}（${level.id}）`))),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } }, (data.capabilities.definitions?.fileLifecycle?.levels || []).find((x) => x.id === fileLifecycleLevel)?.detail || ''),
            h('div', { style: { ...muted, marginTop: 6, fontSize: 11 } }, '关闭只是停止新的扫描、提醒或清理；已有的回收站和资料不会被删除，仍可查看和恢复。'),
            maintenance?.autoSafe?.ran ? h('div', { role: 'status', style: { ...muted, marginTop: 6, fontSize: 12 } }, `自动安全维护已运行：将 ${maintenance.autoSafe.moved} 个可重建缓存/暂存移入可恢复回收站，未永久删除；可在下方回收站校验恢复。`) : null) : null,
          library && library.enabled && library.initialized && aspectDefs.length ? h('div', { 'data-aspect-vocabulary': true, style: { ...card, marginTop: 12 } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 4 } }, '参考特点词表（你确认过的分类）'),
            h('div', { style: { ...muted, fontSize: 12, marginBottom: 8 } }, '“显示名称”是你看到的叫法，可以改；下面的内部编号固定不变。别名只是同一个分类的另一种叫法，只影响以后新确认的记录，不改以前的内容。停用只是不再让新分类使用，旧记录仍保留。每次改名或合并都要你点击确认，模型不能自动改。'),
            aspectDefs.map((d) => h('div', { key: d.id, style: { border: palette.border, borderRadius: 8, padding: 9, marginTop: 7 } },
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } }, h('strong', { style: { fontSize: 13 } }, d.label || d.id), h('code', { style: { fontSize: 11.5 } }, d.id), h('span', { style: { fontSize: 11.5, opacity: .75 } }, (d.status === 'disabled' ? '已停用' : '启用中') + ' · 适用范围：' + ((d.appliesTo || []).join('、') || '未记录'))),
              d.definition ? h('div', { style: { ...muted, fontSize: 12, marginTop: 3 } }, d.definition) : null,
              h('div', { style: { fontSize: 12, marginTop: 4 } }, '用户确认过的自然叫法（列表、来源与确认时间）：', (d.alternateNames || []).length ? '' : '（无）'),
              (d.alternateNames || []).length ? h('div', { role: 'list', 'aria-label': `用户确认过的自然叫法：${d.label || d.id}`, style: { marginTop: 2 } },
                (d.alternateNames || []).map((alias) => { const c = alternateConfirmation(d, alias); const when = c && c.confirmedAt ? new Date(c.confirmedAt).toLocaleString() : '确认时间未记录'; return h('div', { key: 'alternate:' + alias, role: 'listitem', 'data-natural-alias': alias, 'data-alias-source': (c && c.source) || 'unknown', style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, marginTop: 3, paddingLeft: 10 } }, h('span', null, '· ' + alias), h('span', { style: { opacity: .72, fontSize: 11.5 } }, `（${alternateSourceLabel(c && c.source)} · ${when}）`), h('button', { type: 'button', 'aria-label': `移除自然叫法「${alias}」`, disabled: aspectBusy, style: { ...buttonStyle, padding: '2px 8px', fontSize: 11.5, background: 'transparent' }, onClick: () => { if (window.confirm(`移除自然叫法「${alias}」？只影响以后的新转录，不改旧审批和旧证据。`)) manageAspect(d.id, 'removeAlternate', { alias }); } }, '移除')); })) : null,
              h('div', { style: { fontSize: 12, marginTop: 4 } }, '高级维护·内部精确别名：', (d.aliases || []).length ? (d.aliases || []).join('、') : '（无）'),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 7 } },
                h('button', { type: 'button', disabled: aspectBusy, style: { ...buttonStyle, padding: '4px 9px', fontSize: 12 }, onClick: () => { const label = window.prompt('输入新的显示名称（1–24字符）。规范ID和旧审批不会改变：', d.label || ''); if (!label || !label.trim()) return; const definition = window.prompt('同时确认这个方面的说明文字（最多240字符，可留空）：', d.definition || ''); if (definition === null) return; manageAspect(d.id, 'rename', { label: label.trim(), definition: definition.trim() }); } }, '改显示名称／说明…'),
                h('button', { type: 'button', disabled: aspectBusy, style: { ...buttonStyle, padding: '4px 9px', fontSize: 12 }, onClick: () => { const alias = window.prompt('输入你确认的另一种自然说法（例如：图案节奏）。只有完全相同的已确认叫法会影响未来审批；相近但不同的概念不会自动合并：', ''); if (alias && alias.trim()) manageAspect(d.id, 'addAlternate', { alias: alias.trim() }); } }, '添加自然叫法…'),
                h('button', { type: 'button', disabled: aspectBusy, style: { ...buttonStyle, padding: '4px 9px', fontSize: 12 }, onClick: () => { const alias = window.prompt('高级维护：输入内部精确别名ID（camelCase、下划线或连字符）。普通用户请用左侧“添加自然叫法”：', ''); if (alias && alias.trim()) manageAspect(d.id, 'addAlias', { alias: alias.trim() }); } }, '高级：添加内部别名…'),
                (d.aliases || []).length ? h('button', { type: 'button', disabled: aspectBusy, style: { ...buttonStyle, padding: '4px 9px', fontSize: 12 }, onClick: () => { const alias = window.prompt('要移除哪个别名？请输入完整别名ID：', d.aliases[0]); if (alias && alias.trim()) manageAspect(d.id, 'removeAlias', { alias: alias.trim() }); } }, '移除内部别名…') : null,
                h('button', { type: 'button', disabled: aspectBusy, style: { ...buttonStyle, padding: '4px 9px', fontSize: 12 }, onClick: () => manageAspect(d.id, d.status === 'disabled' ? 'enable' : 'disable') }, d.status === 'disabled' ? '重新启用' : '停用（仅阻止新审批）'))))) : null,
          h('div', { 'data-plugin-update': true, style: { ...card, marginTop: 12 } },
            h('div', { style: { fontSize: 14, fontWeight: 650, marginBottom: 6 } }, '插件更新'),
            h('div', { style: muted }, '从官方 GitHub Releases 检查并下载本插件的新版本。只有你点击“下载并更新”后才会改动插件；更新包必须通过 GitHub 声明的 SHA-256 校验才会安装。更新可能让 DSH 需要重启。'),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 9 } },
              h('button', { type: 'button', disabled: pluginUpdateBusy, onClick: checkPluginUpdate, style: { ...buttonStyle, padding: '4px 10px', fontSize: 12, opacity: pluginUpdateBusy ? 0.55 : 1 } }, pluginUpdateBusy ? '处理中…' : '检查更新'),
              pluginUpdate?.updateAvailable ? h('button', { type: 'button', disabled: pluginUpdateBusy, onClick: installPluginUpdate, style: { ...buttonStyle, padding: '4px 10px', fontSize: 12, opacity: pluginUpdateBusy ? 0.55 : 1 } }, `下载并更新到 ${pluginUpdate.latestVersion}`) : null),
            pluginUpdate?.releaseUrl ? h('div', { style: { ...muted, marginTop: 6, fontSize: 11.5 } }, '发布页：', pluginUpdate.releaseUrl) : null,
            pluginUpdateNotice ? h('div', { role: 'status', 'data-plugin-update-notice': true, style: { ...muted, marginTop: 6, fontSize: 12, lineHeight: 1.6 } }, pluginUpdateNotice) : null),
          library && library.enabled && library.initialized ? renderManagement() : null,
          imagePreview ? h('div', { role: 'dialog', 'aria-modal': true, 'aria-label': '查看参考大图', onClick: () => setImagePreview(null), style: { position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 } },
            h('div', { onClick: (e) => e.stopPropagation(), style: { maxWidth: '94vw', maxHeight: '94vh', overflow: 'auto', background: palette.surface, color: 'inherit', borderRadius: 12, padding: 12, boxShadow: '0 12px 50px rgba(0,0,0,.4)' } },
              h('img', { src: imagePreview.src, alt: imagePreview.title, style: { display: 'block', maxWidth: '100%', maxHeight: '76vh', width: 'auto', height: 'auto', margin: '0 auto', borderRadius: 7 } }),
              h('div', { style: { marginTop: 9, fontWeight: 650, fontSize: 13 } }, imagePreview.title),
              h('div', { style: { ...muted, fontSize: 11.5, marginTop: 3 } }, imagePreview.detail || ''),
              h('div', { style: { marginTop: 8, textAlign: 'right' } }, h('button', { type: 'button', onClick: () => setImagePreview(null), style: { ...buttonStyle, padding: '4px 12px', fontSize: 12 } }, '关闭大图')))) : null);
      };
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        const RangePicker = makeRangePicker(ctx);
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'petitmaker-range-picker', order: 15,
        }, RangePicker));
        const EvidenceGallery = makeEvidenceGallery();
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'petitmaker-worker-evidence-gallery', order: 16,
        }, EvidenceGallery));
        const ReferenceSettings = makeReferenceSettings();
        class SettingsErrorBoundary extends React.Component {
          constructor(props) { super(props); this.state = { error: null }; }
          static getDerivedStateFromError(error) { return { error }; }
          componentDidCatch(error, info) { try { console.error('[petitmaker-design] settings render error', error, info); } catch { /* diagnostics must not throw */ } }
          render() {
            if (this.state.error) return h('section', { 'data-settings-render-error': true, 'aria-label': '谷地设计师设置暂时无法显示', style: { maxWidth: 760, padding: '12px 0', color: 'inherit' } },
              h('h2', { style: { fontSize: 18, margin: '0 0 8px' } }, '谷地设计师设置暂时无法显示'),
              h('div', { style: { fontSize: 13, lineHeight: 1.7 } }, '设置面板刚刚遇到一个显示错误。其他插件设置、地图、项目和参考素材没有被删除。请先点“重试显示”；若仍然失败，请完全退出并重新打开 DSH。'),
              h('button', { type: 'button', onClick: () => this.setState({ error: null }), style: { marginTop: 10, padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'rgba(127,127,127,.12)', color: 'inherit', cursor: 'pointer' } }, '重试显示'),
              h('details', { style: { marginTop: 10, fontSize: 12, opacity: .8 } }, h('summary', {}, '查看错误信息（反馈问题时请提供）'), h('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text' } }, String(this.state.error?.stack || this.state.error?.message || this.state.error))));
            return this.props.children;
          }
        }
        const SafeReferenceSettings = (props) => h(SettingsErrorBoundary, null, h(ReferenceSettings, props));
        ctx.slots.inject('settings.section', function* () {
          yield ctx.slots.register({
            name: 'settings.section', id: 'petitmaker-reference-library', order: 40,
            label: () => '谷地设计师',
          }, SafeReferenceSettings);
        });
      },
    };
  },
});
