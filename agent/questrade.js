// Reads one person's accounts and prices through Questrade's personal API (questrade.com/api/documentation).
// Read only: Questrade doesn't let personal apps place orders.
import { withLock } from './store.js';
import { DAY, WEEK } from './time.js';

const LOGIN = 'https://login.questrade.com/oauth2/token';
export class Relink extends Error { constructor() { super('Questrade needs to be linked again'); this.code = 'relink'; } }
const iso = t => encodeURIComponent(new Date(t).toISOString().replace(/\.\d+Z$/, '+00:00'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The token reply names the server to call. Only ever send the token to Questrade.
const server = u => { const x = new URL(u); if (x.protocol !== 'https:' || !/(^|\.)questrade\.com$/.test(x.hostname)) throw new Error('unexpected Questrade server'); return x.origin; };

export function questrade({ store, id, fetch = globalThis.fetch, gap = 65 }) {
  const key = 'token:' + id;
  let next = 0;

  // Each refresh token works once, and the reply holds the next one. Save it before doing anything else.
  async function access(stale) {
    const good = t => t?.access && t.access !== stale && t.exp > Date.now() + 3e4;
    let t = await store.get(key);
    if (good(t)) return t;
    return withLock(store, key, async () => {
      t = await store.get(key);
      if (good(t)) return t;
      if (!t?.refresh) throw new Relink();
      const res = await fetch(LOGIN, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh }) });
      if (res.status === 400 || res.status === 401) throw new Relink();
      if (!res.ok) throw new Error(`Questrade sign-in failed (${res.status})`);
      const r = await res.json();
      const n = { refresh: r.refresh_token, access: r.access_token, server: server(r.api_server), exp: Date.now() + r.expires_in * 1000 };
      await store.put(key, n);
      return n;
    });
  }

  async function get(path) {
    let stale;
    for (let n = 0; ; n++) {
      const t = await access(stale), at = Math.max(Date.now(), next); next = at + gap; // about 15 a second; Questrade allows 20
      if (at > Date.now()) await sleep(at - Date.now());
      const res = await fetch(`${t.server}/v1/${path}`, { headers: { authorization: `Bearer ${t.access}` } });
      if (res.ok) return res.json();
      if (n < 2 && res.status === 401) { stale = t.access; continue; }
      if (n < 3 && (res.status === 429 || res.status >= 500)) { await sleep(700 * 2 ** n); continue; }
      throw Object.assign(new Error(`Questrade couldn't answer (${res.status})`), { status: res.status });
    }
  }
  // One unknown symbol can fail a whole batch, so split until it is alone.
  async function batch(list, load) {
    if (!list.length) return [];
    if (list.length > 50) return [...(await batch(list.slice(0, 50), load)), ...(await batch(list.slice(50), load))];
    try { return await load(list); }
    catch (e) {
      if (!(e.status >= 400 && e.status < 500) || e.status === 401 || e.status === 429) throw e;
      if (list.length === 1) return [];
      const m = list.length >> 1;
      return [...(await batch(list.slice(0, m), load)), ...(await batch(list.slice(m), load))];
    }
  }
  const candles = async (sid, interval, span) => ((await get(`markets/candles/${sid}?startTime=${iso(Date.now() - span)}&endTime=${iso(Date.now())}&interval=${interval}`)).candles || [])
    .map(c => ({ t: Date.parse(c.start), open: c.open, high: c.high, low: c.low, close: c.close }));

  return {
    refresh: () => access(),
    async accounts() { return ((await get('accounts')).accounts || []).filter(a => a.status === 'Active').map(a => ({ id: a.number, name: a.type })); },
    async positions(a) {
      return ((await get(`accounts/${a}/positions`)).positions || []).filter(p => p.openQuantity).map(p => ({ symbol: p.symbol, sid: p.symbolId, qty: p.openQuantity, avg: p.averageEntryPrice, value: p.currentMarketValue }));
    },
    async balances(a) {
      const b = await get(`accounts/${a}/balances`), of = (l, c) => (l || []).find(x => x.currency === c) || {};
      return { cash: { USD: of(b.perCurrencyBalances, 'USD').cash || 0, CAD: of(b.perCurrencyBalances, 'CAD').cash || 0 }, equity: { USD: of(b.combinedBalances, 'USD').totalEquity, CAD: of(b.combinedBalances, 'CAD').totalEquity } };
    },
    symbols: names => batch([...new Set(names)], async l => (await get(`symbols?names=${l.map(encodeURIComponent).join(',')}`)).symbols || []),
    symbolsById: ids => batch([...new Set(ids)], async l => (await get(`symbols?ids=${l.join(',')}`)).symbols || []),
    quotes: ids => batch([...new Set(ids)], async l => (await get(`markets/quotes?ids=${l.join(',')}`)).quotes || []),
    search: async word => (await get(`symbols/search?prefix=${encodeURIComponent(word)}`)).symbols || [],
    weekly: sid => candles(sid, 'OneWeek', 180 * WEEK),
    daily: sid => candles(sid, 'OneDay', 65 * DAY),
  };
}
