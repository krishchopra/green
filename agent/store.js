// Small key-value store with expiry. DynamoDB when deployed, memory in tests.
import { randomUUID } from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Runs fn while holding a named lock, so two texts at once can't both spend a single-use token or overwrite history.
export async function withLock(store, name, fn, { ttl = 60, wait = 45, pause = 300 } = {}) {
  const key = 'lock:' + name, me = randomUUID(), end = Date.now() + wait * 1000;
  while (!(await store.once(key, ttl, me))) {
    if (Date.now() > end) throw new Error('busy');
    await sleep(pause);
  }
  try { return await fn(); } finally { await store.release(key, me).catch(() => {}); }
}

export function memoryStore() {
  const m = new Map(), sec = () => Date.now() / 1000;
  const live = k => { const x = m.get(k); return x && (!x.ttl || x.ttl > sec()) ? x : null; };
  return {
    async get(k) { const x = live(k); return x ? JSON.parse(x.v) : null; },
    async put(k, v, ttl) { m.set(k, { v: JSON.stringify(v), ttl: ttl ? sec() + ttl : 0 }); },
    async once(k, ttl, v = 1) { if (live(k)) return false; m.set(k, { v: JSON.stringify(v), ttl: sec() + ttl }); return true; },
    async release(k, v) { const x = m.get(k); if (x && x.v === JSON.stringify(v)) m.delete(k); },
    async del(k) { m.delete(k); },
    async list(prefix) { return [...m.keys()].filter(k => k.startsWith(prefix) && live(k)).map(k => JSON.parse(m.get(k).v)); },
  };
}

export async function dynamoStore(table) {
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const d = await import('@aws-sdk/lib-dynamodb');
  const c = d.DynamoDBDocumentClient.from(new DynamoDBClient({})), sec = () => Math.floor(Date.now() / 1000);
  const ignoreCondition = e => { if (e.name !== 'ConditionalCheckFailedException') throw e; return false; };
  // DynamoDB can take days to remove expired items, so every read checks the expiry itself.
  const live = i => i && (!i.ttl || i.ttl > sec());
  return {
    async get(k) { const { Item } = await c.send(new d.GetCommand({ TableName: table, Key: { k }, ConsistentRead: true })); return live(Item) ? JSON.parse(Item.v) : null; },
    async put(k, v, ttl) { await c.send(new d.PutCommand({ TableName: table, Item: { k, v: JSON.stringify(v), ...(ttl ? { ttl: sec() + ttl } : {}) } })); },
    async once(k, ttl, v = 1) {
      return c.send(new d.PutCommand({
        TableName: table, Item: { k, v: JSON.stringify(v), ttl: sec() + ttl },
        ConditionExpression: 'attribute_not_exists(k) OR #t < :now', ExpressionAttributeNames: { '#t': 'ttl' }, ExpressionAttributeValues: { ':now': sec() },
      })).then(() => true, ignoreCondition);
    },
    async release(k, v) {
      await c.send(new d.DeleteCommand({ TableName: table, Key: { k }, ConditionExpression: '#v = :v', ExpressionAttributeNames: { '#v': 'v' }, ExpressionAttributeValues: { ':v': JSON.stringify(v) } })).catch(ignoreCondition);
    },
    async del(k) { await c.send(new d.DeleteCommand({ TableName: table, Key: { k } })); },
    async list(prefix) {
      const out = []; let from;
      do {
        const r = await c.send(new d.ScanCommand({ TableName: table, ConsistentRead: true, FilterExpression: 'begins_with(k, :p)', ExpressionAttributeValues: { ':p': prefix }, ExclusiveStartKey: from }));
        out.push(...r.Items.filter(live).map(i => JSON.parse(i.v))); from = r.LastEvaluatedKey;
      } while (from);
      return out;
    },
  };
}
