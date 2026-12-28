// Rebuilds app/sp500.json, the list the opportunity scan reads.
// Run: node tools/update-sp500.mjs constituents.csv
// Get the file from https://github.com/datasets/s-and-p-500-companies (data/constituents.csv, public domain).
import { readFile, writeFile } from 'node:fs/promises';
const rows = (await readFile(process.argv[2], 'utf8')).trim().split(/\r?\n/).slice(1).map(l => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map(m => m[1].replace(/^"|"$/g, '').replace(/""/g, '"')));
const STORAGE = new Set(['SNDK', 'WDC', 'STX']); // memory and drive makers filed under computer hardware
const theme = (sector, sub, s) => (/semiconductor/i.test(sub) || STORAGE.has(s) ? 'Chips and memory' : sector === 'Information Technology' ? 'Technology' : sector);
const list = rows.map(([s, n, sector, sub]) => ({ s, n, theme: theme(sector, sub, s) })).filter(x => /^[A-Z.]{1,8}$/.test(x.s) && x.theme);
if (list.length < 480) throw new Error(`Only ${list.length} companies read, so nothing was written`);
await writeFile(new URL('../app/sp500.json', import.meta.url), '[\n' + list.map(x => JSON.stringify(x)).join(',\n') + '\n]\n');
console.log(list.length, 'companies');
