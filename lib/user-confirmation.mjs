/** Host-side quote grounding for explicit user acceptance. Never trusts model-authored "user said" text. */
export function latestExplicitUserMessageText(events) {
  if (!Array.isArray(events)) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type !== 'user/message') continue;
    const data = event.data || {};
    const sourceKind = data.source?.kind;
    if (sourceKind && sourceKind !== 'user') continue;
    const content = Array.isArray(data.content) ? data.content : Array.isArray(data.message?.content) ? data.message.content : [];
    const text = content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n').trim();
    if (!text) continue;
    if (/^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/i.test(text)) continue;
    return text;
  }
  return null;
}

export function normalizeAcceptanceQuote(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** accepted=true requires a non-empty literal fragment of the latest actual user message; system reminders never count. */
export function verifyUserAcceptanceQuote(events, quote) {
  const normalizedQuote = normalizeAcceptanceQuote(quote);
  if (!normalizedQuote) return { ok: false, code: 'E_USER_ACCEPTANCE_QUOTE_REQUIRED', error: 'pm_record_user_review accepted=true requires userAcceptanceQuote: a literal short quote from the user\'s most recent explicit message accepting the shown final result. No review was recorded.' };
  const message = latestExplicitUserMessageText(events);
  if (!message) return { ok: false, code: 'E_USER_ACCEPTANCE_CONTEXT_UNAVAILABLE', error: 'Cannot verify user acceptance from the current session events: no explicit user message is available. No review was recorded.' };
  if (!normalizeAcceptanceQuote(message).includes(normalizedQuote)) return { ok: false, code: 'E_USER_ACCEPTANCE_QUOTE_MISMATCH', error: 'userAcceptanceQuote is not a literal fragment of the user\'s most recent explicit message. Do not invent or paraphrase user acceptance; quote the user\'s actual words or wait for their explicit acceptance. No review was recorded.' };
  return { ok: true, matched: true, normalizedQuoteLength: normalizedQuote.length, quote: String(quote).trim().slice(0, 500) };
}
