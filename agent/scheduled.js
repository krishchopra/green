// Texts sent without being asked: the weekday morning text, and alerts when a stock's reading changes.
// Written by code, not by Claude, so they are the same every day and cost nothing to think up.
import * as core from '../app/core.js';
import { CHIPS } from './picture.js';
import { ny } from './time.js';

const pct = x => `${x < 0 ? '-' : '+'}${Math.abs(x).toFixed(1)}%`, px = x => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = d => new Date(d + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const target = s => (s.lev ? `${s.key} (you hold ${s.symbol})` : s.symbol);
// A stock and a leveraged fund on it share one reading, so mention it once.
const unique = list => [...new Map(list.map(s => [s.key, s])).values()];

// Returns null when that session was already covered, which is how holidays are skipped.
export async function morning(pic, lastSent, now) {
  const today = ny(now).date, b = await pic.all(), all = b.stocks, mine = all.filter(s => !s.cash).map(s => s.symbol);
  const m = await pic.moves([...new Set([...mine, ...CHIPS])], today), date = m.map(x => x.date).sort().at(-1);
  if (!date || date === lastSent) return null;
  const recent = m.filter(x => x.date === date), line = l => l.map(x => `${x.symbol} ${pct(x.change)}`).join(', ');
  const own = core.movers(recent.filter(x => mine.includes(x.symbol)), 5), chips = core.movers(recent.filter(x => !mine.includes(x.symbol)), 4);
  const zone = unique(all.filter(s => s.ready && s.a.inZone && !s.a.tentative && !s.broad)), down = unique(all.filter(s => s.ready && s.held && s.a.state === 'downtrend')), next = core.nextMoves({ ...b, settings: pic.settings, today });
  const out = [`Morning scoop. ${day(date)}'s biggest moves:`];
  if (own.length) out.push(`Yours: ${line(own)}`);
  if (chips.length) out.push(`Chips: ${line(chips)}`);
  out.push(zone.length ? `In a buy zone: ${zone.slice(0, 4).map(s => `${target(s)} ${px(s.a.zone[0])}-${px(s.a.zone[1])}${s.share > s.cap && !core.isBasket(s.key) ? ', but over your limit' : ''}`).join('; ')}` : 'Nothing you follow is in a buy zone.');
  if (down.length) out.push(`In a downtrend: ${down.slice(0, 5).map(s => s.key).join(', ')}`);
  out.push(next.moves.length ? `${next.headline}. Text "what should I do" to see ${next.moves.length === 1 ? 'it' : 'them'}.` : 'Nothing to do today.');
  return { text: out.join('\n'), date };
}

export const COOLDOWN = 3 * 864e5, PER_DAY = 3;
// Compares today's readings with the last ones. The first look only records, so nobody gets a burst of texts on day one.
export async function alerts(pic, state, now) {
  const next = { seen: { ...state?.seen }, sent: { ...state?.sent }, day: state?.day, count: state?.count || 0 }, today = ny(now).date, texts = [];
  if (next.day !== today) { next.day = today; next.count = 0; }
  for (const s of unique((await pic.all()).stocks.filter(x => x.ready && !x.broad && x.a.state !== 'unknown'))) {
    const old = next.seen[s.key], zone = s.a.inZone && !s.a.tentative, news = [];
    if (old && zone && !old.zone) news.push(['zone', `${target(s)} just entered its buy zone at ${px(s.a.price)} (${px(s.a.zone[0])}-${px(s.a.zone[1])}). The view is wrong below ${px(s.a.wrongBelow)}.${s.share > s.cap && !core.isBasket(s.key) ? ` You already have ${Math.round(s.share * 100)}% of your money on it, over your limit.` : ''}`]);
    if (old && s.held && s.a.state === 'downtrend' && old.state !== 'downtrend') news.push(['down', `${target(s)} slipped into a downtrend at ${px(s.a.price)}, below both its 10- and 40-week averages. Back above ${px(s.a.flip.full)} would change that.`]);
    let held = false;
    for (const [kind, text] of news) {
      const k = `${s.key}:${kind}`;
      if (now - (next.sent[k] || 0) < COOLDOWN) continue;
      if (next.count >= PER_DAY) { held = true; continue; } // keep the old reading, so it is offered again tomorrow
      next.sent[k] = now; next.count++; texts.push(text);
    }
    if (!held) next.seen[s.key] = { zone, state: s.a.state };
  }
  return { texts, state: next };
}
