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
