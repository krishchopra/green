// Analysis rules. Pure functions only: no network, no page, no saved data.
// The dashboard uses this file today and the texting agent should import the same one,
// so the two can never disagree about a buy zone.

export const HOLD_WEEKS = 13;
export const STATES = {
  pullback: { label: 'Pullback in an uptrend', rank: 0 },
  uptrend: { label: 'Uptrend', rank: 1 },
  stretched: { label: 'Stretched', rank: 2 },
  turning: { label: 'Trying to turn', rank: 3 },
  downtrend: { label: 'Downtrend', rank: 4 },
  unknown: { label: 'Too new to judge', rank: 5 },
};

/* ---------- small maths ---------- */
export const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
export const median = a => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const sma = (v, n, end = v.length) => (end < n ? null : mean(v.slice(end - n, end)));

// Wilder's RSI. Needs n + 1 closes; steadier with about 40.
export function rsi(closes, n = 14) {
  if (closes.length <= n) return null;
  let up = 0, down = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) { up += g / n; down += l / n; }
    else { up = (up * (n - 1) + g) / n; down = (down * (n - 1) + l) / n; }
  }
  if (down === 0) return up === 0 ? 50 : 100;
  return 100 - 100 / (1 + up / down);
}

// Average true range (Wilder), in price units.
export function atr(c, n = 14) {
  if (c.length <= n) return null;
  let a = 0;
  for (let i = 1; i < c.length; i++) {
    const p = c[i - 1].close;
    const tr = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - p), Math.abs(c[i].low - p));
    a = i <= n ? a + tr / n : (a * (n - 1) + tr) / n;
  }
  return a;
}

// Support: a low that stayed the lowest for `span` candles on both sides, within the last `back` candles.
export function supports(c, span = 2, back = 40) {
  const out = [];
  for (let i = Math.max(span, c.length - back); i < c.length - span; i++) {
    const w = c.slice(i - span, i + span + 1);
    if (w.every(x => x.low >= c[i].low)) out.push(c[i].low);
  }
  return out;
}

/* ---------- candles ---------- */
// Joins pages of candles, drops repeats, sorts by time.
export function mergeCandles(...pages) {
  const m = new Map();
  for (const p of pages) for (const c of p || []) if (c && c.close > 0) m.set(c.t, c);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

// History can stop at the last finished week. Fold the live quote in so the averages are current.
export function withLive(candles, quote, spanMs) {
  if (!candles.length || !(quote?.last > 0)) return candles;
  const last = candles.at(-1), now = quote.time || Date.now();
  const hi = quote.high > 0 ? quote.high : quote.last, lo = quote.low > 0 ? quote.low : quote.last;
  if (now < last.t + spanMs)
    return [...candles.slice(0, -1), { ...last, close: quote.last, high: Math.max(last.high, hi), low: Math.min(last.low, lo) }];
  const steps = Math.floor((now - last.t) / spanMs);
  return [...candles, { t: last.t + steps * spanMs, open: quote.open || quote.last, high: Math.max(hi, quote.last), low: Math.min(lo, quote.last), close: quote.last }];
}

/* ---------- trend state and buy zone ---------- */
// Uses weekly candles up to index `end` only, so the history check runs exactly the live rule.
export function classify(weekly, end = weekly.length) {
  const c = weekly.slice(Math.max(0, end - 60), end), closes = c.map(x => x.close);
  const price = closes.at(-1), fast = sma(closes, 10), slow = sma(closes, 40), range = atr(c);
  const base = { price, fast, slow, range, zone: null, flip: null, wrongBelow: null };
  if (slow == null || range == null) return { ...base, state: 'unknown' };

  if (price < slow && price <= fast) return { ...base, state: 'downtrend', flip: { first: fast, full: slow } };
  if (price < slow || fast < slow) {
    const above = price >= slow, a = above ? slow : fast;
    const zone = above ? [a - range * 0.25, a + range * 0.5] : [a - range * 0.5, a + range * 0.25];
    return { ...base, state: 'turning', zone, tentative: true, wrongBelow: zone[0] - range * 0.5, flip: { first: slow, full: slow } };
  }
  const state = price <= fast ? 'pullback' : price > fast + 2 * range ? 'stretched' : 'uptrend';
  let top = state === 'pullback' ? Math.min(fast, price + range * 0.25) : fast + range * 0.25;
  let bottom = Math.max(slow, top - range);
  if (top - bottom < range * 0.25) bottom = top - range * 0.25; // the two averages are close together
  // A tested low inside the zone is a better floor than an average.
  const held = supports(c).filter(s => s > bottom && s < top - range * 0.25);
  if (held.length) bottom = Math.min(...held);
  return { ...base, state, zone: [bottom, top], support: held.length ? bottom : null, wrongBelow: Math.min(bottom, slow) - range * 0.5 };
}

export const inZone = a => !!a.zone && a.price >= a.zone[0] && a.price <= a.zone[1];

// Full reading for one stock. `daily` only adds evidence; it never changes the state.
export function analyze({ weekly, daily = [], quote = {} }) {
  const a = classify(weekly);
  if (a.price == null) return { ...a, state: 'unknown', inZone: false };
  const high = quote.high52, low = quote.low52;
  return {
    ...a,
    before: classify(weekly, weekly.length - 1).state, // the state one finished week ago
    inZone: inZone(a),
    rsi: rsi(daily.map(x => x.close)),
    atrPct: a.range ? a.range / a.price : null,
    fromHigh: high > 0 ? a.price / high - 1 : null,
    fromLow: low > 0 ? a.price / low - 1 : null,
    toZone: a.zone ? (a.price > a.zone[1] ? a.zone[1] / a.price - 1 : a.price < a.zone[0] ? a.zone[0] / a.price - 1 : 0) : null,
  };
}

/* ---------- leveraged funds ---------- */
// Widely held funds whose names don't say what they are. Public facts about funds, not anyone's holdings.
export const KNOWN = {
  TQQQ: { theme: 'Nasdaq-100', lev: 3, under: 'QQQ' }, SQQQ: { theme: 'Nasdaq-100', lev: -3, under: 'QQQ' },
  QLD: { theme: 'Nasdaq-100', lev: 2, under: 'QQQ' }, UPRO: { theme: 'Broad market', lev: 3, under: 'SPY' },
  SPXL: { theme: 'Broad market', lev: 3, under: 'SPY' }, SSO: { theme: 'Broad market', lev: 2, under: 'SPY' },
  SOXL: { theme: 'Chips and memory', lev: 3, under: 'SOXX' }, SOXS: { theme: 'Chips and memory', lev: -3, under: 'SOXX' },
  QQQ: { theme: 'Nasdaq-100', fund: true }, QQQM: { theme: 'Nasdaq-100', fund: true },
  SPY: { theme: 'Broad market', broad: true }, VOO: { theme: 'Broad market', broad: true }, IVV: { theme: 'Broad market', broad: true },
  VTI: { theme: 'Broad market', broad: true }, VT: { theme: 'Broad market', broad: true }, VXUS: { theme: 'Broad market', broad: true },
  'VFV.TO': { theme: 'Broad market', broad: true }, 'XEQT.TO': { theme: 'Broad market', broad: true }, 'VEQT.TO': { theme: 'Broad market', broad: true },
  SGOV: { theme: 'Cash and T-bills', cash: true }, BIL: { theme: 'Cash and T-bills', cash: true }, 'CASH.TO': { theme: 'Cash and T-bills', cash: true },
  SOXX: { theme: 'Chips and memory', fund: true }, SMH: { theme: 'Chips and memory', fund: true }, DRAM: { theme: 'Chips and memory', fund: true },
};
// A fund that holds many companies. The one-stock limit doesn't apply to it; theme and leverage limits do.
export const isBasket = sym => !!KNOWN[sym] && !KNOWN[sym].lev;
const home = sym => (/\.(TO|V|NE|CN)$/.test(sym) ? 'CAD' : 'USD');
const NOISE = new Set(('LEVERAGE SHARES SHARE DAILY ETF ETFS BULL BEAR LONG SHORT INVERSE TARGET TRUST TR INC CORP USD CAD THE OF FUND FDS PROSHARES DIREXION ' +
  'GRANITESHARES ROUNDHILL T-REX TRADR DEFIANCE ULTRA ULTRAPRO ULTRASHORT LONGPOINT ASSET MANAGEMENT SAVVYLONG SAVVYSHORT BETAPRO GLOBAL X INVESTMENTS CANADA LEVERAGED SHS ' +
  'SERIES PORTFOLIOS PORTFOLIO MICROSECTORS INDEX').split(' '));

// Reads a fund's name for its daily multiple and what it follows. Returns null for ordinary stocks and funds.
export function readLeverage(symbol, description = '') {
  const k = KNOWN[symbol];
  if (k) return k.lev ? { lev: k.lev, under: k.under } : null;
  const d = description.toUpperCase();
  const x = d.match(/(?:^|\s)-?(\d(?:\.\d+)?)X\b/);
  let lev = x ? +x[1] : /\bULTRAPRO\b/.test(d) ? 3 : /\b(ULTRA|ULTRASHORT)\b/.test(d) && /PROSHARES/.test(d) ? 2 : 0;
  if (!(lev > 1) && !/\b(INVERSE|BEAR)\b/.test(d)) return null;
  if (!lev) lev = 1;
  if (/\b(SHORT|BEAR|INVERSE|ULTRASHORT|SAVVYSHORT)\b|-\dX/.test(d)) lev = -lev;
  const words = d.replace(/-?\b\d(?:\.\d+)?X\b/g, ' ').split(/[^A-Z0-9.&-]+/).filter(w => w && !NOISE.has(w));
  return { lev, under: words.length ? words[0] : null };
}

export function themeOf(symbol, meta = {}, underMeta) {
  if (KNOWN[symbol]) return KNOWN[symbol].theme;
  if (underMeta) return underMeta;
  const d = (meta.description || '').toUpperCase();
  if (/SEMICONDUCTOR/i.test(meta.industry || '') || /SEMICONDUCTOR|MEMORY/.test(d)) return 'Chips and memory';
  if (/T-BILL|TREASURY BILL|0-3 MONTH|HIGH INTEREST SAVINGS/.test(d)) return 'Cash and T-bills';
  if (/NASDAQ[- ]?100/.test(d)) return 'Nasdaq-100';
  if (/S&P 500|TOTAL (STOCK|WORLD|INTL)|ALL-EQUITY|ALL EQUITY|MSCI WORLD/.test(d)) return 'Broad market';
  // Questrade writes CommunicationServices; the scan list writes Communication Services.
  return meta.sector && meta.sector !== 'Undefined' ? meta.sector.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^Healthcare$/, 'Health Care') : 'Other funds';
}

// A fund's price if the thing it follows moved to `target` in one step. Drifts over days: daily resets compound.
export const leveragedPrice = (fund, lev, under, target) => Math.max(0, fund * (1 + lev * (target / under - 1)));

/* ---------- exposure ---------- */
// positions: [{symbol, value (one currency), lev, under, theme}], cash in the same currency.
export function exposure(positions, cash = 0) {
  const owned = positions.reduce((s, p) => s + p.value, 0) + cash;
  const names = new Map(), themes = new Map();
  let gross = 0, inFunds = 0;
  for (const p of positions) {
    const lev = p.lev || 1, eff = p.value * lev, key = p.lev && p.under ? p.under : p.symbol;
    const isCash = p.theme === 'Cash and T-bills';
    if (!isCash) gross += Math.abs(eff);
    if (Math.abs(lev) !== 1 || lev < 0) inFunds += p.value;
    const n = names.get(key) || { key, value: 0, eff: 0, parts: [] };
    n.value += p.value; n.eff += eff; n.theme = p.theme; n.parts.push(p.symbol); names.set(key, n);
    const t = themes.get(p.theme) || { theme: p.theme, value: 0, eff: 0 };
    t.value += p.value; t.eff += eff; themes.set(p.theme, t);
  }
  if (cash) {
    const t = themes.get('Cash and T-bills') || { theme: 'Cash and T-bills', value: 0, eff: 0 };
    t.value += cash; t.eff += cash; themes.set(t.theme, t);
  }
  const share = x => (owned > 0 ? x / owned : 0), byEff = (a, b) => Math.abs(b.eff) - Math.abs(a.eff);
  return {
    owned, gross, multiple: share(gross), leveragedShare: share(inFunds),
    names: [...names.values()].map(n => ({ ...n, share: share(n.eff) })).sort(byEff),
    themes: [...themes.values()].map(t => ({ ...t, share: share(t.eff) })).sort(byEff),
  };
}

/* ---------- how the rules did on past prices ---------- */
// For every past week: what state would this rule have given, and what did the price do next?
// "edge" compares with buying in any week of the same stock, so a stock that only went up doesn't flatter the rule.
export function history(weekly, hold = HOLD_WEEKS) {
  const rows = [], all = [];
  for (let i = 40; i + hold <= weekly.length; i++) {
    const a = classify(weekly, i), after = weekly[i - 1 + hold].close / a.price - 1;
    all.push(after);
    let fill = null;
    if (a.zone && !a.tentative) {
      // Would a limit order at the top of the zone have filled in the next four weeks?
      for (let k = i; k < Math.min(i + 4, weekly.length - hold); k++)
        if (weekly[k].low <= a.zone[1]) { const p = Math.min(weekly[k].open, a.zone[1]); fill = weekly[k + hold].close / p - 1; break; }
    }
    rows.push({ state: a.state, after, fill, first: !rows.length || rows.at(-1).state !== a.state });
  }
  return { rows, base: mean(all), hold };
}

export function summarize(histories) {
  const out = {}, bases = histories.flatMap(h => h.rows.map(r => r.after));
  const line = (rows, pick) => {
    const v = rows.map(pick);
    return { weeks: v.length, spells: rows.filter(r => r.first).length, typical: median(v), up: v.filter(x => x > 0).length / v.length, edge: mean(rows.map(r => pick(r) - r.base)), worst: Math.min(...v) };
  };
  const rows = histories.flatMap(h => h.rows.map(r => ({ ...r, base: h.base })));
  for (const s of Object.keys(STATES)) {
    const r = rows.filter(x => x.state === s);
    if (r.length) out[s] = line(r, x => x.after);
  }
  const f = rows.filter(r => r.fill != null);
  return { states: out, zone: f.length ? line(f, x => x.fill) : null, any: bases.length ? { weeks: bases.length, typical: median(bases), up: bases.filter(x => x > 0).length / bases.length } : null };
}

/* ---------- fundamentals ---------- */
// Four plain checks. Missing numbers are left out, never counted as a pass or a fail.
export function fundamentalChecks(f) {
  if (!f) return null;
  const n = x => typeof x === 'number' && isFinite(x);
  const c = [
    n(f.revenueGrowth) && { ok: f.revenueGrowth >= 0.1, text: 'Sales growing at least 10% a year' },
    n(f.operatingMargin) && { ok: f.operatingMargin >= 0.15, text: 'Keeps at least 15% of sales as operating profit' },
    n(f.freeCashFlow) && { ok: f.freeCashFlow > 0, text: 'Brings in more cash than it spends' },
    n(f.netDebtToEbitda) && { ok: f.netDebtToEbitda < 3, text: 'Net debt under 3 years of earnings (EBITDA)' },
  ].filter(Boolean);
  return { checks: c, passed: c.filter(x => x.ok).length, of: c.length };
}

/* ---------- reasons, always both sides ---------- */
const pct = (x, d = 0) => `${(Math.abs(x) * 100).toFixed(d)}%`;
export function reasons(s) {
  const a = s.a, yes = [], no = [];
  if (a.state === 'unknown') return { yes, no: ['Under 40 weeks of prices, so the long-term trend can’t be measured yet.'] };
  if (a.state === 'pullback') yes.push(`The long trend is up and the price has dipped ${pct(a.price / a.fast - 1, 1)} below its 10-week average.`);
  if (a.state === 'uptrend') yes.push('Price is above its 10-week average, which is above its 40-week average.');
  if (a.state === 'turning') yes.push(a.price >= a.slow ? 'Price is back above its 40-week average.' : 'Price is back above its 10-week average.');
  if (a.support) yes.push(`Buyers stepped in near ${a.support.toFixed(2)} before.`);
  if (a.rsi != null && a.rsi < 35) yes.push(`RSI is ${a.rsi.toFixed(0)}, so recent selling has been heavy and a bounce is more common than usual.`);
  const f = fundamentalChecks(s.fundamentals);
  if (f && f.of && f.passed >= f.of * 0.75) yes.push(`Passes ${f.passed} of ${f.of} business checks.`);

  if (a.state === 'downtrend') no.push(`Price is below both its 10-week and 40-week averages. Cheap can keep getting cheaper.`);
  if (a.state === 'stretched') no.push(`Price is ${pct(a.price / a.fast - 1)} above its 10-week average. Buying here means paying after the run.`);
  if (a.state === 'turning') no.push('The 10-week and 40-week averages don’t agree yet. Many turns like this fail.');
  if (a.state === 'pullback') no.push(`A dip can be the start of a downtrend. Below ${a.wrongBelow.toFixed(2)} this view is wrong.`);
  if (a.rsi != null && a.rsi > 70) no.push(`RSI is ${a.rsi.toFixed(0)}, which often comes before a pause.`);
  if (a.atrPct > 0.12) no.push(`It normally swings about ${pct(a.atrPct)} in a week. Size it so that is bearable.`);
  if (s.theme === 'Chips and memory' && s.pe > 0 && s.pe < 12) no.push(`A P/E of ${s.pe.toFixed(0)} looks cheap, but memory and chip earnings run in cycles. A low P/E can mean earnings are near a peak.`);
  else if (s.pe > 45) no.push(`P/E of ${s.pe.toFixed(0)} leaves little room for a weak quarter.`);
  if (f && f.of && f.passed <= f.of * 0.5) no.push(`Fails ${f.of - f.passed} of ${f.of} business checks.`);
  if (s.lev) no.push(`This fund resets to ${s.lev}x every day. In a choppy market it can lose money even if ${s.under} ends flat.`);
  if (!isBasket(s.under || s.symbol) && s.share > s.cap) no.push(`You already have ${pct(s.share)} of your money riding on it, over your ${pct(s.cap)} limit.`);
  if (s.earningsInDays != null && s.earningsInDays >= 0 && s.earningsInDays <= 14) no.push(`Earnings are due in about ${s.earningsInDays} days. The price can jump past any level overnight.`);
  if (!no.length) no.push(`Nothing stands out in the numbers here, but the view is wrong below ${a.wrongBelow.toFixed(2)}.`);
  return { yes, no };
}

/* ---------- ideas ---------- */
export const DEFAULTS = { monthly: 0, capName: 0.15, capTheme: 0.4, capLeveraged: 0.1, coreShare: 0.5 };

// Why a stock can't take new money now, or null.
export function blocked(s, ex, set) {
  if (s.lev) return 'leveraged fund, short-term trades only';
  if (s.a.state === 'unknown') return 'too new to judge';
  if (s.a.state === 'downtrend') return 'in a downtrend';
  if (s.a.state === 'turning') return 'trend not confirmed';
  if (!s.a.inZone) return s.a.price < s.a.zone[0] ? 'fell through its buy zone' : 'above its buy zone';
  const n = ex.names.find(x => x.key === s.symbol), t = ex.themes.find(x => x.theme === s.theme);
  if (n && !isBasket(s.symbol) && n.share >= set.capName) return 'at your limit for one stock';
  if (t && !s.broad && t.share >= set.capTheme) return `at your limit for ${s.theme.toLowerCase()}`;
  return null;
}

export function newMoney(budget, stocks, ex, set = DEFAULTS) {
  const buys = [], waiting = [], total = ex.owned + budget;
  if (!(budget > 0)) return { buys, waiting, parked: 0 };
  let left = budget;
  const broad = stocks.filter(s => s.broad);
  if (broad.length && set.coreShare > 0) {
    // Steady buying of the broad fund you own least of. No timing rule: that is the point of it.
    // Prefer US listings, since the budget is in US dollars and converting costs money.
    const least = [...broad].sort((a, b) => (home(a.symbol) !== 'USD') - (home(b.symbol) !== 'USD') || (a.held || 0) - (b.held || 0))[0], amt = budget * set.coreShare;
    buys.push({ symbol: least.symbol, amount: amt, why: 'Broad fund, bought on schedule whatever the chart says.' });
    left -= amt;
  }
  const good = [];
  for (const s of stocks.filter(x => !x.broad && !x.cash)) {
    const why = blocked(s, ex, set);
    if (why) waiting.push({ symbol: s.symbol, why, zone: s.a.tentative ? null : s.a.zone, flip: s.a.flip }); else good.push(s);
  }
  const score = s => (s.a.state === 'pullback' ? 2 : 1) + (fundamentalChecks(s.fundamentals)?.passed || 0) / 4 - (ex.names.find(n => n.key === s.symbol)?.share || 0) * 5;
  const picks = good.sort((a, b) => score(b) - score(a)).slice(0, 3), each = picks.length ? left / picks.length : 0;
  const themeUsed = {};
  for (const s of picks) {
    const n = ex.names.find(x => x.key === s.symbol)?.eff || 0, t = ex.themes.find(x => x.theme === s.theme)?.eff || 0;
    const room = Math.min(isBasket(s.symbol) ? Infinity : set.capName * total - n, set.capTheme * total - t - (themeUsed[s.theme] || 0));
    const amt = Math.max(0, Math.min(each, room));
    if (amt < Math.min(50, budget * 0.02)) { waiting.push({ symbol: s.symbol, why: 'almost at your limit', zone: s.a.zone }); continue; }
    themeUsed[s.theme] = (themeUsed[s.theme] || 0) + amt;
    buys.push({ symbol: s.symbol, amount: amt, limit: s.a.zone[1], why: `${STATES[s.a.state].label}, and inside its buy zone.` });
    left -= amt;
  }
  return { buys, waiting, parked: Math.max(0, left) };
}

export const isRegistered = name => /TFSA|RRSP|FHSA|RESP|RRIF|LIRA|LRSP|RDSP/i.test(name || '');

// holdings: [{account, accountName, symbol, value, gain (fraction)}], one row per account.
// `avoid` holds symbols that must not be suggested as the thing to buy.
export function swaps(holdings, stocks, ex, set = DEFAULTS, avoid = new Set()) {
  const by = new Map(stocks.map(s => [s.symbol, s])), out = [];
  const good = stocks.filter(s => !s.broad && !s.cash && !avoid.has(s.symbol) && !blocked(s, ex, set)).sort((a, b) => STATES[a.a.state].rank - STATES[b.a.state].rank);
  const broad = stocks.filter(s => s.broad).sort((a, b) => (a.held || 0) - (b.held || 0));
  // Leveraged funds go first, so trimming one counts before suggesting a sale of the plain stock too.
  const order = [...holdings].sort((a, b) => Math.abs(by.get(b.symbol)?.lev || 1) - Math.abs(by.get(a.symbol)?.lev || 1) || b.value - a.value);
  const over = new Map(ex.names.map(n => [n.key, isBasket(n.key) ? 0 : (n.share - set.capName) * ex.owned]));
  let levOver = (ex.leveragedShare - set.capLeveraged) * ex.owned;
  const levShare = Math.round(ex.leveragedShare * 100);
  for (const h of order) {
    const s = by.get(h.symbol);
    if (!s || s.cash || s.broad || !(h.value > 0)) continue;
    const key = s.under || s.symbol, m = Math.abs(s.lev || 1), nameOver = over.get(key) || 0, name = ex.names.find(n => n.key === key);
    let why, part = 0.5, kind = 'trend';
    if (s.lev && ['downtrend', 'turning', 'stretched'].includes(s.a.state)) why = `${s.symbol} multiplies ${s.under}, which is ${{ downtrend: 'in a downtrend', turning: 'trying to turn', stretched: 'stretched' }[s.a.state]}. Daily resets eat into it when prices swing back and forth.`;
    else if (!s.lev && s.a.state === 'downtrend') why = `${s.symbol} is below both its averages.`;
    else if (nameOver > ex.owned * 0.005) { kind = 'limit'; part = Math.min(1, nameOver / m / h.value); why = `${Math.round(name.share * 100)}% of your money rides on ${key}, over your ${Math.round(set.capName * 100)}% limit.`; }
    else if (s.lev && levOver > ex.owned * 0.005) { kind = 'leverage'; part = Math.min(1, levOver / h.value); why = `Leveraged funds are ${levShare}% of your money, over your ${Math.round(set.capLeveraged * 100)}% limit.`; }
    else continue;
    const to = good.find(g => g.symbol !== key && g.symbol !== s.symbol && home(g.symbol) === home(s.symbol)) || broad.find(b => home(b.symbol) === home(s.symbol) && b.symbol !== s.symbol) || null; // null: nothing suitable to buy, so keep the cash
    over.set(key, nameOver - h.value * part * m);
    if (s.lev) levOver -= h.value * part;
    const against = [];
    if (s.a.state === 'downtrend') against.push('You could be selling near the low. If it recovers you own less of it.');
    else against.push(`If ${key} keeps rising, you will own less of it.`);
    const reg = isRegistered(h.accountName);
    if (h.gain < 0) against.push(reg ? 'A loss inside a registered account can’t be claimed on your taxes.' : 'If you or a registered account of yours buys it back within 30 days, the loss can’t be claimed (superficial loss rule).');
    else if (!reg) against.push('Selling at a gain in this account is taxable.');
    out.push({ ...h, kind, key, part, amount: h.value * part, to: to?.symbol || null, toWhy: !to ? 'Nothing on your list fits, so keep the cash for now' : to.broad ? 'No stock on your list is in its buy zone with room, so a broad fund' : `${STATES[to.a.state].label}, inside its buy zone`, why, against, priority: Math.abs(s.lev || 1) * h.value * part });
  }
  return out.sort((a, b) => b.priority - a.priority).slice(0, 6);
}

/* ---------- trade ticket ---------- */
export function orderSize({ amount, price, type, duration }) {
  if (!(amount > 0) || !(price > 0)) return 0;
  const q = amount / price;
  return type === 'market' && duration === 'day' ? Math.floor(q * 1e4) / 1e4 : Math.floor(q + 1e-9);
}

// Returns what would change and every problem. `stop` items must be fixed before sending.
export function checkOrder(o, ctx) {
  const stop = [], warn = [], cost = o.qty * (o.type === 'limit' ? o.limitPrice : o.price);
  if (!o.accountId) stop.push('Choose an account.');
  if (!(o.qty > 0)) stop.push('Enter how much to trade.');
  if (o.type === 'limit' && !(o.limitPrice > 0)) stop.push('Enter a limit price.');
  if (o.qty % 1 && !(o.type === 'market' && o.duration === 'day')) stop.push('Part shares only work on market orders that last one day.');
  if (o.side === 'sell' && o.qty > (ctx.heldQty || 0) + 1e-6) stop.push(`You hold ${ctx.heldQty || 0} in this account.`);
  if (o.side === 'buy' && ctx.cash != null && cost > ctx.cash) warn.push(`This costs more than the ${ctx.currency} cash in the account.`);
  if (o.side === 'buy' && o.type === 'limit' && o.limitPrice > o.price * 1.02) warn.push('Your limit is above the current price, so it would fill right away.');
  if (o.side === 'sell' && o.type === 'limit' && o.limitPrice < o.price * 0.98) warn.push('Your limit is below the current price, so it would fill right away.');
  if (o.type === 'market' && !ctx.open) warn.push('The market is closed. A market order fills at the next open, which can be far from this price.');
  if (o.side === 'buy' && ctx.state === 'downtrend') warn.push('This stock is in a downtrend by your rules.');
  return { cost, stop, warn };
}

// Same positions with one trade applied. value is in the base currency.
export function applyTrade(positions, cash, t) {
  const sign = t.side === 'buy' ? 1 : -1, next = positions.map(p => ({ ...p }));
  const i = next.findIndex(p => p.symbol === t.symbol);
  if (i >= 0) next[i].value = Math.max(0, next[i].value + sign * t.value);
  else if (sign > 0) next.push({ symbol: t.symbol, value: t.value, lev: t.lev, under: t.under, theme: t.theme });
  return { positions: next.filter(p => p.value > 0), cash: cash - sign * t.value };
}

/* ---------- movers ---------- */
export function movers(quotes, n = 6) {
  return quotes.filter(q => isFinite(q.change)).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, n);
}

/* ---------- opportunity scan ---------- */
export const SCAN = { maxPe: 40, minBelowHigh: 0.03, maxBelowHigh: 0.3, minAboveLow: 0.1, minCap: 10e9, chart: 30, show: 8 };

const themeShare = (ex, theme) => Math.max(0, ex.themes.find(t => t.theme === theme)?.share || 0);

// First pass, on quotes alone, because reading a chart costs a request each. Largest companies first within a theme,
// themes you own least of first, taking turns so one theme can't fill the list.
export function screen(list, quotes, ex, own, set = DEFAULTS, k = SCAN) {
  const by = new Map(); let priced = 0, passed = 0;
  for (const c of list) {
    const q = quotes.get(c.s);
    if (!(q?.last > 0)) continue;
    priced++;
    if (own.has(c.s) || themeShare(ex, c.theme) >= set.capTheme) continue;
    const below = 1 - q.last / q.high52, above = q.last / q.low52 - 1, cap = q.last * q.shares;
    if (!(q.pe > 0 && q.pe <= k.maxPe && below >= k.minBelowHigh && below <= k.maxBelowHigh && above >= k.minAboveLow && cap >= k.minCap)) continue;
    passed++;
    if (!by.has(c.theme)) by.set(c.theme, []);
    by.get(c.theme).push({ symbol: c.s, name: c.n, theme: c.theme, below, cap, pe: q.pe });
  }
  const themes = [...by].sort((a, b) => themeShare(ex, a[0]) - themeShare(ex, b[0])).map(([, v]) => v.sort((a, b) => b.cap - a.cap));
  const picks = [];
  for (let i = 0; picks.length < k.chart && themes.some(t => t[i]); i++) for (const t of themes) if (t[i] && picks.length < k.chart) picks.push(t[i]);
  return { priced, passed, picks };
}

// Second pass: the same trend and buy zone rule as every other stock. Only confirmed uptrends inside their zone.
export function finds(charted, ex, k = SCAN) {
  return charted.filter(c => ['pullback', 'uptrend'].includes(c.a.state) && c.a.inZone)
    .sort((x, y) => themeShare(ex, x.theme) - themeShare(ex, y.theme) || STATES[x.a.state].rank - STATES[y.a.state].rank || x.pe - y.pe).slice(0, k.show);
}

/* ---------- putting the whole picture together ---------- */
// Turns raw broker data into stocks, holdings and exposure. The dashboard and the texting agent both start here.
// accounts: [{id, name, pos: [{symbol, qty, avg}], bal: {cashUsd, cash: {USD, CAD}}}], outside: [{symbol, units}], watch: [symbol],
// quotes, meta, candles (by quote uuid: {weekly, daily}) and records (by symbol, from summarize) are Maps. rate is Canadian per US dollar.
const WEEK_MS = 7 * 864e5, DAY_MS = 864e5;
export const leverOf = (meta, sym) => { const l = readLeverage(sym, meta.get(sym)?.description); return l && { lev: l.lev, under: l.under && (meta.get('under:' + l.under)?.symbol || l.under) }; };
export function themeFor(meta, sym) { const l = leverOf(meta, sym); return themeOf(sym, meta.get(sym), l?.under ? themeOf(l.under, meta.get(l.under)) : null); }

export function buildPicture({ accounts = [], outside = [], watch = [], quotes, meta, candles, records = new Map(), fundamentals = {}, rate, settings = DEFAULTS, now = Date.now() }) {
  const usd = (v, cur) => (cur === 'CAD' ? (rate ? v / rate : null) : v), agg = new Map(), notes = new Set(), holdings = [];
  let cash = 0;
  const add = (symbol, qty, a, avg) => {
    const q = quotes.get(symbol), v = q?.last != null ? usd(q.last * qty, q.currency) : null;
    if (v == null) { notes.add(symbol); return; }
    agg.set(symbol, (agg.get(symbol) || 0) + v);
    if (a) holdings.push({ account: a.id, accountName: a.name, symbol, qty, value: v, avg, gain: avg > 0 ? q.last / avg - 1 : null });
  };
  for (const a of accounts) { cash += a.bal?.cashUsd || 0; for (const p of a.pos || []) add(p.symbol, p.qty, a, p.avg); }
  for (const o of outside) add(o.symbol, o.units, null);
  const positions = [...agg].map(([symbol, value]) => { const l = leverOf(meta, symbol); return { symbol, value, lev: l?.lev, under: l?.under, theme: themeFor(meta, symbol) }; });
  const ex = exposure(positions, cash);
  const stocks = [...new Set([...agg.keys(), ...watch])].map(symbol => {
    const l = leverOf(meta, symbol), under = l?.under, key = under || symbol, q = quotes.get(symbol), kq = quotes.get(key), c = candles.get(kq?.uuid), theme = themeFor(meta, symbol);
    if (!q) return null;
    const a = c ? analyze({ weekly: withLive(c.weekly, kq, WEEK_MS), daily: withLive(c.daily, kq, DAY_MS), quote: kq }) : { state: 'unknown', price: kq?.last, zone: null, inZone: false };
    const f = fundamentals[key];
    return { symbol, name: meta.get(symbol)?.description, q, kq, lev: l?.lev, under, key, theme, broad: KNOWN[symbol]?.broad, cash: theme === 'Cash and T-bills', a, ready: !!c,
      held: agg.get(symbol) || 0, share: ex.names.find(n => n.key === key)?.share || 0, cap: settings.capName, pe: l ? null : q.pe, fundamentals: f, record: records.get(key),
      earningsInDays: f?.nextEarnings ? Math.round((Date.parse(f.nextEarnings + 'T12:00') - now) / DAY_MS) : null };
  }).filter(Boolean);
  return { stocks, holdings, positions, ex, cash, notes: [...notes] };
}

/* ---------- what to do now ---------- */
// Past results of the state a stock is in now. Under three separate spells is too little to lean on.
export function trackRecord(s) {
  const r = s.record?.states?.[s.a.state];
  return r ? { edge: r.edge, spells: r.spells, enough: r.spells >= 3 } : null;
}
const usd0 = x => '$' + Math.round(x).toLocaleString('en-US'), p2 = x => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function recordText(s) {
  const t = trackRecord(s);
  if (!t) return 'No past record to check this rule on.';
  const vs = `${Math.abs(t.edge * 100).toFixed(1)} points ${t.edge < 0 ? 'worse' : 'better'} than an average week`;
  return `Past record: 13 weeks after this signal, ${s.key} did ${vs}, over ${t.spells} separate ${t.spells === 1 ? 'spell' : 'spells'}.${t.enough ? '' : ' That is too few to trust.'}`;
}
// Which stocks need their past record read before a call can be made.
export const needsRecord = stocks => [...new Set(stocks.filter(s => s.ready && !s.cash && !s.broad && !s.record &&
  ((s.held > 0 && s.a.state === 'downtrend') || (!s.lev && s.a.inZone && !s.a.tentative))).map(s => s.key))];

/* One answer for "what should I do right now": up to three moves in order, or nothing. A move has to clear every one of these:
   - big enough to matter (US$100, or half a percent of everything owned)
   - trims come from the person's own limits; trend sales need two weeks in a row in a downtrend
   - trend sales and buys are dropped if the same signal did worse than an average week for that stock in the past
   - no stock buys in the seven days before earnings
   - buys use cash in one account, plus at most half of any T-bill fund there
   skips: {moveId: 'YYYY-MM-DD'} hides a move through that date. */
export function nextMoves({ stocks, holdings, accounts, ex, settings: set = DEFAULTS, skips = {}, today }) {
  const min = Math.max(100, ex.owned * 0.005), moves = [], held = [], by = new Map(stocks.map(s => [s.symbol, s])), avoid = new Set();
  for (const s of stocks) {
    if (blocked(s, ex, set)) continue;
    const t = trackRecord(s);
    if (s.earningsInDays != null && s.earningsInDays >= 0 && s.earningsInDays <= 7) { avoid.add(s.symbol); held.push({ symbol: s.symbol, why: `In its buy zone, but it reports earnings in ${s.earningsInDays} days. Wait until after.` }); }
    else if (!s.broad && t?.enough && t.edge < 0) { avoid.add(s.symbol); held.push({ symbol: s.symbol, why: `In its buy zone, but this signal has done worse than an average week for it.` }); }
  }
  for (const w of swaps(holdings, stocks, ex, set, avoid)) {
    const s = by.get(w.symbol), t = trackRecord(s);
    if (w.amount < min || (w.kind === 'trend' && s.a.state !== 'downtrend')) continue;
    if (w.kind === 'trend' && s.a.before !== 'downtrend') { held.push({ symbol: s.symbol, why: 'Just slipped into a downtrend. Wait for a second week before selling.' }); continue; }
    if (w.kind === 'trend' && t?.enough && t.edge > 0) { held.push({ symbol: s.symbol, why: 'In a downtrend, but selling on that signal has not helped with this stock before.' }); continue; }
    moves.push({ id: `sell-${w.symbol}`, rank: w.kind === 'trend' ? 1 : 0, side: 'sell', symbol: w.symbol, account: w.account, accountName: w.accountName, amount: w.amount, price: s.q.bid || s.q.last, then: w.to,
      title: `Sell ${usd0(w.amount)} of ${w.symbol} and ${w.to ? `buy ${w.to}` : 'keep the cash'}`, why: w.why, against: w.against[0], tax: w.against[1] || null,
      change: w.kind !== 'trend' ? `Changes if ${w.kind === 'limit' ? `${w.key} falls` : 'leveraged funds fall'} back under your limit, or you raise it in Setup.` : `Changes if ${s.key} gets back above ${p2(s.a.flip.first)}.`,
      record: w.kind === 'trend' ? recordText(s) : null });
  }
  // Buys: the account with the most money ready.
  const funds = accounts.map(a => {
    const cash = a.bal?.cash?.USD || 0, park = holdings.filter(h => h.account === a.id && by.get(h.symbol)?.cash && by.get(h.symbol).q.currency === 'USD').sort((x, y) => y.value - x.value)[0];
    return { a, cash, park, spare: park ? park.value / 2 : 0 };
  }).sort((x, y) => y.cash + y.spare - x.cash - x.spare)[0];
  const money = funds ? funds.cash + funds.spare : 0;
  if (money >= min) {
    const plan = newMoney(money, stocks.filter(s => !avoid.has(s.symbol) && s.q.currency === 'USD'), ex, { ...set, coreShare: set.coreShare * funds.cash / money });
    let cash = funds.cash;
    for (const b of plan.buys) {
      if (b.amount < min) continue;
      const s = by.get(b.symbol), fromCash = Math.min(cash, b.amount), rest = b.amount - fromCash; cash -= fromCash;
      moves.push({ id: `buy-${b.symbol}`, rank: 2, side: 'buy', symbol: b.symbol, account: funds.a.id, accountName: funds.a.name, amount: b.amount, price: b.limit ? Math.min(b.limit, s.q.ask || s.q.last) : s.q.ask || s.q.last,
        fund: rest > 1 ? { symbol: funds.park.symbol, amount: rest } : null, title: `Buy ${usd0(b.amount)} of ${b.symbol}`,
        why: b.why + (rest > 1 ? ` Pay for it by selling ${usd0(rest)} of ${funds.park.symbol} first.` : ''),
        against: s.broad ? 'The whole market can fall right after you buy. Buying a set amount each month evens that out.' : reasons(s).no[0], tax: null,
        change: s.broad ? 'Doesn’t depend on price.' : `Changes if it rises above ${p2(s.a.zone[1])} or falls below ${p2(s.a.zone[0])}. The idea is wrong below ${p2(s.a.wrongBelow)}.`,
        record: s.broad ? null : recordText(s) });
    }
  }
  const skipped = moves.filter(m => skips[m.id] >= today), open = moves.filter(m => !(skips[m.id] >= today)).sort((a, b) => a.rank - b.rank || b.amount - a.amount).slice(0, 3);
  // Decided in advance, so there is nothing to agonise over later.
  const triggers = stocks.filter(s => s.ready && !s.cash && !s.lev && !s.broad && s.a.state !== 'unknown').map(s => {
    const a = s.a;
    if (a.state === 'downtrend') return { symbol: s.symbol, at: a.flip.first, gap: a.flip.first / a.price - 1, text: `If ${s.symbol} rises above ${p2(a.flip.first)}, the fall has paused. Look again then.` };
    if (a.state === 'turning') return a.flip.full > a.price ? { symbol: s.symbol, at: a.flip.full, gap: a.flip.full / a.price - 1, text: `If ${s.symbol} finishes a week above ${p2(a.flip.full)}, its long trend is recovering.` } : null;
    if (a.inZone || a.price < a.zone[0] || blocked({ ...s, a: { ...a, inZone: true } }, ex, set)) return null;
    return { symbol: s.symbol, at: a.zone[1], gap: a.zone[1] / a.price - 1, text: `If ${s.symbol} drops to ${p2(a.zone[1])}, it enters its buy zone.` };
  }).filter(Boolean).sort((x, y) => Math.abs(x.gap) - Math.abs(y.gap)).slice(0, 3);
  const monthly = set.monthly > 0 ? newMoney(set.monthly, stocks.filter(s => !avoid.has(s.symbol)), ex, set) : null;
  const n = open.length, over = overLimits(ex, set);
  return { headline: n === 0 ? 'Do nothing today' : n === 1 ? 'One move worth making' : `${n === 2 ? 'Two' : 'Three'} moves worth making, in this order`,
    reason: n ? null : skipped.length ? 'You skipped what was suggested, and nothing else clears the bar.'
      : over.length ? `No trade clears the bar today, but you’re not inside all your limits. ${over.join('. ')}. Send new money elsewhere for now.` : 'You’re inside your limits, and no buy has both a good price and money ready for it.', over, moves: open, skipped, held, triggers, monthly };
}

// Every limit the person is over, however slightly, so "inside your limits" is only said when it's true.
export function overLimits(ex, set = DEFAULTS) {
  const p = x => `${(x * 100).toFixed(1)}%`, out = [];
  for (const n of ex.names) if (n.theme !== 'Cash and T-bills' && !isBasket(n.key) && n.share > set.capName) out.push(`${n.key} is ${p(n.share)} of your money, over your ${p(set.capName)} limit`);
  for (const t of ex.themes) if (!['Broad market', 'Cash and T-bills'].includes(t.theme) && t.share > set.capTheme) out.push(`${t.theme} is ${p(t.share)}, over your ${p(set.capTheme)} limit`);
  if (ex.leveragedShare > set.capLeveraged) out.push(`Leveraged funds are ${p(ex.leveragedShare)}, over your ${p(set.capLeveraged)} limit`);
  return out;
}

// The same answer as a text message.
export function movesText(r) {
  const lines = [r.headline + '.'];
  if (r.reason) lines.push(r.reason);
  r.moves.forEach((m, i) => lines.push(`${i + 1}. ${m.title}, near ${p2(m.price)} (${m.accountName}). ${m.why} Against: ${m.against}`));
  if (r.triggers.length) lines.push('Next: ' + r.triggers.slice(0, 2).map(t => `${t.text}`).join(' '));
  return lines.join('\n');
}
