import * as core from './core.js';
import { makeClient, explain, store, num, WEEK, DAY } from './data.js';

/* ---------- safe HTML: everything put into h`...` is escaped unless it is itself h`...` ---------- */
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const put = v => (v == null || v === false ? '' : Array.isArray(v) ? v.map(put).join('') : v instanceof Html ? v.s : esc(v));
const h = (s, ...v) => new Html(s.reduce((o, x, i) => o + put(v[i - 1]) + x));
const $ = s => document.querySelector(s);

const money = (x, d = 0) => (x == null ? '–' : (x < 0 ? '−' : '') + '$' + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const price = x => (x == null ? '–' : x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (x, d = 0) => (x == null || !isFinite(x) ? '–' : (x * 100).toFixed(d) + '%');
const signed = (x, d = 1) => (x == null || !isFinite(x) ? h`–` : h`<span class="num ${Math.abs(x) < 5e-5 ? '' : x < 0 ? 'down' : 'up'}">${Math.abs(x) < 5e-5 ? '' : x < 0 ? '−' : '+'}${(Math.abs(x) * 100).toFixed(d)}%</span>`);
const big = (x, cur) => (x == null ? '–' : (x < 0 ? '−' : '') + '$' + (Math.abs(x) >= 1e12 ? (Math.abs(x) / 1e12).toFixed(2) + 'T' : Math.abs(x) >= 1e9 ? (Math.abs(x) / 1e9).toFixed(Math.abs(x) >= 1e11 ? 0 : 1) + 'B' : (Math.abs(x) / 1e6).toFixed(0) + 'M') + (cur && cur !== 'USD' ? ' ' + cur : ''));
const safeUrl = u => { try { return new URL(u).protocol === 'https:' ? u : null; } catch { return null; } };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// A public list of large chip and memory names for the daily movers. Not anyone's holdings.
const CHIPS = ['NVDA', 'AMD', 'AVGO', 'TSM', 'ASML', 'MU', 'SNDK', 'WDC', 'STX', 'INTC', 'QCOM', 'MRVL', 'LRCX', 'AMAT', 'KLAC', 'ARM', 'SMH', 'DRAM'];

const S = {
  accounts: [], quotes: new Map(), meta: new Map(), candles: new Map(), older: new Map(), records: new Map(), skips: {}, movesReady: false, watch: [], chipQuotes: [], rate: null,
  settings: { ...core.DEFAULTS }, outside: [], fundamentals: {}, scoop: null, savedLoaded: false,
  open: null, ticket: null, sent: null, busy: {}, error: '', loadedAt: null, loading: true, budget: null, notes: [], scan: null,
};
let api, sample, db, uid, stocks = [], ex = core.exposure([]), holdings = [], positions = [], cashUsd = 0;

/* ---------- turning raw data into the picture ---------- */
const usd = (v, cur) => (cur === 'CAD' ? (S.rate ? v / S.rate : null) : v);
const lever = sym => core.leverOf(S.meta, sym), underOf = l => l?.under;
function compute() {
  for (const [k, o] of S.older) if (!S.records.has(k)) S.records.set(k, core.summarize([core.history(o)]));
  const p = core.buildPicture({ ...S, watch: S.watch.map(w => w.symbol) });
  ({ stocks, holdings, positions, ex } = p); cashUsd = p.cash; S.notes = p.notes;
}
const find = sym => stocks.find(s => s.symbol === sym);

/* ---------- loading ---------- */
let status = '', waiting = 0;
const say = (t, bad) => { status = t; const e = $('#status'); e.className = bad ? 'wrap bad' : 'wrap'; e.textContent = t + (waiting ? ` Pausing ${waiting}s for Questrade’s limit.` : ''); };
const freshLine = () => {
  const q = [...S.quotes.values()][0];
  say(`Prices read ${new Date(S.loadedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.${q?.market ? ` US market: ${[...S.quotes.values()].find(x => x.currency === 'USD')?.market?.toLowerCase() || q.market.toLowerCase()}.` : ''}${S.notes.length ? ` No price for ${S.notes.join(', ')}, so left out of totals.` : ''}`);
};

async function loadMeta(sym) {
  if (!S.meta.get(sym)?.sector && !core.KNOWN[sym]) { const m = await api.meta(sym); if (m && m.symbol === sym) S.meta.set(sym, m); }
  const l = lever(sym);
  // "2X MICRON" names a company, not a ticker, so look it up.
  const name = l && core.readLeverage(sym, S.meta.get(sym)?.description).under;
  if (name && !core.KNOWN[name] && !S.meta.has('under:' + name)) { const u = await api.meta(name); if (u) { S.meta.set('under:' + name, u); S.meta.set(u.symbol, u); } }
}

let running = false;
async function load() {
  if (running) return;
  running = true; S.error = ''; S.loading = true; $('#refresh').disabled = true;
  try {
    say('Reading your accounts.');
    const accts = await api.accounts();
    for (const a of accts) { a.pos = await api.positions(a.id); a.bal = await api.balances(a.id); }
    S.accounts = accts;
    const r = accts.find(a => a.bal.equityUsd > 0 && a.bal.equityCad > 0);
    if (r) S.rate = r.bal.equityCad / r.bal.equityUsd;
    try { S.watch = await api.watchlist(); for (const w of S.watch) if (!S.meta.has(w.symbol)) S.meta.set(w.symbol, { ...w }); } catch { /* the watchlist is optional */ }
    await loadPrices();
    await loadRecords();
    S.movesReady = true; S.loadedAt = Date.now(); freshLine();
  } catch (e) { S.error = explain(e); say(S.error, true); }
  S.loading = false; running = false; $('#refresh').disabled = false; compute(); render();
}

async function loadPrices() {
  const own = [...new Set([...S.accounts.flatMap(a => a.pos.map(p => p.symbol)), ...S.outside.map(o => o.symbol), ...S.watch.map(w => w.symbol)])];
  say('Reading prices.');
  await quotes([...own, ...CHIPS]);
  compute(); render();
  let i = 0;
  for (const s of own) { say(`Looking up your stocks, ${++i} of ${own.length}.`); try { await loadMeta(s); } catch (e) { if (e?.code !== 'tool_error') throw e; } }
  const keys = [...new Set(own.map(s => underOf(lever(s)) || s))];
  await quotes(keys.filter(k => !S.quotes.has(k)));
  compute(); render();
  const todo = keys.filter(k => S.quotes.get(k)?.uuid && core.themeOf(k, S.meta.get(k)) !== 'Cash and T-bills');
  i = 0;
  for (const k of todo) {
    say(`Reading price history, ${++i} of ${todo.length}.`);
    const id = S.quotes.get(k).uuid;
    try { S.candles.set(id, { weekly: await api.weekly(id), daily: await api.daily(id) }); } catch (e) { if (e?.code !== 'tool_error') throw e; }
    compute(); render();
  }
}
// "What to do now" only trusts a signal after checking how it did on that stock before.
async function loadRecords() {
  compute();
  const need = core.needsRecord(stocks); let i = 0;
  for (const k of need) { say(`Checking past signals, ${++i} of ${need.length}.`); await loadOlder(k); }
  compute();
}
async function quotes(list) {
  const got = await api.quotes(list);
  for (const [k, v] of got) S.quotes.set(k, v);
  S.chipQuotes = CHIPS.map(c => S.quotes.get(c)).filter(Boolean);
}
async function refreshQuotes() {
  if (running || document.hidden || !S.loadedAt || S.error) return;
  try { await quotes([...S.quotes.keys()]); S.loadedAt = Date.now(); compute(); freshLine(); render(); } catch { /* keep the last good prices and their time */ }
}

/* ---------- saved data, private to each person ---------- */
async function connectSaved() {
  try {
    db = await claude.use('db'); const user = await claude.use('user');
    uid = user && (await user.id());
  } catch { db = null; }
  if (!db || !uid) { db = null; const l = store.get('saved') || {}; Object.assign(S.settings, l.settings); S.outside = l.outside || []; S.fundamentals = l.fundamentals || {}; S.skips = l.skips || {}; S.savedLoaded = true; return; }
  await new Promise(done => {
    const t = setTimeout(done, 10000);
    db.collection('data/users/' + uid).onSnapshot(snap => {
      const before = JSON.stringify([S.settings, S.outside]);
      S.outside = [];
      for (const d of snap.docs) {
        const v = d.data();
        if (d.id === 'settings') S.settings = { ...core.DEFAULTS, ...v };
        else if (v.kind === 'outside') S.outside.push({ id: d.id, ...v });
        else if (v.kind === 'fundamentals') S.fundamentals[v.symbol] = v;
        else if (v.kind === 'skips') S.skips = v.ids || {};
        else if (v.kind === 'scoop' && v.date === today()) S.scoop = v;
      }
      const first = !S.savedLoaded; S.savedLoaded = true; clearTimeout(t); done();
      if (!first) { compute(); if (view() !== 'setup' || before !== JSON.stringify([S.settings, S.outside])) render(); if (S.loadedAt && S.outside.some(o => !S.quotes.has(o.symbol))) loadPrices().then(() => { compute(); freshLine(); render(); }).catch(e => say(explain(e), true)); }
    }, () => { clearTimeout(t); done(); });
  });
}
async function save(id, data) {
  if (db) { await db.doc(`data/users/${uid}/${id}`).set(data); return; }
  if (id === 'settings') S.settings = { ...core.DEFAULTS, ...data };
  if (data.kind === 'outside') S.outside = [...S.outside.filter(o => o.id !== id), { id, ...data }];
  if (data.kind === 'fundamentals') S.fundamentals[data.symbol] = data;
  keepLocal(); compute(); render();
}
const keepLocal = () => store.set('saved', { settings: S.settings, outside: S.outside, fundamentals: S.fundamentals, skips: S.skips });
async function forget(id) {
  if (db) return db.doc(`data/users/${uid}/${id}`).delete();
  S.outside = S.outside.filter(o => o.id !== id); keepLocal(); compute(); render();
}

/* ---------- views ---------- */
const VIEWS = ['today', 'stocks', 'ideas', 'trade', 'rules', 'setup'];
const view = () => { const v = location.hash.slice(1); return VIEWS.includes(v) ? v : 'today'; };
const needData = () => (S.accounts.length || (S.outside.length && !S.error && !S.loading) ? null : S.error
  ? h`<h1>Can’t read your accounts yet</h1><p>${S.error}</p>`
  : S.loading ? h`<h1>Reading your accounts</h1><p>The first load takes a minute or two, because Questrade limits how fast prices can be read. After that it is quick.</p>`
  : h`<h1>Nothing here yet</h1><p>No Questrade accounts were found. You can still add holdings from elsewhere in <a href="#setup">Setup</a>.</p>`);

function namesBars() {
  const list = ex.names.filter(n => n.theme !== 'Cash and T-bills').slice(0, 12), max = Math.max(...list.map(n => Math.max(Math.abs(n.eff), n.value)), 1);
  return h`<div class="bars">${list.map(n => { const own = Math.min(n.value, Math.abs(n.eff)), extra = Math.max(0, Math.abs(n.eff) - own);
    return h`<div class="bar" title="${n.key}: own ${money(n.value)}, moves like ${money(n.eff)}"><span>${n.key}${n.parts.length > 1 || n.parts[0] !== n.key ? h`<br><small>${n.parts.join(' + ')}</small>` : ''}</span>
    <span class="track"><i class="${extra > 0 ? 'has' : ''}" style="width:${own / max * 100}%"></i>${extra > 0 ? h`<i class="extra" style="width:${extra / max * 100}%"></i>` : ''}</span><span>${money(n.eff)}<br><small>${pct(n.share)}</small></span></div>`; })}</div>
    <p class="key"><span><i></i>What you own</span><span><i class="extra"></i>Added by leverage</span></p>`;
}
function themeBars() {
  const cap = S.settings.capTheme, max = Math.max(cap * 1.1, ...ex.themes.map(t => Math.abs(t.share)));
  return h`<div class="bars">${ex.themes.map(t => h`<div class="bar"><span>${t.theme}</span><span class="track"><i class="${t.share > cap && !['Broad market', 'Cash and T-bills'].includes(t.theme) ? 'over' : ''}" style="width:${Math.abs(t.share) / max * 100}%"></i>${['Broad market', 'Cash and T-bills'].includes(t.theme) ? '' : h`<u style="left:${cap / max * 100}%"></u>`}</span><span>${pct(t.share)}</span></div>`)}</div>
  <p class="key"><span><i class="cap"></i>Your ${pct(cap)} limit for one theme</span></p><p><small>Counts leverage, so the total can pass 100%. Broad and Nasdaq-100 funds also hold chip stocks, which this doesn’t split out, so real chip exposure is higher.</small></p>`;
}

function movesView() {
  if (!S.movesReady) return h`<h1>${S.error ? 'No call today' : 'Working out what to do now'}</h1><p>${S.error ? 'Some prices couldn’t be read, so there is no recommendation. Refresh to try again.' : 'Reading prices and checking how each signal did before. Your holdings are below in the meantime.'}</p>`;
  const r = core.nextMoves({ stocks, holdings, accounts: S.accounts, ex, settings: S.settings, skips: S.skips, today: today() }), wait = [...r.held].slice(0, 4);
  return h`<h1>${r.headline}</h1>${r.reason ? h`<p>${r.reason}</p>` : ''}
  <ol class="moves">${r.moves.map(m => h`<li class="panel"><h2>${m.title}</h2><p class="mute">${m.accountName}, near ${price(m.price)}</p><p>${m.why}</p><p><strong>Against:</strong> ${m.against}${m.tax ? ` ${m.tax}` : ''}</p><p>${m.change}</p>${m.record ? h`<p><small>${m.record}</small></p>` : ''}
    <div class="row"><button class="main" data-do="ticket" data-s="${m.fund ? m.fund.symbol : m.symbol}" data-side="${m.fund ? 'sell' : m.side}" data-account="${m.account}" data-amount="${m.fund ? m.fund.amount : m.amount}" data-limit="${m.fund ? '' : m.price}" data-then="${m.fund ? m.symbol : m.then || ''}">Plan it</button><button data-do="skip" data-id="${m.id}">Skip for a week</button></div></li>`)}</ol>
  <div class="two">${r.triggers.length ? h`<section><h3>What to watch for next</h3><ul>${r.triggers.map(t => h`<li>${t.text} That is ${pct(Math.abs(t.gap), 1)} away.</li>`)}</ul></section>` : ''}
  ${wait.length ? h`<section><h3>Close, but not yet</h3><ul>${wait.map(x => h`<li><strong>${x.symbol}</strong>: ${x.why}</li>`)}</ul></section>` : ''}
  ${r.monthly ? h`<section><h3>When your next ${money(S.settings.monthly)} arrives</h3><ul>${r.monthly.buys.map(b => h`<li>${money(b.amount)} into <strong>${b.symbol}</strong></li>`)}${r.monthly.parked > 1 ? h`<li>Keep ${money(r.monthly.parked)} in cash or a T-bill fund until something reaches its buy zone</li>` : ''}</ul></section>` : ''}</div>
  <p><small>Worked out from your limits, prices and past signals, not from news. Trims use the limits in <a href="#setup">Setup</a>.</small>${r.skipped.length ? h` <button data-do="unskip">Show ${r.skipped.length} skipped</button>` : ''}</p>`;
}

function today_() {
  const lack = needData(); if (lack) return lack;
  const day = S.accounts.reduce((s, a) => s + (a.bal?.dayUsd || 0), 0), open = S.accounts.reduce((s, a) => s + (a.bal?.openUsd || 0), 0), eq = S.accounts.reduce((s, a) => s + (a.bal?.equityUsd || 0), 0);
  const lev = ex.multiple > 1.02, inz = stocks.filter(s => s.a.inZone && !s.cash), near = stocks.filter(s => !s.a.inZone && s.a.zone && !s.cash && s.a.toZone < 0 && s.a.toZone > -0.05);
  const pick = s => h`<li><strong>${s.symbol}</strong>${s.lev ? ` (from ${s.under})` : ''}: ${core.STATES[s.a.state].label.toLowerCase()}, zone ${price(s.a.zone[0])} to ${price(s.a.zone[1])}${s.lev ? ` on ${s.under}` : ''}</li>`;
  return h`${movesView()}
  <h2 class="big">${lev ? `You own ${money(ex.owned)}, but it rises and falls like ${money(ex.gross)}` : `You own ${money(ex.owned)}`}</h2>
  ${lev ? h`<p>Your leveraged funds multiply each day’s move. If everything they and your other holdings follow fell 1% in a day, you would lose about ${money(ex.gross * 0.01)}, not ${money(ex.owned * 0.01)}. Gains grow the same way.</p>` : ''}
  <p class="mute">All in US dollars${S.rate ? `, at ${S.rate.toFixed(3)} Canadian per US dollar` : ''}. ${S.outside.length ? 'Includes the holdings you added from outside Questrade.' : h`<a href="#setup">Add holdings kept elsewhere</a> to see the full picture.`}</p>
  <div class="split"><section>${namesBars()}</section>
  <dl class="figs panel"><div><dt>At Questrade</dt><dd>${money(eq)}</dd></div><div><dt>Questrade today</dt><dd class="${day < 0 ? 'down' : 'up'}">${money(day)}</dd></div><div><dt>Open gain or loss</dt><dd class="${open < 0 ? 'down' : 'up'}">${money(open)}</dd></div>
  <div><dt>Cash to invest</dt><dd>${money(cashUsd)}</dd></div><div><dt>In leveraged funds</dt><dd>${pct(ex.leveragedShare)}<br><small>limit ${pct(S.settings.capLeveraged)}</small></dd></div></dl></div>
  <div class="two"><section><h2>What your money rides on</h2>${themeBars()}</section>
  <section><h2>In a buy zone now</h2>${S.loading && !inz.length ? h`<p class="mute">Still reading price history.</p>` : inz.length ? h`<ul>${inz.map(pick)}</ul>` : h`<p>Nothing you hold or watch is in its buy zone. Waiting is a fine choice.</p>`}
  ${near.length ? h`<h3>Within 5% of one</h3><ul>${near.map(pick)}</ul>` : ''}<p><a href="#stocks">See every stock and the case against it</a></p></section></div>
  ${scoop()}
  <h2>Accounts</h2><div class="scroll"><table class="stack"><thead><tr><th>Account<th>Stock<th class="r">Shares<th class="r">Value<th class="r">Since you bought<th class="r">Today</tr></thead><tbody>
  ${holdings.map(x => h`<tr><td data-l="Account">${x.accountName}</td><td data-l="Stock"><strong>${x.symbol}</strong></td><td data-l="Shares" class="r">${+x.qty.toFixed(4)}</td><td data-l="Value" class="r">${money(x.value)}</td><td data-l="Since you bought" class="r">${signed(x.gain)}</td><td data-l="Today" class="r">${signed(S.quotes.get(x.symbol)?.change)}</td></tr>`)}
  ${S.outside.map(o => { const q = S.quotes.get(o.symbol); return h`<tr><td data-l="Account">${o.place || 'Elsewhere'}</td><td data-l="Stock"><strong>${o.symbol}</strong></td><td data-l="Shares" class="r">${+o.units.toFixed(2)}</td><td data-l="Value" class="r">${q ? money(usd(q.last * o.units, q.currency)) : '–'}</td><td data-l="Since you bought" class="r">–</td><td data-l="Today" class="r">${signed(q?.change)}</td></tr>`; })}</tbody></table></div>`;
}

function scoop() {
  const mine = core.movers(stocks.filter(s => !s.cash).map(s => s.q)), chips = core.movers(S.chipQuotes.filter(q => !mine.some(m => m.symbol === q.symbol))), why = S.scoop?.items || {};
  const line = q => h`<div><strong>${q.symbol}</strong>${signed(q.change)}<span>${why[q.symbol] ? h`${why[q.symbol].why} ${safeUrl(why[q.symbol].source) ? h`<a href="${why[q.symbol].source}">Source</a>` : ''}` : h`<span class="mute">${q.volume && q.avgVolume && q.volume > 1.5 * q.avgVolume ? `Volume ${(q.volume / q.avgVolume).toFixed(1)} times normal` : ''}</span>`}</span></div>`;
  return h`<h2>Daily scoop</h2><div class="two"><section><h3>Yours and watched</h3><div class="movers">${mine.map(line)}</div></section><section><h3>Chips and memory</h3><div class="movers">${chips.map(line)}</div></section></div>
  ${S.scoop?.summary ? h`<p>${S.scoop.summary}</p>` : ''}${S.scoop ? h`<p><small>Reasons found by Claude on the web today. Check the source before acting on one.</small></p>` : ''}
  ${sample ? h`<div class="row"><button data-do="scoop" ${S.busy.scoop ? new Html('disabled') : ''}>${S.busy.scoop ? 'Searching the news' : S.scoop ? 'Search again' : 'Find out why these moved'}</button>${S.busy.scoopError ? h`<span class="stop">${S.busy.scoopError}</span>` : ''}</div>` : ''}`;
}

const zoneText = s => { const a = s.a;
  if (!s.ready) return S.loading ? 'Reading prices' : 'No price history';
  if (a.state === 'unknown') return 'Needs 40 weeks of prices';
  if (a.state === 'downtrend') return `No buy zone. Above ${price(a.flip.first)} it stops falling, above ${price(a.flip.full)} the trend is up`;
  return `${a.tentative ? 'Possible zone' : 'Buy zone'} ${price(a.zone[0])} to ${price(a.zone[1])}`; };
const statusTag = s => (s.ready ? h`<span class="tag ${s.a.inZone ? 'in' : ''}">${s.a.inZone ? (s.a.tentative ? 'In possible zone' : 'In buy zone') : core.STATES[s.a.state].label}</span>` : h`<span class="tag">${S.loading ? 'Reading' : 'No history'}</span>`);
function scale(s) {
  const a = s.a; if (!a.zone && !a.flip) return h`<span class="scale"><small>${zoneText(s)}</small></span>`;
  const pts = [a.price, a.fast, a.slow, ...(a.zone || [])], lo = Math.min(...pts), hi = Math.max(...pts), at = x => 2 + (x - lo) / (hi - lo || 1) * 94;
  return h`<span class="scale">${a.zone ? h`<i style="left:${at(a.zone[0])}%;width:${at(a.zone[1]) - at(a.zone[0])}%"></i>` : ''}<u style="left:${at(a.price)}%"></u><small>${a.state === 'downtrend' ? `No buy zone until ${price(a.flip.first)}` : zoneText(s)}</small></span>`;
}

const isCompany = s => !s.lev && !s.broad && !s.cash && !core.KNOWN[s.symbol]?.fund && s.theme !== 'Other funds';
const coreLine = (pe, f) => `${pe > 0 ? `P/E ${pe.toFixed(0)}` : 'No P/E, not profitable'}${typeof f?.revenueGrowth === 'number' ? `, sales ${f.revenueGrowth < 0 ? 'down' : 'up'} ${pct(Math.abs(f.revenueGrowth))}` : ''}`;
// Worth looking up again: never found, over 100 days old, or the company has reported since.
const stale = f => !f || Date.now() - Date.parse(f.date) > 100 * DAY || (f.nextEarnings && f.nextEarnings < today()) || !('revenue' in f);
const missing = () => stocks.filter(s => isCompany(s) && stale(s.fundamentals)).map(s => s.key);

function stocks_() {
  const lack = needData(); if (lack) return lack;
  const list = stocks.filter(s => !s.cash).sort((x, y) => (y.a.inZone - x.a.inZone) || core.STATES[x.a.state].rank - core.STATES[y.a.state].rank || y.held - x.held);
  const n = list.filter(s => s.a.inZone).length;
  return h`<h1>${n ? `${n} of ${list.length} stocks ${n === 1 ? 'is' : 'are'} in a buy zone` : 'Nothing is in a buy zone right now'}</h1>
  <p class="mute">The black mark is today’s price and the blue band is the buy zone. Leveraged funds are judged by what they follow. Open a stock for the reasons on both sides.</p>
  ${sample && missing().length ? h`<div class="row"><button data-do="funds" ${S.busy.funds ? new Html('disabled') : ''}>${S.busy.funds || `Look up sales and margins for ${missing().length} ${missing().length === 1 ? 'company' : 'companies'}`}</button><small>${S.busy.fundsError || 'Claude searches the web, a few companies at a time.'}</small></div>` : ''}
  <div class="cards">${list.map(s => h`<article class="card" id="s-${s.symbol.replace(/[^A-Za-z0-9]/g, '-')}"><button type="button" data-do="open" data-s="${s.symbol}" aria-expanded="${S.open === s.symbol}">
    <span><b>${s.symbol}</b>${s.lev ? h`<br><small>${s.lev}x ${s.under}</small>` : isCompany(s) ? h`<br><small>${coreLine(s.q.pe, s.fundamentals)}</small>` : ''}</span><span>${statusTag(s)}</span>${scale(s)}<span class="r num">${price(s.q.last)}<br>${signed(s.q.change)}</span></button>
    ${S.open === s.symbol ? detail(s) : ''}</article>`)}</div>`;
}

function detail(s) {
  const a = s.a, r = core.reasons(s), f = s.fundamentals, fc = core.fundamentalChecks(f), older = S.older.get(s.key), n = x => (typeof x === 'number' ? x : null);
  const tech = [['10-week average', price(a.fast)], ['40-week average', price(a.slow)], ['RSI, 14 days', a.rsi == null ? '–' : a.rsi.toFixed(0) + (a.rsi > 70 ? ' (hot)' : a.rsi < 30 ? ' (washed out)' : '')], ['Normal weekly swing', pct(a.atrPct, 1)], ['Below 52-week high', a.fromHigh == null ? '–' : pct(-a.fromHigh)], ['Volume against normal', s.q.volume && s.q.avgVolume ? pct(s.q.volume / s.q.avgVolume) : '–']];
  const biz = !isCompany(s) ? null : [['P/E', s.q.pe > 0 ? s.q.pe.toFixed(1) : 'None, not profitable'], ['Earnings per share', price(s.q.eps)], ['Sales, last 12 months', big(n(f?.revenue), f?.currency)], ['Sales growth on a year ago', pct(n(f?.revenueGrowth))], ['Operating margin', pct(n(f?.operatingMargin))], ['Net debt to EBITDA', n(f?.netDebtToEbitda) == null ? '–' : f.netDebtToEbitda.toFixed(1)], ['Next earnings', f?.nextEarnings || '–']];
  const tab = rows => h`<table>${rows.map(([k, v]) => h`<tr><td class="mute">${k}</td><td class="r">${v}</td></tr>`)}</table>`;
  const zp = s.lev && a.zone ? a.zone.map(z => core.leveragedPrice(s.q.last, s.lev, a.price, z)).sort((x, y) => x - y) : null;
  return h`<div class="detail"><p>${s.name || ''}</p><p><strong>${zoneText(s)}${s.lev && a.zone ? ` on ${s.under}` : ''}.</strong> ${zp ? `That is roughly ${price(zp[0])} to ${price(zp[1])} on ${s.symbol} if it got there today. The estimate drifts each day.` : ''}
    ${a.wrongBelow ? `The uptrend view is wrong below ${price(a.wrongBelow)}.` : ''}</p>
  ${older ? h`<div class="plot" data-chart="${s.symbol}"><svg role="img" aria-label="Weekly price of ${s.key} with its 10-week and 40-week averages"></svg></div>` : h`<p class="mute">${S.busy['o' + s.key] === 'fail' ? 'Older prices couldn’t be read. Close and reopen to try again.' : 'Reading three years of prices for the chart.'}</p>`}
  <div class="two"><section><h3>The case for</h3>${r.yes.length ? h`<ul>${r.yes.map(x => h`<li>${x}</li>`)}</ul>` : h`<p>Nothing in the rules supports buying now.</p>`}</section><section><h3>The case against</h3><ul>${r.no.map(x => h`<li>${x}</li>`)}</ul></section>
  <section><h3>Technicals${s.lev ? ` for ${s.under}` : ''}</h3>${tab(tech)}</section>
  <section><h3>The business</h3>${biz ? h`${tab(biz)}${fc?.of ? h`<ul>${fc.checks.map(c => h`<li>${c.ok ? 'Pass' : 'Fail'}: ${c.text}</li>`)}</ul>` : ''}
    ${f ? h`<p><small>${f.period ? f.period + '. ' : ''}Found by Claude on the web ${f.date}. ${(f.sources || []).filter(safeUrl).slice(0, 3).map((u, i) => h`<a href="${u}">Source ${i + 1}</a> `)}</small></p>` : ''}
    ${sample ? h`<div class="row"><button data-do="fund" data-s="${s.key}" ${S.busy['f' + s.key] === true ? new Html('disabled') : ''}>${S.busy['f' + s.key] === true ? 'Searching' : f ? 'Update from the web' : 'Look up sales and margins'}</button>${typeof S.busy['f' + s.key] === 'string' ? h`<span class="stop">${S.busy['f' + s.key]}</span>` : ''}</div>` : ''}` : h`<p>This is a fund, so there are no company accounts to check.${s.lev ? ` Look at ${s.under} instead.` : ''}</p>`}</section></div>
  ${older ? ruleTable([core.history(older)], s.key, s) : ''}
  <div class="row"><button class="main" data-do="ticket" data-s="${s.symbol}" data-side="buy">Plan a buy</button>${s.held > 0 && holdings.some(x => x.symbol === s.symbol) ? h`<button data-do="ticket" data-s="${s.symbol}" data-side="sell">Plan a sale</button>` : ''}</div></div>`;
}

function ruleTable(hist, label, s) {
  const r = core.summarize(hist);
  if (!r.any) return h`<h3>How the rules did</h3><p>${label} hasn’t traded long enough to check. It needs over a year of prices.</p>`;
  const row = (name, x, on) => h`<tr><td data-l="When the rule said">${on ? h`<strong>${name}, as now</strong>` : name}</td><td data-l="Weeks" class="r">${x.weeks}${x.spells ? ` in ${x.spells}` : ''}</td><td data-l="Typical result" class="r">${signed(x.typical)}</td><td data-l="Ended higher" class="r">${pct(x.up)}</td><td data-l="Average against any week" class="r">${x.edge == null ? '–' : signed(x.edge)}</td><td data-l="Worst" class="r">${x.worst == null ? '–' : signed(x.worst)}</td></tr>`;
  return h`<h3>How the rules did on ${label}, 13 weeks later</h3><div class="scroll"><table class="stack"><thead><tr><th>When the rule said<th class="r">Weeks, in spells<th class="r">Typical result<th class="r">Ended higher<th class="r">Average against any week<th class="r">Worst</tr></thead><tbody>
  ${Object.entries(r.states).map(([k, x]) => row(core.STATES[k].label, x, s?.a.state === k))}${r.zone ? row('Bought at the top of the buy zone', { ...r.zone, spells: 0 }) : ''}${row('Any week', { ...r.any })}</tbody></table></div>
  <p><small>“Average against any week” is the number to watch: near zero or negative means the rule added nothing over buying at random. Weeks inside one spell overlap, so a handful of spells is weak evidence.</small></p>`;
}

function rules_() {
  const lack = needData(); if (lack) return lack;
  const keys = [...new Set(stocks.filter(s => !s.cash && s.ready).map(s => s.key))], have = keys.filter(k => S.older.has(k));
  return h`<h1>Did these rules work before?</h1><p>This replays the same rules on about three years of weekly prices, week by week, using only what was known at the time. It then looks 13 weeks ahead.</p>
  ${have.length < keys.length ? h`<div class="row"><button class="main" data-do="allrules" ${S.busy.rules ? new Html('disabled') : ''}>${S.busy.rules ? `Reading ${have.length} of ${keys.length}` : `Check all ${keys.length} stocks`}</button><small>Takes about ${Math.max(1, Math.ceil((keys.length - have.length) * 4 / 40))} min because of Questrade’s limit.</small></div>` : ''}
  ${have.length ? h`${ruleTable(have.map(k => core.history(S.older.get(k))), have.length === 1 ? have[0] : `${have.length} stocks together`)}<h2>What this can’t tell you</h2><ul><li>These are stocks you already picked, often because they did well. That flatters every row.</li><li>Three years is one kind of market. It leaves out trading costs, taxes and dividends.</li>${have.length > 1 ? h`<li>Stocks in the same industry move together, so ${have.length} stocks are fewer independent tests than they look.</li>` : ''}</ul>` : ''}
  <h2>The rules</h2><table><tbody>${[['Pullback in an uptrend', 'Price above the 40-week average, at or below the 10-week average, with the 10-week above the 40-week.'], ['Uptrend', 'Price above both averages, 10-week above 40-week.'], ['Stretched', 'An uptrend, but more than two normal weekly swings above the 10-week average.'], ['Trying to turn', 'Price back above one average while the other still points down.'], ['Downtrend', 'Price below both averages. No buy zone is shown, only the prices that would change the view.'], ['Buy zone', 'About one normal weekly swing deep, starting near the 10-week average and never reaching below the 40-week. A recent low that held can raise its floor.']].map(([k, v]) => h`<tr><td><strong>${k}</strong></td><td>${v}</td></tr>`)}</tbody></table>`;
}

function scanView() {
  const x = S.scan, head = h`<h2>Look beyond your list</h2>`;
  const btn = h`<div class="row"><button class="${x ? '' : 'main'}" data-do="scan" ${S.busy.scan || S.loading ? new Html('disabled') : ''}>${S.busy.scan || (x ? 'Scan again' : 'Scan the S&P 500')}</button>${S.busy.scanError ? h`<span class="stop">${S.busy.scanError}</span>` : x ? '' : h`<small>Takes about two minutes because of Questrade’s limit.</small>`}</div>`;
  if (!x) return h`${head}<p>Checks about 500 large US companies you don’t own for a fair P/E, a modest dip and a confirmed uptrend. It favours industries you own little of.</p>${btn}`;
  return h`${head}<p>${x.priced} companies checked, ${x.passed} passed on P/E and size of dip, the ${x.charted} largest across industries were charted, and ${x.inZone} ${x.inZone === 1 ? 'is' : 'are'} in a buy zone.${x.inZone > x.items.length ? ` Showing ${x.items.length}.` : ''}</p>
  ${x.items.length ? h`<div class="two" id="finds">${x.items.map(i => { const f = S.fundamentals[i.symbol], fc = core.fundamentalChecks(f), no = core.reasons({ a: i.a, theme: i.theme, pe: i.pe, fundamentals: f, symbol: i.symbol, share: 0, cap: 1 }).no, busy = S.busy['f' + i.symbol], mine = ex.themes.find(t => t.theme === i.theme)?.share || 0;
    return h`<div class="idea"><div><h3>${i.symbol}, ${i.name}</h3><p><small>${i.theme}, ${mine < 0.005 ? 'which you own none of directly' : `${pct(mine)} of your money now`}</small></p>
    <p>${core.STATES[i.a.state].label}, ${pct(i.below)} below its high. Price ${price(i.quote.last)}, buy zone ${price(i.a.zone[0])} to ${price(i.a.zone[1])}. ${coreLine(i.pe, f)}.${typeof f?.revenue === 'number' ? ` Sales of ${big(f.revenue, f.currency)} in the last 12 months.` : ''}${fc?.of ? ` Passes ${fc.passed} of ${fc.of} business checks.` : ''}</p>
    <p><strong>Against:</strong> ${no[0]}</p>${f ? h`<p><small>${f.period ? f.period + '. ' : ''}${f.sources.filter(safeUrl).map((u, n) => h`<a href="${u}">Source ${n + 1}</a> `)}</small></p>` : ''}${typeof busy === 'string' ? h`<p class="stop">${busy}</p>` : ''}</div>
    <div class="row" style="margin:0;flex-direction:column;align-items:stretch"><button data-do="ticket" data-s="${i.symbol}" data-side="buy" data-limit="${i.a.zone[1]}">Plan it</button>${sample && stale(f) ? h`<button data-do="fund" data-s="${i.symbol}" ${busy === true ? new Html('disabled') : ''}>${busy === true ? 'Searching' : 'Get sales'}</button>` : ''}</div></div>`; })}</div>` : h`<p>None are in a buy zone today. That happens in weak or very strong markets.</p>`}
  <p><small>This is a filter, not a pick. A low P/E can mean trouble the price already knows about, so read the news first. Smaller companies aren’t covered.</small></p>${btn}`;
}

function ideas_() {
  const lack = needData(); if (lack) return lack;
  const b = S.budget ?? S.settings.monthly ?? 0, ready = stocks.filter(s => s.ready || s.broad), m = core.newMoney(b, ready, ex, S.settings), sw = core.swaps(holdings, stocks.filter(s => s.ready), ex, S.settings);
  return h`<h1>Where the next dollars could go</h1>${S.loading ? h`<p class="mute">Still reading prices, so this list will change.</p>` : ''}
  <div class="two"><section><h2>New money</h2><label>Amount to invest, in US dollars<input id="budget" inputmode="decimal" value="${b || ''}" placeholder="For example 1000"></label>
  <div id="newmoney">${newMoneyList(m, b)}</div></section>
  <section><h2>Swaps</h2>${sw.length ? sw.map(w => h`<div class="idea"><div><h3>Sell ${money(w.amount)} of ${w.symbol}, ${w.to ? `buy ${w.to}` : 'keep the cash'}</h3><p><small>${w.accountName}${w.part < 0.99 ? `, about ${pct(w.part)} of the position` : ''}</small></p><p>${w.why}</p><p>${w.to ? `${w.to}: ${w.toWhy.charAt(0).toLowerCase() + w.toWhy.slice(1)}` : w.toWhy}.</p><ul>${w.against.map(x => h`<li>${x}</li>`)}</ul></div><button data-do="ticket" data-s="${w.symbol}" data-side="sell" data-account="${w.account}" data-amount="${w.amount}" data-then="${w.to || ''}">Plan it</button></div>`) : h`<p>No swap stands out. That is the usual answer.</p>`}</section></div>
  <section>${scanView()}</section>
  <p><small>Limits used: ${pct(S.settings.capName)} in one stock, ${pct(S.settings.capTheme)} in one theme, ${pct(S.settings.coreShare)} of new money to a broad fund first. <a href="#setup">Change them</a></small></p>`;
}
const newMoneyList = (m, b) => (!(b > 0) ? h`<p>Enter an amount to see a split.</p>` : h`${m.buys.map(x => h`<div class="idea"><div><h3>${money(x.amount)} into ${x.symbol}</h3><p>${x.why}${x.limit ? ` Limit at or below ${price(x.limit)}.` : ''}</p></div><button data-do="ticket" data-s="${x.symbol}" data-side="buy" data-amount="${x.amount}" data-limit="${x.limit || ''}">Plan it</button></div>`)}
  ${m.parked > 1 ? h`<div class="idea"><div><h3>Hold ${money(m.parked)} for now</h3><p>Nothing else is in its buy zone with room under your limits. A T-bill fund earns interest while you wait.</p></div></div>` : ''}
  ${m.waiting.length ? h`<h3 style="margin-top:20px">Why not the others</h3><ul>${m.waiting.map(w => h`<li><strong>${w.symbol}</strong>: ${w.why}${w.zone ? `, zone ${price(w.zone[0])} to ${price(w.zone[1])}` : w.flip ? `, look again above ${price(w.flip.first)}` : ''}</li>`)}</ul>` : ''}`);

/* ---------- trade ticket ---------- */
const blank = () => ({ symbol: '', side: 'buy', accountId: S.accounts.find(a => a.supportTrading !== false)?.id || '', by: 'amount', amount: '', qty: '', type: 'limit', limitPrice: '', duration: 'day' });
function trade_() {
  const lack = needData(); if (lack) return lack;
  const t = (S.ticket ||= blank()), opt = (v, l, cur) => h`<option value="${v}" ${v === cur ? new Html('selected') : ''}>${l}</option>`;
  if (S.sent) return sentView();
  return h`<h1>Plan a trade</h1><p>Nothing reaches the market from this page. Sending puts a request in your Questrade app, and it only trades if you approve it there.</p>
  <div class="two"><form id="ticket" autocomplete="off">
  <div class="pair"><label>Buy or sell<select id="t-side">${opt('buy', 'Buy', t.side)}${opt('sell', 'Sell', t.side)}</select></label><label>Stock<input id="t-symbol" list="syms" value="${t.symbol}" autocapitalize="characters" placeholder="Ticker"><datalist id="syms">${stocks.map(s => h`<option value="${s.symbol}">`)}</datalist></label></div>
  <label>Account<select id="t-accountId">${S.accounts.filter(a => a.supportTrading !== false).map(a => opt(a.id, `${a.name}, ${money(a.bal?.cash.USD || 0)} US and ${money(a.bal?.cash.CAD || 0)} CAD cash`, t.accountId))}</select></label>
  <div class="pair"><label>Size by<select id="t-by">${opt('amount', 'Dollar amount', t.by)}${opt('qty', 'Number of shares', t.by)}</select></label>${t.by === 'amount' ? h`<label>Dollars<input id="t-amount" inputmode="decimal" value="${t.amount}"></label>` : h`<label>Shares<input id="t-qty" inputmode="decimal" value="${t.qty}"></label>`}</div>
  <div class="pair"><label>Order type<select id="t-type">${opt('limit', 'Limit, your price', t.type)}${opt('market', 'Market, any price', t.type)}</select></label>${t.type === 'limit' ? h`<label>Limit price<input id="t-limitPrice" inputmode="decimal" value="${t.limitPrice}"></label>` : h`<span></span>`}</div>
  <label>Good for<select id="t-duration">${opt('day', 'Today only', t.duration)}${opt('gtc', 'Until cancelled', t.duration)}</select></label></form>
  <section class="panel" id="preview">${preview()}</section></div>`;
}
function order() {
  const t = S.ticket, q = S.quotes.get(t.symbol), limitPrice = num(t.limitPrice), at = t.type === 'limit' ? limitPrice : q?.last;
  const qty = t.by === 'amount' ? core.orderSize({ amount: num(t.amount), price: at, type: t.type, duration: t.duration }) : num(t.qty) || 0;
  return { ...t, limitPrice, qty, price: q?.last, q };
}
function preview() {
  const o = order(), acct = S.accounts.find(a => a.id === o.accountId), s = find(o.symbol);
  if (!o.symbol) return h`<h2 style="margin-top:0">Before and after</h2><p>Choose a stock to see what this trade does to your exposure.</p>`;
  if (!o.q) return h`<h2 style="margin-top:0">Before and after</h2><p>${S.busy.lookup === o.symbol ? `Looking up ${o.symbol}.` : `Questrade has no price for ${o.symbol}. Check the ticker.`}</p>`;
  const cur = o.q.currency, c = core.checkOrder(o, { heldQty: acct?.pos.find(p => p.symbol === o.symbol)?.qty || 0, cash: acct?.bal?.cash[cur], currency: cur, open: o.q.isOpen, state: s?.a.state });
  const value = usd(c.cost, cur) || 0, l = lever(o.symbol), under = underOf(l), theme = s?.theme || core.themeFor(S.meta, o.symbol);
  const next = core.applyTrade(positions, cashUsd, { symbol: o.symbol, side: o.side, value, lev: l?.lev, under, theme }), after = core.exposure(next.positions, Math.max(0, next.cash)), key = under || o.symbol;
  const sh = (e, f, k) => e[f].find(x => (x.key || x.theme) === k)?.share || 0, set = S.settings;
  const rows = [[`${key}, with leverage`, sh(ex, 'names', key), sh(after, 'names', key), core.isBasket(key) ? 9 : set.capName], [theme, sh(ex, 'themes', theme), sh(after, 'themes', theme), ['Broad market', 'Cash and T-bills'].includes(theme) ? 9 : set.capTheme], ['Leveraged funds', ex.leveragedShare, after.leveragedShare, set.capLeveraged]];
  const over = o.side === 'buy' ? rows.filter(r => r[2] > r[3] && r[2] > r[1]).map(r => `${r[0]} would be ${pct(r[2])}, over your ${pct(r[3])} limit.`) : [];
  return h`<h2 style="margin-top:0">${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.qty} ${o.symbol}${o.type === 'limit' && o.limitPrice ? ` at ${price(o.limitPrice)}` : ' at market'}</h2>
  <p>About ${money(c.cost, 2)} ${cur}. Last price ${price(o.q.last)}${o.q.bid ? `, bid ${price(o.q.bid)}, ask ${price(o.q.ask)}` : ''}.${s ? ` ${core.STATES[s.a.state].label}. ${zoneText(s)}.` : ''}</p>
  <table><thead><tr><th>Share of your money<th class="r">Now<th class="r">After</tr></thead><tbody>${rows.map(r => h`<tr><td>${r[0]}</td><td class="r">${pct(r[1], 1)}</td><td class="r"><strong>${pct(r[2], 1)}</strong></td></tr>`)}<tr><td>Everything moves like</td><td class="r">${ex.multiple.toFixed(2)}x</td><td class="r"><strong>${after.multiple.toFixed(2)}x</strong></td></tr></tbody></table>
  ${c.stop.length ? h`<ul class="stop">${c.stop.map(x => h`<li>${x}</li>`)}</ul>` : ''}${[...c.warn, ...over].length ? h`<ul>${[...c.warn, ...over].map(x => h`<li>${x}</li>`)}</ul>` : ''}
  ${S.ticket.then ? h`<p>Next step of the swap: buy ${S.ticket.then} once this sale has filled.</p>` : ''}
  ${S.busy.confirm ? h`<p><strong>Send this to your Questrade app for approval?</strong> ${acct?.name}, ${o.side} ${o.qty} ${o.symbol}, ${o.type === 'limit' ? `limit ${price(o.limitPrice)}` : 'market'}, ${o.duration === 'day' ? 'today only' : 'until cancelled'}.</p><div class="row"><button class="main" data-do="send" ${S.busy.send ? new Html('disabled') : ''}>${S.busy.send ? 'Sending' : 'Send for approval'}</button><button data-do="back">Back</button></div>` : h`<div class="row"><button class="main" data-do="confirm" ${c.stop.length ? new Html('disabled') : ''}>Review and send</button></div>`}
  ${S.busy.sendError ? h`<p class="stop">${S.busy.sendError}</p>` : ''}`;
}
const SAY = { pending_approval: 'Waiting for you in the Questrade app', executing: 'Approved, being placed', succeeded: 'Order placed', failed: 'Questrade couldn’t place it', denied: 'You declined it', expired: 'It timed out without approval' };
function sentView() {
  const x = S.sent;
  return h`<h1>${SAY[x.status] || 'Sent to Questrade'}</h1><p>${x.text}</p>${x.status === 'pending_approval' ? h`<p>Open the Questrade app and approve or decline the request. Nothing happens until you do.</p>` : x.status === 'succeeded' ? h`<p>Placed isn’t the same as filled. A limit order waits for its price. Check the fill in the Questrade app.</p>` : ''}
  <div class="row">${x.id && ['pending_approval', 'executing'].includes(x.status) ? h`<button class="main" data-do="check">Check again</button>` : ''}${x.then ? h`<button data-do="ticket" data-s="${x.then}" data-side="buy" data-account="${x.accountId}" data-amount="${x.cost}">Plan the ${x.then} buy</button>` : ''}<button data-do="another">Plan another trade</button></div>${S.busy.sendError ? h`<p class="stop">${S.busy.sendError}</p>` : ''}`;
}

function setup_() {
  const s = S.settings, f = (id, label, v, hint) => h`<label>${label}<input id="${id}" inputmode="decimal" value="${v}">${hint ? h`<small>${hint}</small>` : ''}</label>`;
  return h`<h1>Setup</h1><p>${db ? 'Saved privately to your Claude account. Nobody else who opens this page can see it.' : 'Saved in this browser only.'}</p>
  <div class="two"><section><h2>Your limits</h2><form id="limits">${f('l-monthly', 'New money each month, in US dollars', s.monthly || '')}${f('l-capName', 'Most in one stock, %', Math.round(s.capName * 100), 'Counts leveraged funds that follow it.')}${f('l-capTheme', 'Most in one theme, %', Math.round(s.capTheme * 100))}${f('l-capLeveraged', 'Most in leveraged funds, %', Math.round(s.capLeveraged * 100))}${f('l-coreShare', 'New money that goes to a broad fund first, %', Math.round(s.coreShare * 100))}<button class="main">Save limits</button><span id="saved" role="status"></span></form></section>
  <section><h2>Holdings outside Questrade</h2>${S.outside.length ? h`<table>${S.outside.map(o => { const q = S.quotes.get(o.symbol); return h`<tr><td><strong>${o.symbol}</strong><br><small>${o.place || ''}</small></td><td class="r">${+o.units.toFixed(2)} shares<br><small>${q ? `${money(q.last * o.units)} ${q.currency}` : ''}</small></td><td class="r"><button data-do="drop" data-id="${o.id}">Remove</button></td></tr>`; })}</table>` : h`<p>None yet. Add what you hold at another broker so your exposure is complete.</p>`}
  <form id="outside"><div class="pair"><label>Ticker<input id="o-symbol" placeholder="VFV.TO" autocapitalize="characters"><small>Add .TO for Toronto.</small></label><label>Where it is<input id="o-place" placeholder="Broker or account"></label></div><div class="pair"><label>Shares<input id="o-units" inputmode="decimal"></label><label>Or value today<input id="o-value" inputmode="decimal"><small>In the stock’s own currency.</small></label></div><button class="main">Add holding</button><span id="outsay" role="status"></span></form></section></div>`;
}

/* ---------- chart ---------- */
function drawCharts() {
  for (const box of document.querySelectorAll('[data-chart]')) {
    const s = find(box.dataset.chart), c = S.older.get(s?.key); if (!c) continue;
    const svg = box.querySelector('svg'), W = svg.clientWidth, H = 280, R = 92, B = 24, closes = c.map(x => x.close), from = Math.max(0, c.length - 104), pts = c.slice(from);
    const ma = n => pts.map((_, i) => core.sma(closes, n, from + i + 1)), f = ma(10), w = ma(40), z = s.a.zone || [];
    const all = [...pts.map(p => p.close), ...f, ...w, ...z].filter(x => x != null), lo = Math.min(...all), hi = Math.max(...all), pad = (hi - lo) * 0.06 || 1;
    const x = i => i / Math.max(1, pts.length - 1) * (W - R), y = v => (H - B) * (1 - (v - lo + pad) / (hi - lo + 2 * pad));
    const path = v => { let d = ''; v.forEach((p, i) => { if (p != null) d += `${d ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p).toFixed(1)}`; }); return d; };
    const ends = [['Price', pts.at(-1).close], ['10-week', f.at(-1)], ['40-week', w.at(-1)]].filter(e => e[1] != null).map(e => ({ n: e[0], y: y(e[1]) })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 16);
    const drop = Math.max(0, (ends.at(-1)?.y || 0) - (H - B)); ends.forEach(e => (e.y -= drop));
    const ticks = [0, .33, .66].map(k => Math.round(k * (pts.length - 1)));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = h`${z.length ? h`<rect x="0" width="${W - R}" y="${y(z[1])}" height="${Math.max(2, y(z[0]) - y(z[1]))}" fill="var(--blue)" opacity=".16"/><text x="4" y="${y(z[1]) - 5}">${s.a.tentative ? 'Possible zone' : 'Buy zone'}</text>` : ''}
      <line x1="0" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="var(--line)"/>
      <path d="${path(w)}" fill="none" stroke="var(--orange)" stroke-width="2"/><path d="${path(f)}" fill="none" stroke="var(--blue)" stroke-width="2"/><path d="${path(pts.map(p => p.close))}" fill="none" stroke="var(--ink)" stroke-width="2"/>
      ${ends.map(e => h`<line x1="${W - R + 4}" x2="${W - R + 14}" y1="${e.y}" y2="${e.y}" stroke="var(--${e.n === 'Price' ? 'ink' : e.n === '10-week' ? 'blue' : 'orange'})" stroke-width="3"/><text x="${W - R + 19}" y="${e.y + 4}">${e.n}</text>`)}
      ${ticks.map(i => h`<text x="${x(i)}" y="${H - 5}">${new Date(pts[i].t).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}</text>`)}<line class="cross" y1="0" y2="${H - B}" stroke="var(--mute)" visibility="hidden"/>`.s;
    let tip = box.querySelector('.tip');
    const cross = svg.querySelector('.cross');
    box.onpointermove = e => {
      const px = e.clientX - svg.getBoundingClientRect().left, i = Math.max(0, Math.min(pts.length - 1, Math.round(px / (W - R) * (pts.length - 1))));
      if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; box.append(tip); }
      tip.hidden = false; tip.textContent = `Week of ${new Date(pts[i].t + DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}: ${price(pts[i].close)}, 10-week ${price(f[i])}, 40-week ${price(w[i])}`;
      tip.style.left = Math.max(0, Math.min(x(i) + 10, W - tip.offsetWidth)) + 'px';
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    };
    box.onpointerleave = () => { if (tip) tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
  }
}
let lastW = innerWidth; addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; drawCharts(); } });

/* ---------- drawing the page ---------- */
const PAGES = { today: today_, stocks: stocks_, ideas: ideas_, trade: trade_, rules: rules_, setup: setup_ };
let shown = null;
function render(force) {
  const v = view();
  document.querySelectorAll('nav a').forEach(a => (a.hash === '#' + v ? (a.setAttribute('aria-current', 'page'), a.parentNode.scrollTo({ left: a.offsetLeft - a.parentNode.offsetLeft - 60 })) : a.removeAttribute('aria-current')));
  // Never redraw a form under someone's fingers. Prices still update the ticket's preview.
  const typing = document.activeElement?.matches?.('main input, main select');
  if (!force && shown === v && typing) { if (v === 'trade' && $('#preview')) $('#preview').innerHTML = preview().s; return; }
  const focus = document.activeElement?.closest?.('main') ? [document.activeElement.dataset?.do, document.activeElement.dataset?.s] : null;
  $('#view').innerHTML = PAGES[v]().s; shown = v; drawCharts();
  if (focus?.[0]) [...document.querySelectorAll(`main [data-do]`)].find(e => e.dataset.do === focus[0] && e.dataset.s === focus[1])?.focus({ preventScroll: true });
}
addEventListener('hashchange', () => { S.busy.confirm = false; render(true); scrollTo(0, 0); });

/* ---------- actions ---------- */
async function loadOlder(key) {
  if (S.older.has(key) || S.busy['o' + key] === true) return;
  const q = S.quotes.get(key), c = S.candles.get(q?.uuid); if (!c) return;
  S.busy['o' + key] = true;
  try { S.older.set(key, core.withLive(core.mergeCandles(await api.older(q.uuid), c.weekly), q, WEEK)); S.busy['o' + key] = false; } catch { S.busy['o' + key] = 'fail'; }
  render();
}
const searchError = e => (e?.code === 'rate_limited' ? 'You’ve hit your Claude limit for now. Try again later.' : e?.message?.slice(0, 120) || 'The search didn’t work. Try again.');
// Finds the core business numbers for up to four companies. Saves only those that came with a source.
async function lookUp(syms) {
  const nameOf = s => S.meta.get(s)?.description || S.scan?.items.find(i => i.symbol === s)?.name || '';
  const r = await sample.json(`Search the web for the latest reported results of ${syms.length === 1 ? 'this company' : 'each of these companies'}: ${syms.map(s => `${s}${nameOf(s) ? ` (${nameOf(s)})` : ''}`).join(', ')}. Today is ${today()}. Reply with JSON only:
{"items": [{"symbol": the ticker exactly as given, "revenue": total for the last 12 months as a plain number, "currency": its 3-letter code, "revenueGrowth": year over year growth of the latest quarter as a fraction, "operatingMargin": latest quarter as a fraction, "freeCashFlow": last 12 months as a plain number, "netDebtToEbitda": number, negative if it has net cash, "nextEarnings": "YYYY-MM-DD" or null, "period": "which quarter these come from, under 12 words", "sources": [up to 3 https URLs you used]}]}
Use null for anything you did not find in a source. Never estimate.`, { webSearch: true });
  const n = x => (typeof x === 'number' && isFinite(x) ? x : null), saved = [];
  for (const i of Array.isArray(r?.items) ? r.items : []) {
    if (!syms.includes(i?.symbol) || saved.includes(i.symbol)) continue;
    const day = String(i.nextEarnings || ''), sources = (Array.isArray(i.sources) ? i.sources : []).filter(safeUrl).slice(0, 3);
    if (!sources.length) continue;
    const v = { kind: 'fundamentals', symbol: i.symbol, date: today(), revenue: n(i.revenue), currency: /^[A-Z]{3}$/.test(i.currency) ? i.currency : 'USD', revenueGrowth: n(i.revenueGrowth), operatingMargin: n(i.operatingMargin), freeCashFlow: n(i.freeCashFlow), netDebtToEbitda: n(i.netDebtToEbitda), nextEarnings: /^\d{4}-\d\d-\d\d$/.test(day) && day >= today() ? day : null, period: String(i.period || '').slice(0, 90), sources };
    S.fundamentals[i.symbol] = v; saved.push(i.symbol);
    await save('fund-' + i.symbol.replace(/[^A-Za-z0-9]/g, '-'), v).catch(() => {});
  }
  return saved;
}
const ACT = {
  open(d) { S.open = S.open === d.s ? null : d.s; render(true); if (S.open) loadOlder(find(S.open).key); },
  async allrules() { S.busy.rules = true; render(true); for (const k of new Set(stocks.filter(s => !s.cash && s.ready).map(s => s.key))) await loadOlder(k); S.busy.rules = false; render(true); },
  ticket(d) {
    const hit = S.scan?.items.find(i => i.symbol === d.s);
    if (hit && !S.quotes.has(d.s)) { S.quotes.set(d.s, hit.quote); S.meta.set(d.s, { symbol: d.s, description: hit.name, sector: hit.theme, industry: hit.theme === 'Chips and memory' ? 'Semiconductors' : '' }); }
    const s = find(d.s), t = blank();
    Object.assign(t, { symbol: d.s, side: d.side, then: d.then || '' });
    const from = holdings.find(x => x.symbol === d.s); t.accountId = d.account || (d.side === 'sell' && from ? from.account : t.accountId);
    const q = S.quotes.get(d.s), z = s && !s.lev && s.a.zone && d.side === 'buy' ? Math.min(s.a.zone[1], q.last) : q?.last;
    t.limitPrice = (d.limit ? Math.min(+d.limit, q.last) : z)?.toFixed(2) || '';
    // Amounts elsewhere are in US dollars; the ticket uses the stock's own currency.
    if (d.amount) t.amount = (d.amount * (q?.currency === 'CAD' ? S.rate || 1 : 1)).toFixed(0);
    // Too few shares for a limit order to size well: use part shares, which need a market order.
    if (d.amount && +t.amount / (num(t.limitPrice) || q?.last || 1) < 3) t.type = 'market';
    S.ticket = t; S.sent = null; S.busy.confirm = false; S.busy.sendError = '';
    if (view() === 'trade') render(true); else location.hash = 'trade';
  },
  confirm() { S.busy.confirm = true; S.busy.sendError = ''; $('#preview').innerHTML = preview().s; },
  back() { S.busy.confirm = false; $('#preview').innerHTML = preview().s; },
  async send() {
    if (S.busy.send) return;
    const o = order(), acct = S.accounts.find(a => a.id === o.accountId), input = { operation: 'create', accountId: o.accountId, instrument: o.symbol, side: o.side, type: o.type, qty: o.qty, duration: o.duration };
    if (o.type === 'limit') input.limitPrice = o.limitPrice;
    S.busy.send = true; S.busy.sendError = ''; document.querySelectorAll('#ticket input,#ticket select').forEach(e => (e.disabled = true)); $('#preview').innerHTML = preview().s;
    try {
      const r = await api.order(input);
      S.sent = { id: r?.instructionId, status: r?.status, accountId: o.accountId, then: o.then, cost: usd(o.qty * (o.limitPrice || o.price), o.q.currency), text: `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.qty} ${o.symbol} in ${acct?.name}${o.type === 'limit' ? `, limit ${price(o.limitPrice)}` : ', at market'}.` };
      S.ticket = null;
    } catch (e) {
      S.busy.sendError = ['server_unavailable', 'upstream_error', 'cancelled'].includes(e?.code) ? 'No clear answer came back, so the request may have been sent. Check your Questrade app before trying again.' : e?.code === 'approval_required' ? 'Claude needs your permission to send orders from this page. Nothing was sent.' : explain(e);
    }
    S.busy.send = S.busy.confirm = false; render(true);
  },
  async check() { try { const r = await api.instruction(S.sent.id); S.sent.status = r?.status || S.sent.status; S.busy.sendError = ''; } catch (e) { S.busy.sendError = explain(e); } render(true); },
  async skip(d) {
    const u = new Date(Date.now() + 6 * DAY), until = `${u.getFullYear()}-${String(u.getMonth() + 1).padStart(2, '0')}-${String(u.getDate()).padStart(2, '0')}`;
    S.skips = { ...Object.fromEntries(Object.entries(S.skips).filter(([, v]) => v >= today())), [d.id]: until }; render(true);
    try { await save('skips', { kind: 'skips', ids: S.skips }); } catch { say('That skip didn’t save, so it may come back after a refresh.', true); }
  },
  async unskip() { S.skips = {}; render(true); try { await save('skips', { kind: 'skips', ids: {} }); } catch { say('That didn’t save. Try again.', true); } },
  another() { S.sent = null; S.ticket = null; S.busy.sendError = ''; render(true); },
  drop(d) { forget(d.id).catch(() => say('That couldn’t be removed. Try again.', true)); },
  async fund(d) {
    const k = 'f' + d.s; S.busy[k] = true; render(true);
    try { const got = await lookUp([d.s]); S.busy[k] = got.length ? false : 'No source was found, so nothing was saved.'; } catch (e) { S.busy[k] = searchError(e); }
    compute(); render(true);
  },
  async funds() {
    const all = missing(); let done = 0; S.busy.fundsError = '';
    try {
      for (let i = 0; i < all.length; i += 4) {
        S.busy.funds = `Searching, ${Math.min(i + 4, all.length)} of ${all.length}`; render(true);
        done += (await lookUp(all.slice(i, i + 4))).length; compute();
      }
      if (done < all.length) S.busy.fundsError = `Found ${done} of ${all.length}. The rest had no clear source.`;
    } catch (e) { S.busy.fundsError = searchError(e); }
    S.busy.funds = ''; compute(); render(true);
  },
  async scan() {
    if (S.busy.scan) return;
    const step = t => { S.busy.scan = t; render(); }; S.busy.scanError = ''; S.scan = null; step('Reading the list');
    try {
      const res = await fetch('sp500.json'); if (!res.ok) throw { message: 'The company list didn’t load. Refresh and try again.' };
      const list = await res.json(), own = new Set([...stocks.map(s => s.symbol), ...stocks.map(s => s.key)]);
      const q = await api.quotes(list.map(c => c.s), (i, n) => step(`Reading prices, ${i} of ${n}`));
      const first = core.screen(list, q, ex, own, S.settings), charted = [];
      for (const p of first.picks) {
        step(`Reading charts, ${charted.length + 1} of ${first.picks.length}`);
        const quote = q.get(p.symbol); let weekly;
        try { weekly = await api.weekly(quote.uuid); } catch (e) { if (e?.code !== 'tool_error') throw e; weekly = []; }
        charted.push({ ...p, quote, weekly, a: core.analyze({ weekly: core.withLive(weekly, quote, WEEK), quote }) });
      }
      S.scan = { at: Date.now(), listed: list.length, priced: first.priced, passed: first.passed, charted: charted.length, inZone: charted.filter(c => ['pullback', 'uptrend'].includes(c.a.state) && c.a.inZone).length, items: core.finds(charted, ex) };
    } catch (e) { S.busy.scanError = explain(e); }
    S.busy.scan = ''; render(true);
  },
  async scoop() {
    const mine = core.movers(stocks.filter(s => !s.cash).map(s => s.q)), all = [...new Map([...mine, ...core.movers(S.chipQuotes.filter(q => !mine.some(m => m.symbol === q.symbol)))].map(q => [q.symbol, q])).values()];
    S.busy.scoop = true; S.busy.scoopError = ''; render(true);
    try {
      const r = await sample.json(`Today is ${today()}. Search the web for why these tickers moved in the latest US session: ${all.map(q => `${q.symbol} ${(q.change * 100).toFixed(1)}%`).join(', ')}.
Reply with JSON only: {"summary": "two plain sentences on what drove chips and memory", "items": [{"symbol": "", "why": "under 22 words, plain English", "source": "https URL"}]}
Leave out any ticker where you found no specific reason in a source. Never guess.`, { webSearch: true });
      const items = {}; for (const i of Array.isArray(r?.items) ? r.items : []) if (all.some(q => q.symbol === i?.symbol) && safeUrl(i.source)) items[i.symbol] = { why: String(i.why || '').slice(0, 260), source: i.source };
      S.scoop = { kind: 'scoop', date: today(), summary: String(r?.summary || '').slice(0, 500), items };
      if (db) await save('scoop', S.scoop).catch(() => {});
    } catch (e) { S.busy.scoopError = e?.code === 'rate_limited' ? 'You’ve hit your Claude limit for now.' : 'The search didn’t work. Try again.'; }
    S.busy.scoop = false; render(true);
  },
};
document.addEventListener('click', e => { const b = e.target.closest('[data-do]'); if (b && !b.disabled) ACT[b.dataset.do](b.dataset); });
$('#refresh').addEventListener('click', () => { S.movesReady = false; if (api) load(); else boot(); });

let look;
document.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'budget') { S.budget = num(e.target.value) || 0; $('#newmoney').innerHTML = newMoneyList(core.newMoney(S.budget, stocks.filter(s => s.ready || s.broad), ex, S.settings), S.budget).s; }
  if (id.startsWith('t-')) {
    const k = id.slice(2), t = S.ticket; t[k] = k === 'symbol' ? e.target.value.trim().toUpperCase() : e.target.value; S.busy.confirm = false; S.busy.sendError = ''; t.then = k === 'symbol' || k === 'side' ? '' : t.then;
    if (k === 'symbol') {
      clearTimeout(look); const sym = t.symbol;
      const fill = () => { const q = S.quotes.get(sym); if (q && S.ticket?.symbol === sym) { S.ticket.limitPrice = q.last?.toFixed(2) || ''; const l = $('#t-limitPrice'); if (l) l.value = S.ticket.limitPrice; } if ($('#preview')) $('#preview').innerHTML = preview().s; };
      if (S.quotes.has(sym)) return fill();
      if (sym) { S.busy.lookup = sym; look = setTimeout(async () => { try { await quotes([sym]); if (S.quotes.has(sym)) await loadMeta(sym); } catch (x) { say(explain(x), true); } if (S.busy.lookup === sym) S.busy.lookup = ''; fill(); }, 700); }
    }
    if (k === 'by' || k === 'type') { render(true); $('#' + id)?.focus(); } else $('#preview').innerHTML = preview().s;
  }
});
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target;
  if (f.id === 'limits') {
    const p = (id, d) => { const x = num($('#l-' + id).value); return x == null ? d : Math.min(100, Math.max(0, x)) / 100; };
    const v = { monthly: Math.max(0, num($('#l-monthly').value) || 0), capName: p('capName', .15), capTheme: p('capTheme', .4), capLeveraged: p('capLeveraged', .1), coreShare: p('coreShare', .5) };
    try { S.settings = v; S.budget = null; await save('settings', v); compute(); if ($('#saved')) $('#saved').textContent = 'Saved.'; } catch { $('#saved').textContent = 'That didn’t save. Try again.'; }
  }
  if (f.id === 'outside') {
    const symbol = $('#o-symbol').value.trim().toUpperCase(), place = $('#o-place').value.trim().slice(0, 40), value = num($('#o-value').value), tell = t => { if ($('#outsay')) $('#outsay').textContent = t; };
    let units = num($('#o-units').value);
    if (!symbol) return tell('Enter a ticker.');
    if (!(units > 0) && !(value > 0)) return tell('Enter shares or a value.');
    tell('Checking the price.');
    try { if (!S.quotes.has(symbol)) await quotes([symbol]); } catch (x) { return tell(explain(x)); }
    const q = S.quotes.get(symbol); if (!q?.last) return tell(`Questrade has no price for ${symbol}. Toronto listings end in .TO.`);
    if (!(units > 0)) units = value / q.last;
    try { document.activeElement?.blur(); f.reset(); await save('out-' + Date.now().toString(36), { kind: 'outside', symbol, units, place }); } catch { tell('That didn’t save. Try again.'); }
  }
});

/* ---------- start ---------- */
async function boot() {
  const mcp = await window.claude?.use?.('mcp').catch(() => null);
  if (!mcp) {
    S.loading = false; S.error = 'This page reads Questrade through your own Claude account. Open it on claude.ai, signed in, with the Questrade connector added. If someone outside your organization shared it with you, ask Claude to publish your own copy from the project’s repository.';
    say(''); render(true); return;
  }
  api = makeClient(mcp, { onWait: s => { waiting = s; say(status); } });
  claude.use('sample').then(async s => { if (s && (await s.limits().catch(() => null))?.webSearch) { sample = s; render(); } }).catch(() => {});
  await connectSaved();
  await load();
  setInterval(refreshQuotes, 180000);
}
// Keep a half-written ticket when a new version of the page loads.
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ ticket: S.ticket, sent: S.sent, open: S.open, budget: S.budget }));
const restore = d => { if (d) for (const k of ['ticket', 'sent', 'open', 'budget']) if (d[k] != null) S[k] = d[k]; boot(); };
hot?.ready ? hot.ready(restore) : restore(hot?.data);
