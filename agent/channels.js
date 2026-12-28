// Texting services. Each one checks that a request really came from it, reads it, and sends replies.
// Adding a service means adding one entry here.
import { createHmac, timingSafeEqual } from 'node:crypto';

const same = (a, b) => { const x = Buffer.from(a || ''), y = Buffer.from(b || ''); return x.length === y.length && timingSafeEqual(x, y); };
export const phone = s => { const d = String(s || '').replace(/[^\d+]/g, ''); return /^\+\d{8,15}$/.test(d) ? d : /^1\d{10}$/.test(d) ? '+' + d : /^\d{10}$/.test(d) ? '+1' + d : null; };

// Curly quotes and dashes push a text into a costlier encoding with less than half the room per part.
export const plain = s => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2012-\u2015\u2212]/g, '-').replace(/\u2026/g, '...').replace(/\u2022/g, '-').replace(/\u00a0/g, ' ')
  .replace(/[^\n\x20-\x7e\u00a3\u00e0\u00e8\u00e9\u00f9]/g, '').replace(/ {2,}/g, ' ').trim();

export function split(s, max = 1500) {
  const out = [];
  while (s.length > max) {
    let i = s.lastIndexOf('\n', max); if (i < max / 2) i = s.lastIndexOf(' ', max); if (i < max / 2) i = max;
    out.push(s.slice(0, i).trim()); s = s.slice(i).trim();
  }
  if (s) out.push(s);
  return out;
}
async function ok(res, who) {
  if (res.ok) return;
  let code = ''; try { const b = await res.json(); code = b.code || b.error_code || ''; } catch { /* no detail */ }
  throw new Error(`${who} refused the message (${res.status}${code ? ', code ' + code : ''})`); // never log the body: it can hold the text
}

export const channels = {
  sms: {
    // Twilio signs the full address plus every form field, sorted by name.
    verify({ url, raw, headers }, s) {
      if (!s.twilioToken) return false;
      const f = new URLSearchParams(raw), data = [...new Set(f.keys())].sort().reduce((o, k) => o + [...new Set(f.getAll(k))].sort().map(v => k + v).join(''), url);
      return same(headers['x-twilio-signature'], createHmac('sha1', s.twilioToken).update(data, 'utf8').digest('base64'));
    },
    parse({ raw }) { const f = new URLSearchParams(raw); return { id: f.get('MessageSid'), from: phone(f.get('From')), text: (f.get('Body') || '').trim() }; },
    reply: { statusCode: 200, headers: { 'content-type': 'text/xml' }, body: '<Response/>' },
    async send(to, text, s, fetch) {
      for (const Body of split(plain(text))) await ok(await fetch(`https://api.twilio.com/2010-04-01/Accounts/${s.twilioSid}/Messages.json`, {
        method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${s.twilioSid}:${s.twilioToken}`).toString('base64') }, body: new URLSearchParams({ To: to, From: s.twilioFrom, Body }),
      }), 'Twilio');
    },
  },
  imessage: {
    // Sendblue signs "timestamp.body". Old timestamps are refused so a captured request can't be replayed.
    verify({ raw, headers }, s, now = Date.now()) {
      if (!s.sendblueWebhookSecret) return false;
      const p = Object.fromEntries((headers['x-sendblue-signature'] || '').split(',').map(x => x.trim().split('=')));
      if (!p.t || !(Math.abs(now / 1000 - +p.t) <= 300)) return false;
      return same(p.v1, createHmac('sha256', s.sendblueWebhookSecret).update(`${p.t}.${raw}`).digest('hex'));
    },
    parse({ raw }) {
      const b = JSON.parse(raw);
      if (b.is_outbound || b.group_id) return null; // our own messages, and group chats where others would see holdings
      return { id: b.message_handle, from: phone(b.from_number), text: String(b.content || '').trim() };
    },
    reply: { statusCode: 200, body: 'ok' },
    async send(to, text, s, fetch) {
      for (const content of split(text, 3000)) await ok(await fetch('https://api.sendblue.com/api/send-message', {
        method: 'POST', headers: { 'content-type': 'application/json', 'sb-api-key-id': s.sendblueKey, 'sb-api-secret-key': s.sendblueSecret }, body: JSON.stringify({ number: to, from_number: s.sendblueFrom, content }),
      }), 'Sendblue');
    },
  },
};
