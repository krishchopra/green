// AWS entry points. `web` receives texts and answers the texting service at once; `work` does the thinking.
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { channels } from './channels.js';
import { dynamoStore } from './store.js';
import { agent } from './agent.js';

let keys, keysAt = 0, st;
const secrets = async () => {
  if (!keys || Date.now() - keysAt > 3e5) { keys = JSON.parse((await new SSMClient({}).send(new GetParameterCommand({ Name: process.env.SECRETS, WithDecryption: true }))).Parameter.Value); keysAt = Date.now(); }
  return keys;
};
const store = () => (st ??= dynamoStore(process.env.TABLE));
const PATHS = { '/sms': 'sms', '/imessage': 'imessage' };

export async function receive(event, { secrets, store, start }) {
  const name = PATHS[event.rawPath], ch = channels[name];
  if (!ch) return { statusCode: 404 };
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
  const req = { raw, headers: event.headers || {}, url: `https://${event.requestContext.domainName}${event.rawPath}${event.rawQueryString ? '?' + event.rawQueryString : ''}` };
  if (!ch.verify(req, await secrets())) return { statusCode: 403 };
  const m = ch.parse(req);
  // Strangers get silence: only numbers added during setup are answered.
  if (!m?.id || !m.from || !(await store.get('user:' + m.from))) return ch.reply;
  const seen = `msg:${name}:${m.id}`;
  if (await store.once(seen, 86400)) {
    try { await start({ type: 'text', channel: name, from: m.from, text: m.text }); } catch (e) { await store.del(seen); throw e; }
  }
  return ch.reply;
}

export const web = async event => receive(event, {
  secrets, store: await store(),
  start: p => new LambdaClient({}).send(new InvokeCommand({ FunctionName: process.env.WORKER, InvocationType: 'Event', Payload: JSON.stringify(p) })),
});

export async function work(event) {
  const s = await store(), a = agent({ store: s, client: new AnthropicBedrock(), model: process.env.MODEL, send: async (u, text) => channels[u.channel].send(u.id, text, await secrets(), fetch) });
  if (event.type === 'text') await a.text(event); else await a.scheduled(event.type);
}
