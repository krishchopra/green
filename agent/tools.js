// What the agent can look up or change. Every number it texts must come from one of these.
import * as core from '../app/core.js';
import { CHIPS } from './picture.js';
import { ny } from './time.js';

const r2 = x => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const pc = x => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 10); // fraction to percent
const usd = x => (x == null ? null : Math.round(x));
export const ticker = s => { const t = String(s || '').trim().toUpperCase().replace(/^\$/, ''); return /^[A-Z][A-Z0-9.-]{0,14}$/.test(t) ? t : null; };
const need = s => { const t = ticker(s); if (!t) throw new Error('That is not a ticker symbol.'); return t; };
const S = { type: 'string' }, N = { type: 'number' }, B = { type: 'boolean' };
const def = (name, description, properties, required, run) => ({ name, description, input_schema: { type: 'object', properties, required, additionalProperties: false }, run });

export function card(s, set) {
  const a = s.a, why = s.cash ? { yes: [], no: [] } : core.reasons(a.price == null || !s.ready ? { ...s, a: { ...a, state: 'unknown' } } : s), rec = core.trackRecord(s);
  return {
    symbol: s.symbol, name: s.name, price: r2(s.q.last), currency: s.q.currency, price_time_new_york: s.q.time ? `${ny(s.q.time).date} ${ny(s.q.time).time}` : undefined, delayed_quote: s.q.delayed || undefined, halted: s.q.halted || undefined,
    ...(s.lev ? { leverage: `${s.lev}x daily`, follows: s.under, note: `Trend, zone, averages and RSI below are for ${s.under}, priced at ${r2(s.kq?.last)}.` } : {}),
    trend: s.cash ? 'Cash-like fund, no trend' : core.STATES[a.state].label, buy_zone: a.zone && a.zone.map(r2), in_buy_zone: a.inZone, buy_zone_is_tentative: a.tentative || undefined,
    view_is_wrong_below: r2(a.wrongBelow), prices_that_would_change_the_view: a.flip && { first: r2(a.flip.first), full: r2(a.flip.full) },
    avg_10_week: r2(a.fast), avg_40_week: r2(a.slow), rsi_14_day: r2(a.rsi), normal_weekly_swing_pct: pc(a.atrPct), from_52_week_high_pct: pc(a.fromHigh),
    pe: r2(s.pe), eps: s.lev ? undefined : r2(s.q.eps), dividend_yield_pct: r2(s.q.yield), market_cap: s.lev ? undefined : s.q.cap,
    held_usd: usd(s.held), share_of_money_with_leverage_pct: pc(s.share), limit_per_stock_pct: pc(set.capName), case_for: why.yes, case_against: why.no, past_signals: rec && { ...rec, edge_vs_average_week_pct: pc(rec.edge), edge: undefined },
  };
}
const theirs = b => ({ left_out_no_price: b.notes.length ? b.notes : undefined, options_not_counted: b.options.length ? b.options : undefined });

export function tools({ pic, user, save, now = Date.now }) {
  const known = async sym => { const s = await pic.stock(sym); if (!s) throw new Error(`Questrade has no price for ${sym}. Canadian listings end in .TO, such as VFV.TO.`); return s; };
  return [
    def('get_portfolio', 'Everything the person owns: Questrade accounts plus holdings they told us about elsewhere, with leverage counted. Values in US dollars.', {}, [], async () => {
      const b = await pic.all();
      return {
        total_usd: usd(b.ex.owned), moves_like_usd: usd(b.ex.gross), cash_usd: usd(b.cash), leveraged_funds_pct: pc(b.ex.leveragedShare), leveraged_limit_pct: pc(pic.settings.capLeveraged),
        holdings: b.holdings.map(h => ({ account: h.accountName, symbol: h.symbol, units: r2(h.qty), value_usd: usd(h.value), gain_pct: pc(h.gain) })),
        biggest_bets: b.ex.names.slice(0, 8).map(n => ({ name: n.key, through: n.parts, share_with_leverage_pct: pc(n.share) })), themes: b.ex.themes.map(t => ({ theme: t.theme, share_with_leverage_pct: pc(t.share) })), held_elsewhere: user.outside?.length ? user.outside : undefined, usd_to_cad: r2(b.rate), ...theirs(b),
      };
    }),
    def('check_stock', 'Full reading for one stock or fund: price, trend, buy zone, technicals, P/E, how much the person already has in it, and the case for and against. Use one call per ticker, several at once to compare.', { symbol: { ...S, description: 'Ticker, such as MU or VFV.TO' } }, ['symbol'], async i => card(await known(need(i.symbol)), pic.settings)),
    def('get_moves', 'Biggest price moves in the latest trading session, for the person\'s own stocks and for chip and memory stocks. Has no news, so it cannot say why.', {}, [], async () => {
      const b = await pic.all(), mine = b.stocks.filter(s => !s.cash).map(s => s.symbol), m = await pic.moves([...new Set([...mine, ...CHIPS])]);
      const row = x => ({ symbol: x.symbol, change_pct: r2(x.change), session: x.date });
      return { own: core.movers(m.filter(x => mine.includes(x.symbol)), 8).map(row), chips_and_memory: core.movers(m.filter(x => !mine.includes(x.symbol)), 6).map(row), session_still_open: ny(now()).open || undefined };
    }),
    def('what_to_do_now', 'The answer to "what should I do": up to three moves in order, or nothing, with the case against each, what nearly made it, and prices to watch. Matches the dashboard. Also lists every possible swap (sell X to buy Y).', {}, [], async () => {
      const b = await pic.all(), r = core.nextMoves({ ...b, settings: pic.settings, today: ny(now()).date });
      return {
        headline: r.headline, reason: r.reason, moves: r.moves.map(m => ({ do: m.title, account: m.accountName, near_price: r2(m.price), why: m.why, against: m.against, tax: m.tax, changes_if: m.change, past_record: m.record })), nearly: r.held, watch_for: r.triggers.map(t => t.text),
        other_swaps: core.swaps(b.holdings, b.stocks.filter(s => s.ready), b.ex, pic.settings).filter(w => !r.moves.some(m => m.symbol === w.symbol)).map(x => ({ sell: x.symbol, from: x.accountName, amount_usd: usd(x.amount), buy: x.to || 'nothing yet, keep the cash', why: x.why, against: x.against })), ...theirs(b),
      };
    }),
    def('split_new_money', 'How the rules would split an amount of new money, and what is waiting and why.', { amount_usd: { ...N, description: 'Leave out to use their usual monthly amount.' } }, [], async i => {
      const b = await pic.all(), amount = i.amount_usd ?? pic.settings.monthly;
      if (!(amount > 0)) throw new Error('No amount given and no monthly amount saved. Ask how much.');
      const m = core.newMoney(amount, b.stocks.filter(s => s.ready || s.broad), b.ex, pic.settings);
      return { amount_usd: amount, buys: m.buys.map(x => ({ symbol: x.symbol, amount_usd: usd(x.amount), limit_at_or_below: r2(x.limit), why: x.why })), keep_in_cash_usd: usd(m.parked), waiting: m.waiting.map(x => ({ symbol: x.symbol, why: x.why, buy_zone: x.zone?.map(r2) })), only_covers: 'stocks they own or watch' };
    }),
    def('scan_for_new_stocks', 'Checks about 500 large US companies they do not own for a fair P/E, a modest dip and a confirmed uptrend, favouring industries they own little of. A filter, not a pick. Takes a few seconds.', {}, [], async () => {
      const r = await pic.scan();
      return { companies_checked: r.priced, passed_first_filter: r.passed, charted: r.charted, in_a_buy_zone: r.items.map(x => ({ symbol: x.symbol, name: x.name, industry: x.theme, price: r2(x.quote.last), buy_zone: x.a.zone.map(r2), pe: r2(x.pe), below_high_pct: pc(x.below), trend: core.STATES[x.a.state].label, against: core.reasons({ a: x.a, theme: x.theme, pe: x.pe, symbol: x.symbol, share: 0, cap: 1 }).no[0] })) };
    }),
    def('plan_trade', 'Checks an order and shows how it would change their exposure. It does NOT place anything; texts cannot trade.', {
      symbol: S, side: { type: 'string', enum: ['buy', 'sell'] }, amount_usd: { ...N, description: 'Order size in the stock\'s own currency. Give this or units.' }, units: N, limit_price: { ...N, description: 'Leave out for a market order.' }, account: { ...S, description: 'Account name from get_portfolio' },
    }, ['symbol', 'side'], async i => {
      const s = await known(need(i.symbol)), b = await pic.all(), limit = i.limit_price > 0 ? i.limit_price : null, type = limit ? 'limit' : 'market', at = limit || s.q.last;
      const accts = b.accounts.filter(a => !i.account || a.name.toLowerCase() === i.account.toLowerCase());
      if (!accts.length) throw new Error(`No account called ${i.account}. They have: ${b.accounts.map(a => a.name).join(', ')}.`);
      const holds = accts.filter(a => a.pos.some(p => p.symbol === s.symbol)), pick = i.account ? accts[0] : i.side === 'sell' && holds.length === 1 ? holds[0] : accts.length === 1 ? accts[0] : null;
      const qty = i.units > 0 ? i.units : core.orderSize({ amount: i.amount_usd, price: at, type, duration: 'day' });
      const o = { accountId: pick?.name, symbol: s.symbol, side: i.side, type, duration: 'day', qty, limitPrice: limit, price: s.q.last };
      const chk = core.checkOrder(o, { heldQty: pick?.pos.find(p => p.symbol === s.symbol)?.qty || 0, cash: pick ? pick.bal.cash[s.q.currency] : null, currency: s.q.currency, open: ny(now()).open, state: s.a.state });
      const value = s.q.currency === 'CAD' ? (b.rate ? chk.cost / b.rate : null) : chk.cost;
      const next = value == null ? null : core.applyTrade(b.positions, b.cash, { symbol: s.symbol, side: i.side, value, lev: s.lev, under: s.under, theme: s.theme }), after = next && core.exposure(next.positions, Math.max(0, next.cash));
      return {
        placed: false, how_to_place: user.dashboard ? `Trade page of their dashboard: ${user.dashboard}` : 'the Questrade app, or the Trade page of their dashboard', order: { account: pick?.name || null, side: i.side, symbol: s.symbol, units: qty, type, limit_price: limit, cost: r2(chk.cost), currency: s.q.currency },
        must_fix: chk.stop, warnings: chk.warn, trend: core.STATES[s.a.state].label, buy_zone: s.a.zone?.map(r2),
        share_with_leverage_pct: { before: pc(s.share), after: pc(after?.names.find(n => n.key === s.key)?.share || 0), limit: pc(pic.settings.capName) }, accounts_to_choose_from: pick ? undefined : b.accounts.map(a => a.name),
      };
    }),
    def('edit_watchlist', 'Add tickers to, or remove them from, the list they follow by text. Returns the list. Call with neither to just read it.', { add: { type: 'array', items: S }, remove: { type: 'array', items: S } }, [], async i => {
      const list = new Set(user.watch || []), bad = [];
      for (const x of i.add || []) { const t = ticker(x); if (t && list.size < 40 && (await pic.stock(t))) list.add(t); else bad.push(x); }
      for (const x of i.remove || []) list.delete(ticker(x));
      user.watch = [...list]; if (i.add?.length || i.remove?.length) await save();
      return { watching: user.watch, not_added: bad.length ? bad : undefined };
    }),
    def('set_outside_holding', 'Save something they hold outside Questrade (such as Wealthsimple) in units, so it counts toward exposure. Zero units removes it. Only when they say so. If they give a dollar value, work out units from check_stock and tell them.', { symbol: S, units: N }, ['symbol', 'units'], async i => {
      const t = need(i.symbol); if (!(i.units >= 0)) throw new Error('Units must be zero or more.');
      if (i.units) await known(t);
      user.outside = [...(user.outside || []).filter(o => o.symbol !== t), ...(i.units ? [{ symbol: t, units: i.units }] : [])]; await save();
      return { outside: user.outside };
    }),
    def('set_preferences', 'Change their settings, only when they ask. Limits are percents.', {
      monthly_usd: N, limit_per_stock_pct: N, limit_per_theme_pct: N, limit_leveraged_pct: N, broad_fund_share_pct: { ...N, description: 'Part of new money that always goes to a broad fund' }, morning_text: B, alerts: B,
    }, [], async i => {
      const set = { ...user.settings }, frac = (k, v) => { if (v == null) return; if (!(v >= 0 && v <= 100)) throw new Error('Percents run from 0 to 100.'); set[k] = v / 100; };
      if (i.monthly_usd != null) { if (!(i.monthly_usd >= 0)) throw new Error('The amount must be zero or more.'); set.monthly = i.monthly_usd; }
      frac('capName', i.limit_per_stock_pct); frac('capTheme', i.limit_per_theme_pct); frac('capLeveraged', i.limit_leveraged_pct); frac('coreShare', i.broad_fund_share_pct);
      if (i.morning_text != null) user.morning = i.morning_text;
      if (i.alerts != null) user.alerts = i.alerts;
      user.settings = set; await save();
      const e = { ...core.DEFAULTS, ...set };
      return { monthly_usd: e.monthly, limit_per_stock_pct: pc(e.capName), limit_per_theme_pct: pc(e.capTheme), limit_leveraged_pct: pc(e.capLeveraged), broad_fund_share_pct: pc(e.coreShare), morning_text: user.morning !== false, alerts: user.alerts !== false };
    }),
  ];
}
