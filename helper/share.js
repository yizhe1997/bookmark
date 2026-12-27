// Merges the index with the copy in Chrome's sync storage. That copy is the backup, and how other computers get it.
const zlib = require('zlib');
const { readChrome, readIndex, sync, save } = require('./onboard');

const LIMIT = 90_000; // characters; Chrome allows 100 KB
const FIELDS = ['title', 'url', 'purpose', 'type', 'cost', 'basis', 'note', 'page', 'checked', 'question'];

const pack = (entries) => zlib.gzipSync(JSON.stringify(entries), { level: 9 }).toString('base64');
const unpack = (text) => JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: 20_000_000 }));

// Only known fields of the right kind get through.
function tidy(e) {
  const out = { id: String(e.id) };
  for (const f of FIELDS) if (typeof e[f] === 'string') out[f] = e[f].slice(0, 2000);
  if (Array.isArray(e.useWhen)) out.useWhen = e.useWhen.map(String).slice(0, 10);
  if (typeof e.clear === 'boolean') out.clear = e.clear;
  if (Number.isFinite(e.changed)) out.changed = e.changed;
  return out;
}

const mine = (e) => e.note || e.basis === 'owner'; // the owner's words, which cannot be written again

// Newer wins. Copied entries with no bookmark here are kept in the copy, since this computer may just be behind.
function merge(local, copied) {
  const byId = new Map(copied.map((e) => [e.id, e]));
  const byPage = new Map(copied.map((e) => [`${e.title}\n${e.url}`, e])); // bookmarks imported again get new IDs
  const used = new Set();
  let changed = false;
  const entries = local.map((e) => {
    const other = byId.get(e.id) || byPage.get(`${e.title}\n${e.url}`);
    if (!other) return e;
    used.add(other.id);
    if (!other.purpose || (e.purpose && (other.changed || 0) <= (e.changed || 0))) return e;
    changed = true;
    return { ...e, ...other, id: e.id, title: e.title, url: e.url, folder: e.folder };
  });
  return { entries, changed, elsewhere: copied.filter((e) => !used.has(e.id)) };
}

// The largest version that fits: everything, then only bookmarks on this computer, then only the owner's words.
// used: how much of the space everything would take, so it passes 1 when something had to be left out.
function fit(entries, elsewhere, limit = LIMIT) {
  const described = entries.filter((e) => e.purpose).map(tidy);
  let used;
  for (const choice of [[...described, ...elsewhere], described, [...described, ...elsewhere].filter(mine)]) {
    const text = pack(choice);
    used ??= text.length / limit;
    if (text.length <= limit) return { choice, text, used };
  }
  throw new Error('Your corrections no longer fit in Chrome sync');
}

// Takes the current copy and returns what it should become, or null to leave it alone, and how full it is.
function share(copy) {
  const local = sync(readChrome().links, readIndex());
  let copied = [];
  if (copy) {
    try { copied = unpack(copy).map(tidy); } catch {
      if (local.some((e) => !e.purpose)) return { copy: null }; // probably still arriving, so do not replace it with less
    }
  }
  const { entries, changed, elsewhere } = merge(local, copied);
  if (changed) save(entries);
  const { choice, text, used } = fit(entries, elsewhere);
  return { copy: !choice.length || JSON.stringify(choice) === JSON.stringify(copied) ? null : text, used };
}

module.exports = { share, merge, fit, pack, unpack };
