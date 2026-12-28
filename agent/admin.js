// Setup and upkeep, run from AWS CloudShell. Secrets are typed at a prompt so they stay out of the shell history.
import { createInterface } from 'node:readline/promises';
import { SSMClient, GetParameterCommand, PutParameterCommand } from '@aws-sdk/client-ssm';
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { dynamoStore } from './store.js';
import { channels, phone } from './channels.js';
import { questrade } from './questrade.js';
import { agent } from './agent.js';

const TABLE = 'green-agent', SECRETS = '/green/agent', ssm = new SSMClient({});
const rl = createInterface({ input: process.stdin, output: process.stdout }), ask = async q => (await rl.question(q)).trim();
const [cmd, who, ...rest] = process.argv.slice(2), store = await dynamoStore(TABLE);
const die = m => { console.error(m); process.exit(1); };
const id = () => phone(who) || die('Give the phone number with its country code, such as +14165550123.');
const user = async () => (await store.get('user:' + id())) || die('No such person. Run "add" first.');
const secrets = () => ssm.send(new GetParameterCommand({ Name: SECRETS, WithDecryption: true })).then(r => JSON.parse(r.Parameter.Value), e => { if (e.name === 'ParameterNotFound') return {}; throw e; });

async function link(u) {
  const refresh = await ask('Questrade token (API Centre > your app > New manual authorization): ');
  await store.put('token:' + u.id, { refresh });
  const n = (await questrade({ store, id: u.id }).accounts()).length;
  console.log(`Linked. Found ${n} account${n === 1 ? '' : 's'}.`);
}

const commands = {
  async add() {
    const u = (await store.get('user:' + id())) || { id: id(), watch: [], outside: [] };
    u.dashboard = (await ask('Dashboard link (optional): ')) || u.dashboard;
    await store.put('user:' + u.id, u); await link(u);
  },
  async link() { await link(await user()); },
  async remove() { for (const k of ['user:', 'token:', 'chat:', 'auto:', 'told:']) await store.del(k + id()); console.log('Removed, along with their Questrade link and history.'); },
  async twilio() {
    const s = await secrets();
    Object.assign(s, { twilioSid: await ask('Account SID: '), twilioToken: await ask('Auth token: '), twilioFrom: phone(await ask('Your Twilio number: ')) || die('That number isn\'t valid.') });
    await put(s);
  },
  async sendblue() {
    const s = await secrets();
    Object.assign(s, { sendblueKey: await ask('API key ID: '), sendblueSecret: await ask('API secret key: '), sendblueFrom: phone(await ask('Your Sendblue number: ')) || die('That number isn\'t valid.'), sendblueWebhookSecret: await ask('Webhook secret: ') });
    await put(s);
  },
  // Asks a question right here, with no texting service involved.
  async ask() {
    const u = await user();
    await agent({ store, client: new AnthropicBedrock(), model: process.env.MODEL, send: async (_, t) => console.log('\n' + t) }).text({ from: u.id, text: rest.join(' ') });
  },
  async test() { const u = await user(), ch = rest[0] || u.channel; if (!channels[ch]) die('Say which: sms or imessage.'); await channels[ch].send(u.id, 'It works. Text me "help" to see what I can do.', await secrets(), fetch); console.log('Sent.'); },
};
async function put(s) { await ssm.send(new PutParameterCommand({ Name: SECRETS, Type: 'SecureString', Overwrite: true, Value: JSON.stringify(s) })); console.log('Saved.'); }

if (!commands[cmd]) die('Commands: add, link, remove, ask, test (each with a phone number), twilio, sendblue');
try { await commands[cmd](); } catch (e) { die(e.code === 'relink' ? 'Questrade didn\'t accept that token. Make a new one; each works once.' : e.message); }
rl.close();
