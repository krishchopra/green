// Opens the page in a browser with a pretend Questrade connector and made-up accounts.
// Run: node test/page.mjs [folder for screenshots]
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2], root = new URL('../app/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', json: 'application/json', css: 'text/css' };
const server = http.createServer(async (q, r) => {
  const f = q.url.split(/[?#]/)[0].slice(1) || 'index.html';
  try { const b = await readFile(new URL(f, root)); r.setHeader('content-type', types[f.split('.').pop()]); r.end(b); } catch { r.statusCode = 404; r.end(); }
}).listen(0);
const url = `http://127.0.0.1:${server.address().port}/`;

function mock(mode) {
  const W = 7 * 864e5, id = s => '00000000-0000-4000-8000-' + [...s].reduce((a, c) => a + c.charCodeAt(0).toString(16), '').padEnd(12, '0').slice(0, 12);
  const now = Date.now(), wave = { NVDA: [140, .004, .05, 0], MU: [80, .01, .12, 2.6], QQQ: [500, .003, .03, 1], VOO: [600, .002, .02, 0], ORCL: [160, -.006, .04, 1], NEWCO: [30, .01, .05, 0], 'VFV.TO': [180, .002, .02, 1], AMD: [150, .004, .06, 2], SGOV: [100, 0, 0, 0] };
  const at = (s, t) => { const [p, g, a, ph] = wave[s] || [50, .004, .06, s.charCodeAt(0) + s.length], k = (t - now) / W; return p * Math.exp(g * k) * (1 + a * Math.sin(k / 5 + ph)); };
  const names = { MUU: 'DIREXION DAILY MU BULL 2X ETF', NEWCO: 'NEWCO <img src=x onerror=window.pwned=1> INC' }, by = {};
  for (const s of [...Object.keys(wave), 'MUU', 'TQQQ']) by[id(s)] = s;
  const calls = (window.calls = []);
  const tools = {
    list_accounts: () => ({ accounts: mode === 'empty' ? [] : [{ id: 'acc-1', name: 'Cash ••••0001', supportTrading: true }, { id: 'acc-2', name: 'TFSA ••••0002', supportTrading: true }] }),
    get_positions: ({ accountId }) => ({ positions: (accountId === 'acc-1' ? [['NVDA', 20, 120], ['MU', 30, 95], ['MUU', 100, 60], ['ORCL', 25, 190], ['SGOV', 20, 100], ['NEWCO', 10, 25]] : [['VOO', 10, 550], ['TQQQ', 40, 60]]).map(([s, q, a]) => ({ id: id(s), instrument: s, qty: q, side: 'buy', avgPrice: a })) }),
    get_balances: () => ({ balances: { cash: { cad: '$0.00', usd: '$1,250.50', combinedCad: '$1,750.70', combinedUsd: '$1,250.50' }, totalEquity: { combinedCad: '$14,000.00', combinedUsd: '$10,000.00' } }, profit: { dayPnl: { combinedUsd: '-$120.40' }, openPnl: { combinedUsd: '$640.00' } } }),
    list_watchlists: () => ({ watchlists: [{ id: 'w', name: 'x' }] }),
    get_watchlist: () => ({ securities: [{ symbol: 'AMD', description: 'ADVANCED MICRO DEVICES INC', isQuotable: true }] }),
    search_symbols: ({ query }) => ({ results: [{ symbol: query, description: names[query] || query + ' CORP', sector: 'Technology', industryGroup: ['NVDA', 'MU', 'AMD'].includes(query) ? 'Semiconductors' : 'Software' }] }),
    get_quotes: ({ symbols }) => { if (symbols.length > 20) throw { code: 'tool_error', message: 'too many' }; return { quotes: symbols.map((s, i) => { const p = s === 'MUU' ? 40 : s === 'TQQQ' ? 70 : at(s, now); return { securityUuid: id(s), symbol: s, currency: s.endsWith('.TO') ? 'CAD' : 'USD', lastPrice: p, bidPrice: p * .999, askPrice: p * 1.001, openPrice: p, highPrice: p * 1.01, lowPrice: p * .99, highPrice52Weeks: p * 1.2, lowPrice52Weeks: p * .7, priceChangePercent: s === 'MU' ? .09 : ((i * 37) % 11 - 5) / 100, peRatio: 9 + i, eps: 4, volume: 2e6, averageVolume20Days: 1e6, sharesOutstanding: 1e9 * (1 + (s.charCodeAt(0) * 7 + s.charCodeAt(1) * 13) % 17), lastTradeTime: new Date(now).toISOString(), marketState: 'Post-market', isTradingHour: false }; }) }; },
    get_historical_data: ({ securityUuid, granularity, from, to }) => {
      const s = by[securityUuid], step = granularity === '1wk' ? W : 864e5, born = s === 'NEWCO' ? now - 12 * W : 0, c = [];
      for (let t = Math.ceil(Math.max(Date.parse(from), born) / step) * step; t < Math.min(Date.parse(to) + 864e5, now); t += step) { const o = at(s, t), x = at(s, t + step); c.push({ start: new Date(t).toISOString(), open: o, close: x, high: Math.max(o, x) * 1.03, low: Math.min(o, x) * .97 }); }
      return { candles: c.slice(-40) };
    },
    create_order_instruction: () => ({ status: 'pending_approval', instructionId: 'ins-1' }),
    get_instruction: () => ({ status: 'denied' }),
  };
  const docs = new Map([['settings', { monthly: 3000, capName: .15, capTheme: .4, capLeveraged: .1, coreShare: .5 }], ['out-1', { kind: 'outside', symbol: 'VFV.TO', units: 50, place: 'Elsewhere' }]]);
  let cb; const fire = () => cb?.({ docs: [...docs].map(([k, v]) => ({ id: k, data: () => v })) });
  const caps = {
    mcp: { callTool: async (server, tool, input) => { calls.push([server, tool, input]); if (mode === 'reauth') throw { code: 'needs_reauth' }; return { payload: tools[tool](input) }; } },
    db: { collection: () => ({ onSnapshot: f => { cb = f; setTimeout(fire, 5); } }), doc: p => ({ set: async v => { docs.set(p.split('/').pop(), v); fire(); }, delete: async () => { docs.delete(p.split('/').pop()); fire(); } }) },
    user: { id: async () => 'u1' },
    sample: { limits: async () => ({ webSearch: true }), json: async p => (/moved in the latest/.test(p) ? { summary: 'Test summary.', items: [{ symbol: 'MU', why: '<b>Test</b> reason.', source: 'https://example.com/a' }, { symbol: 'NVDA', why: 'x', source: 'javascript:alert(1)' }] } : { items: ['NVDA', 'MU', 'ORCL', 'AMD', 'NEWCO'].filter(s => p.includes(s)).map(symbol => ({ symbol, revenue: 41.6e9, currency: 'USD', revenueGrowth: .5, operatingMargin: .3, freeCashFlow: 1e9, netDebtToEbitda: .4, nextEarnings: null, period: 'Test quarter', sources: symbol === 'ORCL' ? [] : ['https://example.com/b'] })) }) },
  };
  const known = tools.get_quotes; tools.get_quotes = a => { for (const s of a.symbols) by[id(s)] ||= s; return known(a); };
  window.claude = { use: async n => (mode === 'none' ? null : caps[n] || null) };
}

const browser = await chromium.launch();
const errors = [];
async function open(mode, opts = {}, clock) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, ...opts }), page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${mode}: ${e.stack}`));
  await page.route(/googleapis|gstatic/, r => r.abort());
  if (clock) await page.clock.install();
  await page.addInitScript(mock, mode); await page.goto(url);
  return page;
}
const text = p => p.locator('main').innerText();
const wide = p => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const shot = (p, n) => out && p.screenshot({ path: `${out}/${n}.png`, fullPage: true });

let p = await open('ok');
await p.getByText('Prices read').waitFor({ timeout: 30000 });
let t = await text(p);
assert.match(t, /rises and falls like \$/); assert.match(t, /worth making|Do nothing today/); await shot(p, 'moves');
if (await p.locator('[data-do=skip]').count()) { const n = await p.locator('.moves li').count(), first = await p.locator('.moves h2').first().innerText(); await p.locator('[data-do=skip]').first().click(); assert.ok(!(await text(p)).includes(first)); await p.locator('[data-do=unskip]').click(); assert.equal(await p.locator('.moves li').count(), n); } assert.match(t, /VFV\.TO/); assert.match(t, /MU \+ MUU/);
await p.getByText('Find out why these moved').click(); await p.getByText('Test summary.').waitFor();
assert.equal(await p.locator('main a[href^="javascript"]').count(), 0);
assert.match(await text(p), /<b>Test<\/b> reason/);
await shot(p, 'today');

await p.click('nav a[href="#stocks"]');
assert.match(await p.locator('#s-NEWCO').innerText(), /Too new to judge/);
await p.click('#s-MU > button'); await p.locator('#s-MU svg path').first().waitFor();
t = await p.locator('#s-MU').innerText(); assert.match(t, /The case against/); assert.match(t, /Any week/);
await p.locator('#s-MU [data-do=fund]').click(); await p.getByText('Test quarter').waitFor();
assert.match(await p.locator('#s-MU').innerText(), /\$41\.6B/); assert.match(await p.locator('#s-MU > button').innerText(), /P\/E \d+, sales up 50%/);
await p.locator('[data-do=funds]').click(); await p.getByText('had no clear source').waitFor();
assert.match(await p.locator('#s-AMD > button').innerText(), /sales up 50%/); assert.doesNotMatch(await p.locator('#s-ORCL > button').innerText(), /sales/);
await p.locator('#s-MU .plot').hover(); assert.match(await p.locator('.tip').innerText(), /Week of/);
await shot(p, 'stocks');
await p.click('#s-NEWCO > button'); assert.equal(await p.evaluate(() => window.pwned), undefined);

await p.click('nav a[href="#ideas"]'); await shot(p, 'ideas');
assert.equal(await p.inputValue('#budget'), '3000');
await p.fill('#budget', '1000'); assert.match(await text(p), /\$500 into VOO/);

await p.click('nav a[href="#trade"]');
await p.fill('#t-symbol', 'nvda'); await p.fill('#t-amount', '500');
assert.equal(await p.inputValue('#t-limitPrice'), '140.00');
await p.getByText('Review and send').click();
assert.equal((await p.evaluate(() => calls)).filter(c => c[1] === 'create_order_instruction').length, 0, 'nothing is sent before the second click');
await shot(p, 'trade');
await p.getByText('Send for approval').click(); await p.getByText('Waiting for you in the Questrade app').waitFor();
const sent = (await p.evaluate(() => calls)).filter(c => c[1] === 'create_order_instruction');
assert.equal(sent.length, 1);
assert.deepEqual(sent[0][2], { operation: 'create', accountId: 'acc-1', instrument: 'NVDA', side: 'buy', type: 'limit', qty: 3, duration: 'day', limitPrice: 140 });
await p.getByText('Check again').click(); await p.getByText('You declined it').waitFor();

await p.click('nav a[href="#setup"]');
await p.fill('#o-symbol', 'voo'); await p.fill('#o-value', '1200'); await p.getByText('Add holding').click();
await p.getByText('2.00 shares').or(p.getByText('2 shares')).first().waitFor();
await shot(p, 'setup');
await p.click('nav a[href="#rules"]'); await p.getByText('Did these rules work before').waitFor(); await shot(p, 'rules');
for (const c of await p.evaluate(() => calls)) if (c[1] === 'get_quotes') assert.ok(c[2].symbols.length <= 20);

// The scan makes more calls than one minute allows, so skip the real waiting.
const sc = await open('ok', { }, true); await sc.getByText('Prices read').waitFor({ timeout: 30000 });
await sc.evaluate(() => (location.hash = 'ideas')); await sc.locator('[data-do=scan]').click();
for (let i = 0; i < 60 && !(await sc.locator('#finds').count()); i++) { await sc.clock.fastForward(6000); await sc.waitForTimeout(60); }
t = await text(sc); assert.match(t, /503 companies checked/); assert.match(t, /Against:/);
const seen = (await sc.evaluate(() => calls)).filter(c => c[1] === 'get_quotes').flatMap(c => c[2].symbols); assert.ok(seen.includes('BRK.B'));
await shot(sc, 'scan'); assert.ok((await wide(sc)) <= 0);
const pick = await sc.locator('#finds [data-do=ticket]').first().getAttribute('data-s'); await sc.locator('#finds [data-do=ticket]').first().click();
await sc.waitForFunction(() => document.querySelector('#t-symbol')); assert.equal(await sc.inputValue('#t-symbol'), pick); assert.ok(+(await sc.inputValue('#t-limitPrice')) > 0);

const m = await open('ok', { viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
await m.getByText('Prices read').waitFor({ timeout: 30000 });
for (const v of ['today', 'stocks', 'ideas', 'trade', 'rules', 'setup']) {
  await m.evaluate(x => (location.hash = x), v); await m.waitForTimeout(100);
  if (v === 'stocks') { await m.click('#s-MU > button'); await m.locator('#s-MU svg path').first().waitFor(); }
  assert.ok((await wide(m)) <= 0, `${v} is wider than a phone`); await shot(m, 'phone-' + v);
}
assert.match(await text(await (async () => { const x = await open('reauth'); await x.getByText('sign-in has expired').first().waitFor(); return x; })()), /Can’t read/);
const none = await open('none'); await none.getByText('Can’t read your accounts yet').waitFor();
const empty = await open('empty'); await empty.getByText('Prices read').waitFor();
assert.deepEqual(errors, []);
console.log('page ok');
await browser.close(); server.close();
