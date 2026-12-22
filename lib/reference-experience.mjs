/** Minimal local experience cards: candidate -> user-confirmed active -> disabled. Never learned automatically. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export class ReferenceExperienceStore {
  constructor({ file, clock = () => new Date() }) { this.file = file; this.clock = clock; }
  #load() { try { const v = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (v?.schemaVersion !== 1 || !Array.isArray(v.cards)) throw new Error('bad schema'); return v; } catch (e) { if (e?.code === 'ENOENT') return { schemaVersion: 1, cards: [] }; throw Object.assign(new Error('经验卡存储损坏或不支持'), { code: 'E_EXPERIENCE_CORRUPT' }); } }
  #save(v) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = `${this.file}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 2)); fs.renameSync(tmp, this.file); }
  list({ status } = {}) { const rows = this.#load().cards; return rows.filter((c) => !status || c.status === status).map((c) => ({ ...c })); }
  propose({ statement, scope = '', sourceIds = [] } = {}) {
    const text = String(statement || '').trim(); if (!text || [...text].length > 180 || /[\0\r\n]/.test(text)) throw Object.assign(new Error('经验句必须为1–180字符单行文本'), { code: 'E_EXPERIENCE_ARGUMENT' });
    if (typeof scope !== 'string' || [...scope].length > 120) throw Object.assign(new Error('适用范围最多120字符'), { code: 'E_EXPERIENCE_ARGUMENT' });
    if (!Array.isArray(sourceIds) || sourceIds.length > 8 || sourceIds.some((id) => !/^(work|ur)-[a-f0-9]{16}$/.test(String(id)))) throw Object.assign(new Error('来源参考ID格式错误'), { code: 'E_EXPERIENCE_ARGUMENT' });
    const v = this.#load(), norm = text.replace(/\s+/g, ' '); const existing = v.cards.find((c) => c.statement === norm && c.scope === scope.trim());
    if (existing) return { ok: true, duplicate: true, card: { ...existing } };
    const now = this.clock().toISOString(); const id = 'exp-' + crypto.createHash('sha256').update(`${norm}|${scope.trim()}`).digest('hex').slice(0, 12); const card = { id, statement: norm, scope: scope.trim(), sourceIds: [...new Set(sourceIds)], status: 'candidate', createdAt: now, updatedAt: now };
    v.cards.push(card); this.#save(v); return { ok: true, duplicate: false, card: { ...card } };
  }
  /** Edit only an unconfirmed candidate; active/disabled cards must not silently change their rule text. */
  updateCandidate(id, { statement = '', scope = '' } = {}) { const v=this.#load(), c=v.cards.find((x) => x.id === id); if (!c) throw Object.assign(new Error('没有这张经验卡'), { code: 'E_EXPERIENCE_NOT_FOUND' }); if (c.status !== 'candidate') throw Object.assign(new Error('只有候选（未生效）经验卡可以编辑；已生效或已停用卡请先停用/删除后重新创建。'), { code: 'E_EXPERIENCE_ONLY_CANDIDATE_EDIT' }); const text=String(statement || '').trim().replace(/\s+/g,' '); if (!text || [...text].length > 180 || /[\0\r\n]/.test(String(statement || ''))) throw Object.assign(new Error('经验句必须为1–180字符单行文本'), { code: 'E_EXPERIENCE_ARGUMENT' }); if (typeof scope !== 'string' || [...scope].length > 120) throw Object.assign(new Error('适用范围最多120字符'), { code: 'E_EXPERIENCE_ARGUMENT' }); const sc=scope.trim(); if (v.cards.some((x) => x.id !== id && x.statement === text && x.scope === sc)) throw Object.assign(new Error('已有相同原则和范围的其它经验卡，未保存修改'), { code: 'E_EXPERIENCE_DUPLICATE' }); c.statement=text; c.scope=sc; c.updatedAt=this.clock().toISOString(); this.#save(v); return { ok: true, card: { ...c } }; }
  confirm(id) { const v = this.#load(), c = v.cards.find((x) => x.id === id); if (!c) throw Object.assign(new Error('没有这张经验卡'), { code: 'E_EXPERIENCE_NOT_FOUND' }); if (c.status !== 'active') { const now = this.clock().toISOString(); c.status = 'active'; c.confirmedAt = now; c.updatedAt = now; this.#save(v); } return { ok: true, card: { ...c } }; }
  disable(id) { const v = this.#load(), c = v.cards.find((x) => x.id === id); if (!c) throw Object.assign(new Error('没有这张经验卡'), { code: 'E_EXPERIENCE_NOT_FOUND' }); if (c.status !== 'disabled') { const now = this.clock().toISOString(); c.status = 'disabled'; c.disabledAt = now; c.updatedAt = now; this.#save(v); } return { ok: true, card: { ...c } }; }
  /** Permanent local deletion. Callers/UI must only offer this for an explicitly disabled card with a second confirmation. */
  remove(id) { const v=this.#load(), i=v.cards.findIndex((x) => x.id === id); if (i < 0) throw Object.assign(new Error('没有这张经验卡'), { code: 'E_EXPERIENCE_NOT_FOUND' }); const card=v.cards[i]; v.cards.splice(i, 1); this.#save(v); return { ok: true, deleted: true, card: { ...card } }; }
  find({ query = '', limit = 2 } = {}) {
    const tokens = String(query || '').toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 12); const max = Math.max(1, Math.min(5, Number.isInteger(Number(limit)) ? Number(limit) : 2));
    const rows = this.#load().cards.filter((c) => c.status === 'active').map((c) => { const hay = `${c.statement} ${c.scope}`.toLowerCase(); return { card: c, score: tokens.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0) }; }).filter((x) => !tokens.length || x.score > 0).sort((a, b) => b.score - a.score || String(b.card.confirmedAt || '').localeCompare(String(a.card.confirmedAt || '')));
    return { ok: true, query: String(query || '').slice(0, 120), total: rows.length, cards: rows.slice(0, max).map((x) => ({ id: x.card.id, statement: x.card.statement, scope: x.card.scope, sourceIds: x.card.sourceIds, confirmedAt: x.card.confirmedAt })) };
  }
}
