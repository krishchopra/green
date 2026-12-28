import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../app/core.js';

const WEEK = 7 * 864e5;
// Made-up prices. f(i) is the close in week i.
const make = (n, f, wiggle = 0.02) => Array.from({ length: n }, (_, i) => {
  const close = f(i), open = i ? f(i - 1) : close;
  return { t: i * WEEK, open, close, high: Math.max(open, close) * (1 + wiggle), low: Math.min(open, close) * (1 - wiggle) };
});
const rising = make(60, i => 100 + i);
const set = { ...c.DEFAULTS };

test('averages, RSI and ATR match hand-worked values', () => {
  assert.equal(c.sma([1, 2, 3, 4], 2), 3.5);
  assert.equal(c.sma([1], 2), null);
  assert.equal(c.rsi(Array.from({ length: 20 }, (_, i) => i + 1)), 100);
  assert.equal(c.rsi(Array(20).fill(5)), 50);
  // Alternating +1/-1 over exactly 14 changes: equal gains and losses.
  assert.ok(Math.abs(c.rsi(Array.from({ length: 15 }, (_, i) => 10 + (i % 2))) - 50) < 1e-9);
  const flat = Array.from({ length: 20 }, () => ({ high: 11, low: 9, close: 10 }));
  assert.ok(Math.abs(c.atr(flat) - 2) < 1e-9);
});

test('each trend state is reached', () => {
  assert.equal(c.classify(rising).state, 'uptrend');
  assert.equal(c.classify(make(60, i => 200 - i)).state, 'downtrend');
  assert.equal(c.classify(make(60, i => (i < 58 ? 100 + i : 100 + 57 - (i - 57) * 4))).state, 'pullback');
  assert.equal(c.classify(make(60, i => (i < 58 ? 100 + i : 157 + (i - 57) * 22))).state, 'stretched');
  assert.equal(c.classify(make(60, i => (i < 54 ? 200 - i : 146 + (i - 53) * 4))).state, 'turning');
  assert.equal(c.classify(rising.slice(0, 39)).state, 'unknown');
});

test('a downtrend never has a buy zone, only prices that change the view', () => {
  const a = c.classify(make(60, i => 200 - i));
  assert.equal(a.zone, null);
  assert.ok(a.flip.first > a.price && a.flip.full > a.flip.first);
});

test('zones are ordered, sit above the point where the view is wrong, and never above the averages', () => {
  for (const w of [rising, make(60, i => 100 + i + 8 * Math.sin(i / 3)), make(60, i => 100 + i * 2 + 15 * Math.sin(i / 2))]) {
    for (let e = 40; e <= 60; e++) {
      const a = c.classify(w, e);
      if (!a.zone) continue;
      assert.ok(a.zone[0] < a.zone[1], 'ordered');
      assert.ok(a.wrongBelow < a.zone[0], 'stop below zone');
      if (!a.tentative) assert.ok(a.zone[1] <= a.fast + a.range * 0.25 + 1e-9);
    }
  }
});

test('the rule never looks at future prices', () => {
  const w = make(80, i => 100 + i + 10 * Math.sin(i / 4)), changed = w.map((x, i) => (i >= 60 ? { ...x, close: 1, low: 1, high: 1 } : x));
  assert.deepEqual(c.classify(w, 60), c.classify(changed, 60));
});

test('live quote extends or updates the last candle', () => {
  const w = rising.slice(0, 3), end = 2 * WEEK;
  const same = c.withLive(w, { last: 150, time: end + 1000 }, WEEK);
  assert.equal(same.length, 3); assert.equal(same[2].close, 150); assert.equal(same[2].high, 150);
  const next = c.withLive(w, { last: 90, high: 95, low: 88, time: end + WEEK + 1000 }, WEEK);
  assert.equal(next.length, 4); assert.equal(next[3].low, 88);
});

test('merging pages removes overlaps', () => {
  assert.equal(c.mergeCandles(rising.slice(0, 30), rising.slice(20)).length, 60);
});

test('fund names are read for leverage', () => {
  const r = (s, d) => c.readLeverage(s, d);
  assert.deepEqual(r('ABCU', 'DIREXION DAILY ABC BULL 2X ETF'), { lev: 2, under: 'ABC' });
  assert.deepEqual(r('XYZS', 'LEVERAGE SHARES 2X SHORT XYZ DAILY ETF'), { lev: -2, under: 'XYZ' });
  assert.deepEqual(r('TQQQ', ''), { lev: 3, under: 'QQQ' });
  assert.deepEqual(r('RAM', 'ROUNDHILL T-REX 2X LONG DRAM DAILY TARGET ETF'), { lev: 2, under: 'DRAM' });
  assert.equal(r('NVDA', 'NVIDIA CORP'), null);
  assert.equal(r('SOXX', 'ISHARES TRUST ISHARES SEMICONDUCTOR ETF'), null);
  assert.equal(r('SGOV', 'ISHARES 0-3 MONTH TREASURY'), null);
  assert.equal(r('BSV', 'VANGUARD SHORT TERM BOND ETF'), null);
});

test('exposure adds a stock and its leveraged fund together', () => {
  const e = c.exposure([
    { symbol: 'ABC', value: 100, theme: 'Chips and memory' },
    { symbol: 'ABCU', value: 50, lev: 2, under: 'ABC', theme: 'Chips and memory' },
    { symbol: 'SGOV', value: 40, theme: 'Cash and T-bills' }], 10);
  assert.equal(e.owned, 200); assert.equal(e.gross, 200); assert.equal(e.names[0].eff, 200); assert.equal(e.names[0].share, 1);
  assert.equal(e.leveragedShare, 0.25);
  assert.equal(e.themes.find(t => t.theme === 'Cash and T-bills').value, 50);
});

test('an inverse fund subtracts from the name but still counts as risk', () => {
  const e = c.exposure([{ symbol: 'ABC', value: 100 }, { symbol: 'ABCD', value: 50, lev: -2, under: 'ABC' }]);
  assert.equal(e.names[0].eff, 0); assert.equal(e.gross, 200);
});

test('history compares each state with buying in any week', () => {
  const w = make(160, i => 100 * 1.01 ** i), h = c.history(w), s = c.summarize([h]);
  assert.equal(h.rows.length, 160 - 40 - 13 + 1);
  assert.ok(Math.abs(h.base - (1.01 ** 13 - 1)) < 1e-9);
  assert.ok(Math.abs(s.states.uptrend.edge) < 1e-9, 'steady growth gives the rule no edge');
  assert.equal(c.summarize([]).any, null);
});

const stock = (symbol, state, o = {}) => ({ symbol, theme: 'Technology', a: { state, inZone: true, price: 100, zone: state === 'downtrend' ? null : [95, 101], wrongBelow: 90, fast: 101, slow: 90 }, ...o });

test('new money respects limits, skips downtrends and adds up', () => {
  const ex = c.exposure([{ symbol: 'BIG', value: 5000, theme: 'Technology' }, { symbol: 'VOO', value: 20000, theme: 'Broad market' }]);
  const r = c.newMoney(2000, [stock('BIG', 'pullback'), stock('OK', 'pullback'), stock('BAD', 'downtrend'), stock('VOO', 'uptrend', { broad: true, theme: 'Broad market' })], ex, set);
  assert.deepEqual(r.buys.map(b => b.symbol), ['VOO', 'OK']);
  assert.ok(r.waiting.find(w => w.symbol === 'BIG') && r.waiting.find(w => w.symbol === 'BAD'));
  assert.ok(Math.abs(r.buys.reduce((s, b) => s + b.amount, 0) + r.parked - 2000) < 1e-6);
});

test('theme limit holds across several picks', () => {
  const ex = c.exposure([{ symbol: 'CHIP', value: 390, theme: 'Chips and memory' }, { symbol: 'VOO', value: 610, theme: 'Broad market' }]);
  const chip = { theme: 'Chips and memory' };
  const r = c.newMoney(400, [stock('A', 'pullback', chip), stock('B', 'pullback', chip)], ex, { ...set, coreShare: 0 });
  assert.ok(390 + r.buys.reduce((s, b) => s + b.amount, 0) <= 0.4 * 1400 + 1e-6);
});

test('swaps stay in one account and explain the downside', () => {
  const stocks = [stock('LOW', 'downtrend'), stock('GOOD', 'pullback'), stock('VOO', 'uptrend', { broad: true })];
  const ex = c.exposure([{ symbol: 'LOW', value: 1000, theme: 'Technology' }, { symbol: 'VOO', value: 9000, theme: 'Broad market' }]);
  const [w] = c.swaps([{ account: 'x', accountName: 'Cash', symbol: 'LOW', value: 1000, gain: -0.2 }], stocks, ex, set);
  assert.equal(w.to, 'GOOD'); assert.equal(w.amount, 500); assert.match(w.against.join(' '), /30 days/);
  const [t] = c.swaps([{ account: 'x', accountName: 'TFSA', symbol: 'LOW', value: 1000, gain: -0.2 }], stocks, ex, set);
  assert.match(t.against.join(' '), /can’t be claimed/);
});

test('orders: part shares only on day market orders, no overselling', () => {
  assert.equal(c.orderSize({ amount: 250, price: 100, type: 'market', duration: 'day' }), 2.5);
  assert.equal(c.orderSize({ amount: 250, price: 100, type: 'limit', duration: 'day' }), 2);
  assert.equal(c.orderSize({ amount: 250, price: 100, type: 'market', duration: 'gtc' }), 2);
  const o = { accountId: 'a', side: 'buy', type: 'limit', limitPrice: 10, price: 10, qty: 1.5, duration: 'day' };
  assert.equal(c.checkOrder(o, { cash: 100 }).stop.length, 1);
  assert.equal(c.checkOrder({ ...o, qty: 5, side: 'sell' }, { heldQty: 4 }).stop.length, 1);
  assert.equal(c.checkOrder({ ...o, qty: 50 }, { cash: 100, currency: 'USD', open: true }).warn.length, 1);
});

test('missing fundamentals are not counted', () => {
  assert.deepEqual(c.fundamentalChecks({ revenueGrowth: 0.2, operatingMargin: null }), { checks: [{ ok: true, text: 'Sales growing at least 10% a year' }], passed: 1, of: 1 });
});

test('every reading has a case against', () => {
  for (const st of ['pullback', 'uptrend', 'stretched', 'turning', 'downtrend']) assert.ok(c.reasons({ ...stock('A', st) }).no.length, st);
});

test('trimming a leveraged fund counts before trimming the stock, and index funds have no one-stock limit', () => {
  const pos = [{ symbol: 'ABC', value: 100, theme: 'T' }, { symbol: 'ABCU', value: 100, lev: 2, under: 'ABC', theme: 'T' }, { symbol: 'QQQ', value: 400, theme: 'Nasdaq-100' }, { symbol: 'VOO', value: 400, theme: 'Broad market' }];
  const ex = c.exposure(pos), stocks = [stock('ABC', 'uptrend'), stock('ABCU', 'uptrend', { lev: 2, under: 'ABC' }), stock('QQQ', 'uptrend'), stock('VOO', 'uptrend', { broad: true })];
  const r = c.swaps(pos.map(p => ({ account: 'x', accountName: 'Cash', symbol: p.symbol, value: p.value, gain: 0.1 })), stocks, ex, set);
  assert.deepEqual(r.map(x => x.symbol), ['ABCU']);
  assert.ok(Math.abs(r[0].amount - 75) < 1e-6);
});

test('unknown earnings date is not treated as today', () => {
  assert.ok(!c.reasons({ ...stock('A', 'pullback'), earningsInDays: null }).no.join(' ').includes('Earnings'));
});

test('the scan skips what you own, spreads across themes and favours the ones you own least of', () => {
  const ex = c.exposure([{ symbol: 'X', value: 300, theme: 'Technology' }, { symbol: 'Y', value: 450, theme: 'Chips and memory' }, { symbol: 'VOO', value: 250, theme: 'Broad market' }]);
  const q = (o = {}) => ({ last: 90, high52: 100, low52: 60, pe: 20, shares: 1e9, ...o });
  const list = [['X', 'Technology'], ['T1', 'Technology'], ['T2', 'Technology'], ['E1', 'Energy'], ['E2', 'Energy'], ['C1', 'Chips and memory'], ['LOSS', 'Energy'], ['CRASH', 'Energy'], ['TOP', 'Energy'], ['NOQ', 'Energy']].map(([s, theme]) => ({ s, n: s, theme }));
  const quotes = new Map(list.filter(x => x.s !== 'NOQ').map(x => [x.s, q()]));
  quotes.set('E2', q({ shares: 5e9 })); quotes.set('LOSS', q({ pe: 0 })); quotes.set('CRASH', q({ last: 61 })); quotes.set('TOP', q({ last: 100 }));
  const r = c.screen(list, quotes, ex, new Set(['X']), set);
  assert.deepEqual(r.picks.map(p => p.symbol), ['E2', 'T1', 'E1', 'T2']);
  assert.equal(r.priced, 9); assert.equal(r.passed, 4);
  assert.equal(c.screen(list, quotes, ex, new Set(), set, { ...c.SCAN, chart: 2 }).picks.length, 2);
});

test('scan results must be confirmed uptrends inside their zone', () => {
  const ex = c.exposure([]), row = (symbol, state, inZone, pe = 20) => ({ symbol, theme: 'Energy', pe, a: { state, inZone } });
  assert.deepEqual(c.finds([row('A', 'turning', true), row('B', 'uptrend', true), row('C', 'pullback', false), row('D', 'pullback', true, 30), row('E', 'pullback', true, 10)], ex).map(x => x.symbol), ['E', 'D', 'B']);
});

const good = { states: { pullback: { edge: 0.03, spells: 4 }, downtrend: { edge: -0.04, spells: 4 } } };
const money = { id: 'x', name: 'Cash', bal: { cash: { USD: 1000 } } };
const run = (stocks, pos, o = {}) => {
  const ex = c.exposure(pos, o.cash ?? 1000), holdings = pos.map(p => ({ account: 'x', accountName: 'Cash', symbol: p.symbol, value: p.value, gain: 0.1 }));
  return c.nextMoves({ stocks: stocks.map(s => ({ key: s.under || s.symbol, ready: true, held: pos.find(p => p.symbol === s.symbol)?.value || 0, q: { last: 100, currency: 'USD' }, record: good, ...s })), holdings, accounts: [{ ...money, bal: { cash: { USD: o.cash ?? 1000 } } }], ex, settings: set, today: '2030-01-10', ...o });
};
const voo = stock('VOO', 'uptrend', { broad: true, theme: 'Broad market' }), vooPos = { symbol: 'VOO', value: 9000, theme: 'Broad market' };

test('what to do now: a buy in its zone with cash ready becomes a move', () => {
  const r = run([voo, stock('A', 'pullback')], [vooPos]);
  assert.deepEqual(r.moves.map(m => m.id).sort(), ['buy-A', 'buy-VOO']);
  assert.ok(Math.abs(r.moves.reduce((s, m) => s + m.amount, 0) - 1000) < 1e-6);
  for (const m of r.moves) assert.ok(m.why && m.against && m.change && m.price > 0 && m.amount > 0);
  assert.match(c.movesText(r), /^Two moves worth making/);
});

test('what to do now: no money and inside limits means do nothing, with triggers', () => {
  const up = stock('A', 'uptrend'); up.a = { ...up.a, inZone: false, price: 110, zone: [95, 104.5] };
  const r = run([voo, up], [vooPos], { cash: 20 });
  assert.equal(r.headline, 'Do nothing today'); assert.equal(r.moves.length, 0);
  assert.match(r.triggers[0].text, /A drops to 104\.50/); assert.match(c.movesText(r), /Do nothing today/);
});

test('what to do now: a bad past record or near earnings blocks a buy and says so', () => {
  const bad = run([voo, stock('A', 'pullback', { record: { states: { pullback: { edge: -0.02, spells: 5 } } } })], [vooPos]);
  assert.ok(!bad.moves.some(m => m.symbol === 'A')); assert.match(bad.held[0].why, /worse than an average week/);
  const few = run([voo, stock('A', 'pullback', { record: { states: { pullback: { edge: -0.02, spells: 2 } } } })], [vooPos]);
  assert.ok(few.moves.some(m => m.symbol === 'A' && /too few/.test(m.record)));
  const soon = run([voo, stock('A', 'pullback', { earningsInDays: 3 })], [vooPos]);
  assert.ok(!soon.moves.some(m => m.symbol === 'A')); assert.match(soon.held[0].why, /earnings/);
});

test('what to do now: a trend sale needs two weeks and a record that supports it', () => {
  const down = (before, record = good) => { const s = stock('D', 'downtrend', { record }); s.a = { ...s.a, before, flip: { first: 110, full: 120 }, inZone: false }; return s; };
  const pos = [vooPos, { symbol: 'D', value: 900, theme: 'Technology' }], go = s => run([voo, s], pos, { cash: 0 });
  assert.deepEqual(go(down('downtrend')).moves.map(m => m.id), ['sell-D']);
  assert.match(go(down('uptrend')).held[0].why, /second week/); assert.equal(go(down('uptrend')).moves.length, 0);
  assert.equal(go(down('downtrend', { states: { downtrend: { edge: 0.05, spells: 4 } } })).moves.length, 0);
});

test('what to do now: skipped moves stay away until the date passes, and T-bills fund at most half', () => {
  const st = [voo, stock('A', 'pullback')];
  assert.ok(!run(st, [vooPos], { skips: { 'buy-A': '2030-01-10' } }).moves.some(m => m.id === 'buy-A'));
  assert.ok(run(st, [vooPos], { skips: { 'buy-A': '2030-01-09' } }).moves.some(m => m.id === 'buy-A'));
  const tb = { ...stock('SGOV', 'unknown', { cash: true, theme: 'Cash and T-bills' }) }, r = run([...st, tb], [vooPos, { symbol: 'SGOV', value: 1000, theme: 'Cash and T-bills' }], { cash: 0 });
  assert.deepEqual(r.moves.map(m => [m.symbol, m.amount, m.fund.symbol, m.fund.amount]), [['A', 500, 'SGOV', 500]]);
});

test('the picture is built from raw broker data', () => {
  const quotes = new Map([['ABC', { last: 10, currency: 'USD', uuid: 'u' }], ['ABCU', { last: 5, currency: 'USD', uuid: 'v' }], ['X.TO', { last: 14, currency: 'CAD', uuid: 'w' }]]);
  const meta = new Map([['ABC', { symbol: 'ABC', sector: 'CommunicationServices' }], ['ABCU', { description: 'DIREXION DAILY ABC BULL 2X ETF' }]]);
  const p = c.buildPicture({ accounts: [{ id: 'a', name: 'Cash', pos: [{ symbol: 'ABC', qty: 10, avg: 8 }, { symbol: 'ABCU', qty: 10, avg: 5 }, { symbol: 'GONE', qty: 1 }], bal: { cashUsd: 50 } }], outside: [{ symbol: 'X.TO', units: 10 }], quotes, meta, candles: new Map(), rate: 1.4 });
  assert.equal(Math.round(p.ex.owned), 300); assert.equal(p.stocks.find(s => s.symbol === 'ABCU').key, 'ABC'); assert.equal(p.stocks.find(s => s.symbol === 'ABCU').theme, 'Communication Services');
  assert.deepEqual(p.notes, ['GONE']);
});

test('an over-limit stock is trimmed to cash when there is nothing to buy instead', () => {
  const pos = [['BIG', 180], ['B', 140], ['C', 140], ['D', 140], ['E', 140], ['F', 140], ['G', 120]].map(([symbol, value], i) => ({ symbol, value, theme: 'T' + i }));
  const wait = pos.map(p => { const s = stock(p.symbol, 'uptrend', { theme: p.theme }); s.a = { ...s.a, inZone: false, price: 110 }; return s; });
  const r = run(wait, pos.map(p => ({ ...p, value: p.value * 10 })), { cash: 0 });
  assert.deepEqual(r.moves.map(m => [m.id, m.then]), [['sell-BIG', null]]); assert.match(r.moves[0].title, /keep the cash/);
});

test('"inside your limits" is never said when a limit is passed, even slightly', () => {
  const pos = [vooPos, { symbol: 'ABCU', value: 1020, lev: 2, under: 'ABC', theme: 'Technology' }], s = stock('ABCU', 'uptrend', { lev: 2, under: 'ABC' });
  const r = run([voo, s], pos, { cash: 0, settings: { ...set, capName: 0.5 } });
  assert.equal(r.moves.length, 0); assert.doesNotMatch(r.reason, /You’re inside your limits/); assert.match(r.reason, /Leveraged funds are 10\.2%/);
  assert.match(run([voo], [vooPos], { cash: 0 }).reason, /You’re inside your limits/);
});
