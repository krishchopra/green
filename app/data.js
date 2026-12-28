// Talks to the viewer's own Questrade connector, paces calls, and keeps a small cache in this browser.
// Nothing here knows whose account it is reading.
import { mergeCandles } from './core.js';

export const SERVER = 'Questrade';
export const DAY = 864e5, WEEK = 7 * DAY;
// Questrade allows 50 reads a minute and 1,000 an hour for each person, across every tool they use.
const PER_MIN = 40, PER_HOUR = 800;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('green:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('green:' + k, JSON.stringify(v)); } catch { /* storage full or blocked: carry on without it */ } },
};
export { store };

const wait = ms => new Promise(r => setTimeout(r, ms));
export const num = v => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
  return isFinite(n) ? n : null;
};

export function unpack(res) {
  let p = res?.payload;
  if (p == null) p = res?.content?.find?.(c => c.type === 'text')?.text;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { /* plain text */ } }
  return p;
}

export function makeClient(mcp, { onWait = () => {} } = {}) {
  let stamps = (store.get('stamps') || []).filter(t => t > Date.now() - 36e5), chain = Promise.resolve();
  const slot = () => (chain = chain.then(async () => {
    for (;;) {
      const now = Date.now();
      stamps = stamps.filter(t => t > now - 36e5);
      const min = stamps.filter(t => t > now - 6e4);
      const until = stamps.length >= PER_HOUR ? stamps[0] + 36e5 : min.length >= PER_MIN ? min[0] + 6e4 : 0;
      if (until <= now) break;
      onWait(Math.ceil((until - now) / 1000));
      await wait(Math.min(until - now + 50, 5000));
    }
    onWait(0);
    stamps.push(Date.now()); store.set('stamps', stamps);
  }));

  async function read(tool, input) {
    await slot();
    try { return unpack(await mcp.callTool(SERVER, tool, input)); }
    catch (e) {
      if (!e?.retryable) throw e;
      await wait(e.retryAfterMs || 800 + Math.random() * 1200);
      await slot();
      return unpack(await mcp.callTool(SERVER, tool, input));
    }
  }

  const iso = t => new Date(t).toISOString().slice(0, 10);
  async function page(uuid, granularity, from, to) {
    const p = await read('get_historical_data', { securityUuid: uuid, granularity, from: iso(from), to: iso(to) });
    return (p?.candles || []).map(c => ({ t: Date.parse(c.start), open: c.open, high: c.high, low: c.low, close: c.close })).filter(c => isFinite(c.t));
  }
  const pack = c => c.map(x => [x.t, x.open, x.high, x.low, x.close]);
  const open = r => r.map(([t, o, h, l, c]) => ({ t, open: o, high: h, low: l, close: c }));
  async function cached(key, maxAge, load) {
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < maxAge) return open(hit.rows);
    const c = await load();
    if (c.length) store.set(key, { at: Date.now(), rows: pack(c) });
    return c;
  }

  return {
    async accounts() { return (await read('list_accounts', {}))?.accounts || []; },
    async positions(id) {
      return ((await read('get_positions', { accountId: id }))?.positions || []).map(p => ({
        symbol: p.instrument, uuid: p.id, qty: (p.side === 'sell' ? -1 : 1) * Math.abs(num(p.qty) || 0), avg: num(p.avgPrice),
      }));
    },
    async balances(id) {
      const p = await read('get_balances', { accountId: id }), b = p?.balances || {}, m = (o, k) => num(o?.[k]);
      return {
        cash: { USD: m(b.cash, 'usd') || 0, CAD: m(b.cash, 'cad') || 0 }, cashUsd: m(b.cash, 'combinedUsd') || 0,
        equityUsd: m(b.totalEquity, 'combinedUsd') || 0, equityCad: m(b.totalEquity, 'combinedCad') || 0,
        dayUsd: m(p?.profit?.dayPnl, 'combinedUsd'), openUsd: m(p?.profit?.openPnl, 'combinedUsd'),
      };
    },
    async watchlist() {
      const lists = (await read('list_watchlists', {}))?.watchlists || [], out = [];
      for (const l of lists.slice(0, 4)) {
        const w = await read('get_watchlist', { watchlistId: l.id, includeQuotes: false });
        for (const s of w?.securities || []) if (s.isQuotable !== false) out.push({ symbol: s.symbol, description: s.description });
      }
      return out;
    },
    // One bad symbol can sink a whole batch, so split and retry until it is alone.
    async quotes(symbols, onBatch = () => {}) {
      const out = new Map();
      const go = async list => {
        if (!list.length) return;
        try {
          for (const q of (await read('get_quotes', { symbols: list }))?.quotes || []) out.set(q.symbol, {
            symbol: q.symbol, uuid: q.securityUuid, currency: q.currency, last: num(q.lastPrice), bid: num(q.bidPrice), ask: num(q.askPrice),
            open: num(q.openPrice), high: num(q.highPrice), low: num(q.lowPrice), high52: num(q.highPrice52Weeks), low52: num(q.lowPrice52Weeks),
            change: num(q.priceChangePercent), pe: num(q.peRatio), eps: num(q.eps), yield: num(q.dividendYield), volume: num(q.volume),
            avgVolume: num(q.averageVolume20Days), shares: num(q.sharesOutstanding), exDiv: q.lastExDividendDate, market: q.marketState, isOpen: q.isTradingHour === true,
            time: Date.parse(q.lastTradeTime) || null,
          });
        } catch (e) {
          if (e?.code !== 'tool_error' || list.length === 1) { if (e?.code !== 'tool_error') throw e; return; }
          const m = list.length >> 1; await go(list.slice(0, m)); await go(list.slice(m));
        }
      };
      const ok = [...new Set(symbols)].filter(s => /^[A-Za-z0-9.:-]{1,32}$/.test(s));
      for (let i = 0; i < ok.length; i += 20) { onBatch(i, ok.length); await go(ok.slice(i, i + 20)); }
      return out;
    },
    async meta(symbol) {
      const hit = store.get('m:' + symbol);
      if (hit && Date.now() - hit.at < 60 * DAY) return hit.v;
      const r = (await read('search_symbols', { query: symbol, limit: 5 }))?.results || [];
      const s = r.find(x => x.symbol === symbol) || r[0];
      const v = s ? { symbol: s.symbol, description: s.description, sector: s.sector, industry: s.industryGroup } : null;
      if (v) store.set('m:' + symbol, { at: Date.now(), v });
      return v;
    },
    weekly: uuid => cached('w:' + uuid, 12 * 36e5, () => page(uuid, '1wk', Date.now() - 42 * WEEK, Date.now())),
    daily: uuid => cached('d:' + uuid, 12 * 36e5, () => page(uuid, '1d', Date.now() - 62 * DAY, Date.now())),
    // Four older pages, overlapping, for charts and the rule check. About three and a half years in all.
    older: uuid => cached('o:' + uuid, 21 * DAY, async () => {
      const pages = [];
      for (let k = 1; k <= 4; k++) {
        const p = await page(uuid, '1wk', Date.now() - (k * 35 + 39) * WEEK, Date.now() - k * 35 * WEEK);
        pages.push(p);
        if (!p.length) break; // listed after this date
      }
      return mergeCandles(...pages);
    }),
    // Sends an approval request to the Questrade app. Never retried: a failed reply doesn't prove it wasn't sent.
    async order(input) { return unpack(await mcp.callTool(SERVER, 'create_order_instruction', input, { cache: false })); },
    instruction: id => read('get_instruction', { instructionId: id }),
  };
}

export function explain(e) {
  switch (e?.code) {
    case 'needs_reauth': return 'Your Questrade sign-in has expired. Reconnect Questrade in claude.ai under Settings, Connectors, then refresh.';
    case 'server_not_connected': case 'server_not_found': return 'Questrade isn’t connected. Add it in claude.ai under Settings, Connectors, then refresh.';
    case 'selection_required': return 'You have more than one Questrade connector. Choose one when Claude asks, then refresh.';
    case 'approval_required': case 'not_in_manifest': return 'This page needs your permission to read Questrade. Refresh and choose Allow.';
    case 'blocked_by_policy': return 'This Questrade tool isn’t available to this page.';
    case 'rate_limited': return 'Questrade is limiting requests. Wait a minute, then refresh.';
    case 'server_unavailable': return 'Questrade isn’t answering right now. Try again in a minute.';
    default: return e?.message ? `Questrade said: ${String(e.message).slice(0, 200)}` : 'Something went wrong reading Questrade.';
  }
}
