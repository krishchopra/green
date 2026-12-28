// Loads one person's raw Questrade data and hands it to the shared rules in app/core.js,
// which build the same picture the dashboard draws.
import * as core from '../app/core.js';
import sp500 from '../app/sp500.json' with { type: 'json' };
import { WEEK, ny } from './time.js';

// Large chip and memory names for the daily movers, the same list as the dashboard. Not anyone's holdings.
export const CHIPS = ['NVDA', 'AMD', 'AVGO', 'TSM', 'ASML', 'MU', 'SNDK', 'WDC', 'STX', 'INTC', 'QCOM', 'MRVL', 'LRCX', 'AMAT', 'KLAC', 'ARM', 'SMH', 'DRAM'];

// Move in the latest session, from daily candles, so it is right before the open and on weekends too.
// `before` (a New York date) leaves out a session that is under way or about to start.
export function lastSession(daily, before) {
  const c = daily.filter(x => x.close > 0 && (!before || ny(x.t).date < before));
  return c.length < 2 ? null : { date: ny(c.at(-1).t).date, change: (c.at(-1).close / c.at(-2).close - 1) * 100, close: c.at(-1).close };
}
const quoteOf = (m, x) => ({
  symbol: m.symbol, uuid: m.symbolId, currency: m.currency, last: x?.lastTradePrice ?? x?.lastTradePriceTrHrs ?? m.prevDayClosePrice, bid: x?.bidPrice, ask: x?.askPrice, open: x?.openPrice, high: x?.highPrice, low: x?.lowPrice,
  high52: m.highPrice52, low52: m.lowPrice52, pe: m.pe, eps: m.eps, yield: m.yield, cap: m.marketCap, shares: m.outstandingShares, time: Date.parse(x?.lastTradeTime) || undefined, delayed: !!x?.delay, halted: !!x?.isHalted,
});
const isOption = p => /\d{2}[A-Z][a-z]{2}\d{2}[CP]/.test(p);

export function picture(user, q) {
  const settings = { ...core.DEFAULTS, ...user.settings }, meta = new Map(), quotes = new Map(), candles = new Map(), records = new Map(), daily = new Map();
  let accounts, rate, options = [];

  async function price(list) {
    for (const s of list) meta.set(s.symbol, { ...s, industry: s.industryGroup || s.industrySubGroup, sector: s.industrySector });
    const live = new Map((await q.quotes(list.filter(s => s.isQuotable !== false).map(s => s.symbolId))).map(x => [x.symbolId, x]));
    for (const s of list) { const x = quoteOf(s, live.get(s.symbolId)); if (x.last > 0) quotes.set(s.symbol, x); }
  }
  async function learn(names) {
    const need = [...new Set(names)].filter(n => n && !meta.has(n));
    if (need.length) await price(await q.symbols(need));
  }
  // "2X MICRON" names a company, not a ticker. Take the largest listed company with that word in its name.
  async function company(word) {
    await learn([word]);
    if (meta.has(word) || meta.has('under:' + word)) return;
    const re = new RegExp(`\\b${word.replace(/[^A-Z0-9]/gi, '.')}\\b`, 'i'), hits = (await q.search(word)).filter(s => s.securityType === 'Stock' && s.isQuotable !== false && re.test(s.description || '')).slice(0, 10);
    const best = hits.length ? (await q.symbolsById(hits.map(h => h.symbolId))).sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0))[0] : null;
    if (best) { await price([best]); meta.set('under:' + word, meta.get(best.symbol)); }
  }
  async function chart(symbol) {
    const x = quotes.get(symbol);
    if (!x || candles.has(x.uuid)) return;
    const [weekly, d] = await Promise.all([q.weekly(x.uuid), q.daily(x.uuid)]);
    if (!x.time && d.length) x.time = d.at(-1).t; // no live quote: the price is the last close
    candles.set(x.uuid, { weekly, daily: d });
    records.set(symbol, core.summarize([core.history(weekly)]));
  }
  // Everything needed to judge these symbols: their funds' underlying stocks, then charts.
  async function study(symbols) {
    await learn(symbols);
    const words = [...new Set(symbols.map(s => core.readLeverage(s, meta.get(s)?.description)?.under).filter(Boolean))];
    for (const w of words) await company(w);
    const keys = [...new Set(symbols.map(s => core.leverOf(meta, s)?.under || s))];
    await Promise.all(keys.filter(k => core.themeFor(meta, k) !== 'Cash and T-bills').map(chart));
  }
  const build = (extra = []) => core.buildPicture({ accounts, outside: user.outside, watch: [...(user.watch || []), ...extra], quotes, meta, candles, records, rate, settings });

  let loading;
  const load = () => (loading ??= (async () => {
    const list = await q.accounts(), n = {}, seen = {};
    for (const a of list) n[a.name] = (n[a.name] || 0) + 1;
    accounts = await Promise.all(list.map(async a => {
      // Accounts are known by type only, so account numbers never reach Claude or a text.
      const name = n[a.name] > 1 ? `${a.name} ${(seen[a.name] = (seen[a.name] || 0) + 1)}` : a.name, [pos, bal] = await Promise.all([q.positions(a.id), q.balances(a.id)]);
      return { id: name, name, pos, bal };
    }));
    const r = accounts.find(a => a.bal.equity.USD > 0 && a.bal.equity.CAD > 0);
    rate = r ? r.bal.equity.CAD / r.bal.equity.USD : null;
    for (const a of accounts) {
      a.bal.cashUsd = a.bal.cash.USD + (rate ? a.bal.cash.CAD / rate : 0);
      options.push(...a.pos.filter(p => isOption(p.symbol)).map(p => p.symbol)); a.pos = a.pos.filter(p => !isOption(p.symbol));
    }
    await study([...accounts.flatMap(a => a.pos.map(p => p.symbol)), ...(user.outside || []).map(o => o.symbol), ...(user.watch || [])]);
  })());

  return {
    user, settings,
    async all() { await load(); return { ...build(), accounts, rate, options }; },
    async stock(symbol) { await load(); await study([symbol]); return build([symbol]).stocks.find(s => s.symbol === symbol) || null; },
    // Latest session's move for each symbol, funds measured on their own price.
    async moves(symbols, before) {
      await learn(symbols);
      return (await Promise.all(symbols.map(async symbol => {
        const x = quotes.get(symbol); if (!x) return null;
        if (!daily.has(symbol)) daily.set(symbol, candles.get(x.uuid)?.daily || (await q.daily(x.uuid)));
        const s = lastSession(daily.get(symbol), before); return s && { symbol, ...s };
      }))).filter(Boolean);
    },
    // The same two steps as the dashboard's scan. The first uses last closes, which saves Questrade's limited live quotes for the finalists.
    async scan() {
      await load();
      const p = build(), info = await q.symbols(sp500.map(c => c.s)), closes = new Map(info.map(s => [s.symbol, quoteOf(s)]));
      const own = new Set(p.stocks.flatMap(s => [s.symbol, s.key])), first = core.screen(sp500, closes, p.ex, own, settings);
      await price(info.filter(s => first.picks.some(x => x.symbol === s.symbol)));
      const charted = (await Promise.all(first.picks.map(async x => {
        const quote = quotes.get(x.symbol); if (!quote) return null;
        const weekly = await q.weekly(quote.uuid);
        return { ...x, quote, a: core.analyze({ weekly: core.withLive(weekly, quote, WEEK), quote }) };
      }))).filter(Boolean);
      return { priced: first.priced, passed: first.passed, charted: charted.length, items: core.finds(charted, p.ex) };
    },
  };
}
