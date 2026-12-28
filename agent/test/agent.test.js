import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { agent, HELP } from '../agent.js';
import { channels, phone, plain, split } from '../channels.js';
import { memoryStore, withLock } from '../store.js';
import { questrade } from '../questrade.js';
import { picture } from '../picture.js';
import { alerts, morning } from '../scheduled.js';
import { receive } from '../lambda.js';
import { fake, claude, NOW } from './fake.js';

const ME = '+15550001111';
async function setup({ user, calls = [], reply, ...opt } = {}) {
  const store = memoryStore(), q = fake(opt), sent = [], client = claude(calls, reply);
  await store.put('user:' + ME, { id: ME, channel: 'sms', watch: ['AAA'], outside: [{ symbol: 'VFV.TO', units: 10 }], ...user });
  await store.put('token:' + ME, { refresh: 'first' });
  const clock = { t: NOW }, a = agent({ store, client, fetch: q.fetch, gap: 0, now: () => clock.t, send: async (u, t) => { sent.push(t); } });
  return { store, q, sent, client, a, clock, say: text => a.text({ from: ME, text, channel: 'sms' }), user: () => store.get('user:' + ME) };
}
const ask = async (name, input = {}, opt = {}) => { const s = await setup({ calls: [[name, input]], ...opt }); await s.say('hi'); return { ...s, out: JSON.parse(s.sent[0])[0] }; };

test('Twilio signatures match the ones Twilio\'s own library makes, and changes are refused', () => {
  const raw = new URLSearchParams({ To: '+15550001111', From: '+15550002222', Body: 'how is MU?', MessageSid: 'SM1' }).toString();
  const req = { raw, url: 'https://example.test/sms', headers: { 'x-twilio-signature': '7cWJWBb+zRr7BbR+10kYoxbiXjQ=' } };
  assert.ok(channels.sms.verify(req, { twilioToken: '12345' }));
  assert.ok(!channels.sms.verify({ ...req, raw: raw.replace('MU', 'AMD') }, { twilioToken: '12345' }));
  assert.ok(!channels.sms.verify({ ...req, headers: {} }, { twilioToken: '12345' }));
  assert.ok(!channels.sms.verify(req, {}));
});

test('Sendblue signatures are checked and old requests refused', () => {
  const raw = '{"content":"hi"}', t = 1000, sig = createHmac('sha256', 's').update(`${t}.${raw}`).digest('hex'), req = { raw, headers: { 'x-sendblue-signature': `t=${t},v1=${sig}` } }, s = { sendblueWebhookSecret: 's' };
  assert.ok(channels.imessage.verify(req, s, 1000e3));
  assert.ok(!channels.imessage.verify(req, s, 1400e3));
  assert.ok(!channels.imessage.verify({ ...req, raw: raw + ' ' }, s, 1000e3));
  assert.ok(!channels.imessage.verify({ raw, headers: {} }, s, 1000e3));
  assert.equal(channels.imessage.parse({ raw: '{"is_outbound":true}' }), null);
  assert.equal(channels.imessage.parse({ raw: '{"group_id":"g","from_number":"+15550001111","content":"x"}' }), null);
});

test('text helpers', () => {
  assert.equal(phone('(416) 555-0123'), '+14165550123'); assert.equal(phone('nope'), null);
  assert.equal(plain('It’s “up” – 5% 📈'), 'It\'s "up" - 5%');
  const parts = split('word '.repeat(700)); assert.ok(parts.length === 3 && parts.every(p => p.length <= 1500));
});

test('a text from a stranger is ignored, a repeat is dropped, and a failed hand-off can be retried', async () => {
  const store = memoryStore(), started = [], secrets = async () => ({ twilioToken: 'k' });
  const event = (From, sid) => {
    const p = { Body: 'hi', From, MessageSid: sid }, url = 'https://x.test/sms';
    return { rawPath: '/sms', body: new URLSearchParams(p).toString(), requestContext: { domainName: 'x.test' }, headers: { 'x-twilio-signature': createHmac('sha1', 'k').update(url + Object.keys(p).sort().map(k => k + p[k]).join('')).digest('base64') } };
  };
  const go = (e, start = async p => { started.push(p); }) => receive(e, { secrets, store, start });
  assert.equal((await go(event(ME, 'a'))).statusCode, 200); assert.equal(started.length, 0);
  await store.put('user:' + ME, { id: ME });
  await assert.rejects(go(event(ME, 'a'), async () => { throw new Error('down'); }));
  await go(event(ME, 'a')); await go(event(ME, 'a'));
  assert.deepEqual(started, [{ type: 'text', channel: 'sms', from: ME, text: 'hi' }]);
  assert.equal((await go({ ...event(ME, 'b'), headers: {} })).statusCode, 403);
  assert.equal((await go({ ...event(ME, 'b'), rawPath: '/other' })).statusCode, 404);
});

test('the single-use token is spent once even when many reads start together, and the next one is saved', async () => {
  const store = memoryStore(), q = fake(); await store.put('token:x', { refresh: 'first' });
  const go = () => questrade({ store, id: 'x', fetch: q.fetch, gap: 0 }).accounts();
  await Promise.all([go(), go(), go()]);
  assert.equal(q.log.filter(p => p === '/oauth2/token').length, 1);
  assert.equal((await store.get('token:x')).refresh, 'next1');
  q.state.access = 'revoked'; await go(); // a refused access token is renewed once
  assert.equal((await store.get('token:x')).refresh, 'next2');
});

test('a dead Questrade link is explained by text', async () => {
  const s = await setup({ calls: [['get_portfolio', {}]] }); s.q.state.valid = 'other';
  await s.say('how am I doing?');
  assert.match(s.sent[0], /can't read your Questrade/);
  await s.a.scheduled('morning'); await s.a.scheduled('morning');
  assert.equal(s.sent.length, 2); // told once by the schedule, not every day
});

test('portfolio counts leverage, outside holdings and currency, and never shows account numbers', async () => {
  const { out, client } = await ask('get_portfolio');
  const mcu = 200 * (30 + 1.79), dip = 20 * (188 - 3 * 2.2), vfv = 10 * (100 + 179 * 0.3) / 1.4;
  assert.ok(Math.abs(out.total_usd - (mcu + dip + 4000 + vfv)) <= 1);
  assert.ok(Math.abs(out.moves_like_usd - (mcu * 2 + dip + vfv)) <= 1);
  assert.equal(out.biggest_bets[0].name, 'MICO'); // the largest company with that word, not the first match
  assert.ok(!JSON.stringify(client.seen).includes('9000'));
});

test('a leveraged fund is judged by what it follows, with no buy zone in a downtrend', async () => {
  const { out } = await ask('check_stock', { symbol: 'mcu' });
  assert.equal(out.follows, 'MICO'); assert.equal(out.trend, 'Downtrend'); assert.equal(out.buy_zone, null);
  assert.ok(out.prices_that_would_change_the_view.full > 0 && out.case_against.length);
});

test('a stock nobody owns can be checked, and an unknown one gets a clear error', async () => {
  assert.equal((await ask('check_stock', { symbol: 'NVDA' })).out.held_usd, 0);
  assert.match((await ask('check_stock', { symbol: 'ZZZZ' })).out.error, /no price for ZZZZ/);
  assert.match((await ask('check_stock', { symbol: 'a b; c' })).out.error, /not a ticker/);
});

test('planning a trade shows the effect and places nothing', async () => {
  const { out, q } = await ask('plan_trade', { symbol: 'NVDA', side: 'buy', amount_usd: 1000, limit_price: 130, account: 'tfsa' }, { cash: 500 });
  assert.equal(out.placed, false); assert.equal(out.order.units, 7); assert.ok(out.warnings.some(w => /costs more/.test(w)));
  assert.ok(out.share_with_leverage_pct.after > 0 && out.share_with_leverage_pct.before === 0);
  assert.ok(!q.log.some(p => /order/.test(p)));
  assert.ok((await ask('plan_trade', { symbol: 'DIP', side: 'sell', units: 500 })).out.must_fix.some(x => /You hold 20/.test(x)));
});

test('what to do, new money, moves and the scan all answer', async () => {
  const now = (await ask('what_to_do_now', {}, { cash: 3000 })).out; assert.ok(now.headline && Array.isArray(now.moves));
  const money = (await ask('split_new_money', { amount_usd: 1000 })).out; assert.ok(money.buys.length || money.keep_in_cash_usd);
  assert.match((await ask('split_new_money')).out.error, /Ask how much/);
  assert.ok((await ask('get_moves')).out.own.every(x => x.session === '2026-12-28'));
  assert.ok((await ask('scan_for_new_stocks')).out.companies_checked >= 1);
});

test('watchlist, outside holdings and preferences are saved per person', async () => {
  const w = await ask('edit_watchlist', { add: ['NVDA', 'ZZZZ'], remove: ['AAA'] }); assert.deepEqual(w.out, { watching: ['NVDA'], not_added: ['ZZZZ'] }); assert.deepEqual((await w.user()).watch, ['NVDA']);
  const o = await ask('set_outside_holding', { symbol: 'VFV.TO', units: 0 }); assert.deepEqual((await o.user()).outside, []);
  const p = await ask('set_preferences', { monthly_usd: 5000, limit_leveraged_pct: 20, alerts: false }); assert.equal(p.out.limit_leveraged_pct, 20); assert.equal((await p.user()).settings.capLeveraged, 0.2); assert.equal((await p.user()).alerts, false);
  assert.match((await ask('set_preferences', { limit_per_stock_pct: 900 })).out.error, /0 to 100/);
});

test('conversation is remembered, thinking is passed back untouched, and help and stop need no Claude', async () => {
  const s = await setup({ calls: [['edit_watchlist', {}]], reply: () => 'ok' });
  await s.say('first'); await s.say('second');
  assert.equal(s.client.seen[1].messages.at(-2).content[0].type, 'thinking');
  assert.deepEqual(s.client.seen[2].messages.slice(0, 2), [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'ok' }]);
  const n = s.client.seen.length;
  await s.say('Help!'); assert.equal(s.sent.at(-1), HELP);
  await s.say('STOP'); assert.equal(s.sent.at(-1), HELP); assert.equal((await s.user()).morning, false);
  await s.a.scheduled('morning'); assert.equal(s.sent.at(-1), HELP);
  await s.say('start'); assert.equal((await s.user()).alerts, true); assert.equal(s.client.seen.length, n);
});

test('a daily limit caps cost', async () => {
  const s = await setup({ reply: () => 'ok' }); await s.store.put('chat:' + ME, { turns: [], day: '2026-12-28', count: 100 });
  await s.say('a'); await s.say('b'); assert.equal(s.sent.length, 1); assert.match(s.sent[0], /limit for today/); assert.equal(s.client.seen.length, 0);
});

test('a failure inside Claude becomes a short apology', async () => {
  const s = await setup(); s.client.messages.create = async () => { throw new Error('boom'); };
  await s.say('x'); assert.match(s.sent[0], /Something broke/);
});

test('morning text covers the last finished session once, on weekdays, without dollar totals', async () => {
  const s = await setup(); s.clock.t = Date.parse('2026-12-28T13:00:00Z');
  await s.a.scheduled('morning'); await s.a.scheduled('morning');
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0], /Friday's biggest moves/); assert.match(s.sent[0], /In a downtrend: MICO/); assert.ok(!s.sent[0].includes('$'));
  s.clock.t = Date.parse('2026-12-27T13:00:00Z'); await s.store.del('auto:' + ME); await s.a.scheduled('morning');
  assert.equal(s.sent.length, 1);
});

test('alerts are silent on the first look, then fire on a change, once per cooldown, up to three a day', async () => {
  const st = (key, zone, state = 'pullback', held = 0) => ({ key, symbol: key, ready: true, held, share: 0, cap: 0.15, a: { state, price: 10, zone: state === 'downtrend' ? null : [9, 11], inZone: zone, wrongBelow: 8, flip: { first: 11, full: 12 } } });
  const pic = l => ({ all: async () => ({ stocks: l }) });
  let r = await alerts(pic([st('A', false), st('B', true, 'pullback', 5)]), undefined, NOW); assert.equal(r.texts.length, 0);
  r = await alerts(pic([st('A', true), st('B', false, 'downtrend', 5)]), r.state, NOW); assert.equal(r.texts.length, 2); assert.match(r.texts[1], /slipped into a downtrend/);
  r = await alerts(pic([st('A', false)]), r.state, NOW); r = await alerts(pic([st('A', true)]), r.state, NOW + 864e5); assert.equal(r.texts.length, 0);
  const five = z => ['C', 'D', 'E', 'F', 'G'].map(k => st(k, z)); r = await alerts(pic(five(false)), undefined, NOW);
  r = await alerts(pic(five(true)), r.state, NOW); assert.equal(r.texts.length, 3);
  r = await alerts(pic(five(true)), r.state, NOW + 864e5); assert.equal(r.texts.length, 2); // the rest come the next day
});

test('a lock left behind by a crash expires, and one person\'s lock can\'t be released by another holder', async () => {
  const s = memoryStore(); await s.once('lock:x', 0.05, 'old');
  let ran = 0; await withLock(s, 'x', async () => { ran++; await s.release('lock:x', 'old'); assert.equal(await s.once('lock:x', 1, 'new'), false); }, { pause: 20 });
  assert.equal(ran, 1);
});
