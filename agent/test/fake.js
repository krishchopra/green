// A made-up Questrade: made-up people, holdings and prices, answering the way its documentation describes.
import { DAY, WEEK } from '../time.js';

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
export const NOW = Date.parse('2026-12-28T17:00:00Z'); // a Monday, noon in New York

export const BOOK = {
  AAA: { id: 1, last: 159, f: i => 100 + i * 0.4, description: 'AAA INC', sector: 'Technology', cap: 5e10, pe: 20 },
  // Long rise, then a mild dip back to its averages.
  DIP: { id: 2, f: i => (i < 176 ? 100 + i * 0.5 : 188 - (i - 176) * 2.2), description: 'DIP CORP', sector: 'Technology', cap: 4e10, pe: 18 },
  MICO: { id: 3, f: i => 400 - i, description: 'MICO TECHNOLOGY INC', industry: 'Semiconductors', cap: 9e10, pe: 9 },
  MICSM: { id: 4, f: i => 50 + i * 0.1, description: 'MICO SMALLER HOLDINGS', sector: 'Industrials', cap: 1e8 },
  MCU: { id: 5, f: i => 30 + i * 0.01, description: 'DIREXION DAILY MICO BULL 2X SHARES', type: 'Stock' },
  'VFV.TO': { id: 6, f: i => 100 + i * 0.3, description: 'VANGUARD S&P 500 INDEX ETF', currency: 'CAD' },
  SGOV: { id: 7, f: () => 100, description: 'ISHARES 0-3 MONTH TREASURY BOND ETF' },
  NVDA: { id: 8, f: i => 50 + i * 0.5, description: 'NVIDIA CORP', industry: 'Semiconductors', cap: 4e12, pe: 35 },
};
const byId = new Map(Object.entries(BOOK).map(([s, x]) => [x.id, { s, ...x }]));
const detail = (s, x) => ({ symbol: s, symbolId: x.id, description: x.description, securityType: 'Stock', currency: x.currency || 'USD', isQuotable: true, industrySector: x.sector || '', industryGroup: x.industry || '', marketCap: x.cap, outstandingShares: x.cap / x.f(179), pe: x.pe, eps: 5, yield: 1, highPrice52: x.f(179) * 1.1, lowPrice52: x.f(179) * 0.7, prevDayClosePrice: x.f(179) });
const candles = (x, interval) => {
  const n = interval === 'OneWeek' ? 180 : 45, step = interval === 'OneWeek' ? WEEK : DAY, last = interval === 'OneWeek' ? Date.parse('2026-12-28T05:00:00Z') : Date.parse('2026-12-28T05:00:00Z');
  return Array.from({ length: n }, (_, i) => {
    const w = interval === 'OneWeek' ? i : 179 - (n - 1 - i) / 7, c = x.f(w), o = x.f(Math.max(0, w - 1));
    return { start: new Date(last - (n - 1 - i) * step).toISOString(), open: o, close: c, high: Math.max(o, c) * 1.02, low: Math.min(o, c) * 0.98, volume: 1 };
  }).filter(c => interval === 'OneWeek' || ![0, 6].includes(new Date(c.start).getUTCDay()));
};

export function fake({ positions, tokens = ['first'], cash = 0 } = {}) {
  const log = [], state = { valid: tokens[0], n: 0, access: null };
  const hold = positions || { TFSA: [['MCU', 200, 20]], Margin: [['DIP', 20, 150], ['SGOV', 40, 100]] };
  const names = Object.keys(hold);
  async function fetch(url, init = {}) {
    const u = new URL(url), p = u.pathname; log.push(p);
    if (u.hostname === 'login.questrade.com') {
      const t = new URLSearchParams(init.body).get('refresh_token');
      await new Promise(r => setTimeout(r, 5));
      if (t !== state.valid) return json({ error: 'bad' }, 400);
      state.valid = `next${++state.n}`; state.access = `access${state.n}`;
      return json({ access_token: state.access, refresh_token: state.valid, api_server: 'https://api01.iq.questrade.com/', expires_in: 1800, token_type: 'Bearer' });
    }
    if (init.headers?.authorization !== `Bearer ${state.access}`) return json({ code: 1017 }, 401);
    if (p === '/v1/accounts') return json({ accounts: names.map((n, i) => ({ type: n, number: `9000${i}`, status: 'Active' })) });
    const acct = p.match(/accounts\/9000(\d)\/(\w+)/);
    if (acct?.[2] === 'positions') return json({ positions: hold[names[acct[1]]].map(([s, q, avg]) => ({ symbol: s, symbolId: BOOK[s].id, openQuantity: q, averageEntryPrice: avg, currentMarketValue: q * BOOK[s].f(179) })) });
    if (acct?.[2] === 'balances') return json({ perCurrencyBalances: [{ currency: 'CAD', cash: 0, totalEquity: 0 }, { currency: 'USD', cash, totalEquity: 1000 }], combinedBalances: [{ currency: 'CAD', totalEquity: 1400 }, { currency: 'USD', totalEquity: 1000 }] });
    if (p === '/v1/symbols/search') return json({ symbols: Object.entries(BOOK).filter(([, x]) => x.description.includes(u.searchParams.get('prefix'))).map(([s, x]) => ({ symbol: s, symbolId: x.id, description: x.description, securityType: 'Stock', isQuotable: true })) });
    if (p === '/v1/symbols') {
      const want = u.searchParams.get('names')?.split(',') || u.searchParams.get('ids').split(',').map(i => byId.get(+i)?.s);
      return json({ symbols: want.filter(s => BOOK[s]).map(s => detail(s, BOOK[s])) });
    }
    if (p === '/v1/markets/quotes') return json({ quotes: u.searchParams.get('ids').split(',').map(i => { const x = byId.get(+i), l = x.f(179); return { symbol: x.s, symbolId: x.id, lastTradePrice: l, bidPrice: l, askPrice: l, openPrice: l, highPrice: l, lowPrice: l, lastTradeTime: '2026-12-28T11:59:00.000000-05:00', delay: 0, isHalted: false }; }) });
    const c = p.match(/markets\/candles\/(\d+)/);
    if (c) return json({ candles: candles(byId.get(+c[1]), u.searchParams.get('interval')) });
    return json({}, 404);
  }
  return { fetch, log, state };
}

// Stands in for Claude: runs the given tool calls, then replies with whatever `reply` makes of the results.
export function claude(calls, reply = r => JSON.stringify(r)) {
  const seen = [];
  return { seen, messages: { async create(req) {
    seen.push(structuredClone(req));
    const last = req.messages.at(-1).content;
    if (Array.isArray(last) && last[0].type === 'tool_result') return { stop_reason: 'end_turn', content: [{ type: 'text', text: reply(last.map(x => (x.is_error ? { error: x.content } : JSON.parse(x.content)))) }] };
    if (!calls.length) return { stop_reason: 'end_turn', content: [{ type: 'text', text: reply([]) }] };
    return { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 'x' }, ...calls.map(([name, input], i) => ({ type: 'tool_use', id: `t${i}`, name, input }))] };
  } } };
}
