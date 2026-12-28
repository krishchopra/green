// Ties it together for one person. Knows nothing about AWS or which texting service is in use.
import { questrade } from './questrade.js';
import { picture } from './picture.js';
import { tools } from './tools.js';
import { think } from './brain.js';
import { morning, alerts } from './scheduled.js';
import { withLock } from './store.js';
import { ny } from './time.js';

export const HELP = 'Text me like you would a friend:\n"how is MU?"\n"what should I do with $5k?"\n"any swaps?"\n"how much am I riding on chips?"\n"add AMD to my list"\n"stop" pauses my texts, "start" brings them back.\nI can plan a trade but not place one.';
const RELINK = 'I can\'t read your Questrade account any more. Make a new token in Questrade\'s API Centre, then run the "link" step from the setup guide.';
const DAILY = 100, KEEP = 12;

export function agent({ store, client, model, send, fetch, gap, now = Date.now }) {
  const load = id => store.get('user:' + id), save = u => store.put('user:' + u.id, u);
  const look = u => picture(u, questrade({ store, id: u.id, fetch, gap }));

  async function answer(u, text) {
    const word = text.toLowerCase().replace(/[^a-z?]/g, '');
    if (['help', 'tutorial', '?'].includes(word)) return HELP;
    if (['stop', 'unsubscribe', 'stopall'].includes(word)) { u.morning = u.alerts = false; await save(u); return null; }
    if (word === 'start') { u.morning = u.alerts = true; await save(u); return 'Morning texts and alerts are back on.'; }
    const t = now(), clock = ny(t), h = (await store.get('chat:' + u.id)) || { turns: [] };
    if (h.day !== clock.date) { h.day = clock.date; h.count = 0; }
    if (h.count >= DAILY) return h.count++ === DAILY ? (await store.put('chat:' + u.id, h, 7 * 86400), 'That\'s my limit for today. Back tomorrow.') : null;
    h.count++; await store.put('chat:' + u.id, h, 7 * 86400); // counted before the work, so failures count too
    const reply = await think({ client, model, history: h.turns, text: text.slice(0, 2000), when: `${clock.weekday} ${clock.date} ${clock.time}, regular market hours: ${clock.open ? 'yes' : 'no'}`, tools: tools({ pic: look(u), user: u, save: () => save(u), now }) });
    h.turns = [...h.turns, { role: 'user', text: text.slice(0, 2000) }, { role: 'assistant', text: reply }].slice(-KEEP);
    await store.put('chat:' + u.id, h, 7 * 86400);
    return reply;
  }

  return {
    async text({ from, text, channel }) {
      // One at a time per person, so a second text sees what the first one changed.
      return withLock(store, 'chat:' + from, async () => {
        const u = await load(from);
        if (!u) return;
        if (channel && u.channel !== channel) { u.channel = channel; await save(u); }
        let out;
        try { out = text ? await answer(u, text) : 'I can only read words for now.'; }
        catch (e) { console.error('reply failed:', e.name, e.message); out = e.code === 'relink' ? RELINK : 'Something broke on my end. Try again in a minute.'; }
        if (out) await send(u, out);
      }, { ttl: 280, wait: 240, pause: 1000 });
    },

    async scheduled(kind) {
      const clock = ny(now());
      for (const { id } of await store.list('user:')) {
        await withLock(store, 'chat:' + id, async () => {
          const u = await load(id);
          if (!u) return;
          try {
            // Runs on weekends too: using the token regularly is what keeps the link alive.
            await questrade({ store, id, fetch, gap }).refresh();
            if (clock.weekend || !u.channel) return;
            const key = 'auto:' + id, st = (await store.get(key)) || {};
            if (kind === 'morning' && u.morning !== false) {
              const m = await morning(look(u), st.date, now());
              if (m) { await store.put(key, { ...st, date: m.date }); await send(u, m.text); }
            }
            if (kind === 'alerts' && u.alerts !== false && clock.open) {
              const a = await alerts(look(u), st.alerts, now());
              await store.put(key, { ...st, alerts: a.state });
              if (a.texts.length) await send(u, a.texts.join('\n\n'));
            }
          } catch (e) {
            console.error(kind, 'failed:', e.name, e.message);
            if (e.code === 'relink' && u.channel && (u.morning !== false || u.alerts !== false) && (await store.once('told:' + id, 3 * 86400))) await send(u, RELINK).catch(() => {});
          }
        }, { ttl: 280, wait: 60, pause: 1000 }).catch(e => console.error(kind, 'skipped:', e.message));
      }
    },
  };
}
