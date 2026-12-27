// Commands for the bookmarks skill; see SKILL.md. Reads Chrome's bookmarks file, never writes it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { readChrome, readIndex, sync, save, update } = require('../../helper/onboard');
const { DATA, signedIn } = require('../../helper/suggest');
const { short, pick, buildPlan, findings } = require('../../helper/review');

const line = (e) => `${short(e.id)} | ${e.title.slice(0, 80)} | ${e.purpose || '(not described yet)'}${e.basis === 'name' ? ' [from name only]' : ''}${e.note ? ` | note: ${e.note}` : ''}`;
const words = (text) => String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

function find(entries, query) {
  const wanted = [...new Set(words(query.join(' ')))].map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
  const hit = (text, w) => words(text).some((t) => t.startsWith(w));
  return entries.map((e) => ({ e, score: wanted.reduce((sum, w) => sum + (hit(e.title, w) ? 3 : 0) + (hit((e.useWhen || []).join(' '), w) ? 2 : 0)
    + (hit(e.purpose, w) ? 2 : 0) + (hit(e.note, w) ? 2 : 0) + (hit(e.folder, w) ? 1 : 0), 0) }))
    .filter((r) => r.score).sort((a, b) => b.score - a.score).slice(0, 15).map((r) => r.e);
}

async function review(entries, chrome) {
  const show = (title, rows) => console.log(`\n## ${title} (${rows.length})\n${rows.join('\n') || 'none'}`);
  const at = (e) => `${line(e)} | ${e.folder}`;
  const found = await findings(entries, chrome);
  show('Loose or in Not sure', found.loose.map(at));
  show('Same address more than once', found.duplicates.map((g) => g.map((l) => `${short(l.id)} ${l.title} (${l.folder})`).join('  =  ')));
  show('Dead when described, and still dead now', found.dead.map(at));
  show('Unclear', entries.filter((e) => e.clear === false).map((e) => `${at(e)} | ask: ${e.question}`));
  show('Not described yet', entries.filter((e) => !e.purpose).map(at));
  show('Empty folders', found.empty);
}

function registered() {
  if (process.platform === 'darwin') return fs.existsSync(path.join(os.homedir(), 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bookmark_manager.helper.json'));
  try { execFileSync('reg', ['query', 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.bookmark_manager.helper'], { stdio: 'ignore' }); return true; } catch { return false; }
}

const PLAN = path.join(DATA, 'plan.json');

async function main([command, ...args]) {
  if (command === 'status') {
    const { links } = readChrome();
    const missing = sync(links, readIndex()).filter((e) => !e.purpose).length;
    console.log(`Repo: ${path.join(__dirname, '../..')}\nClaude signed in: ${await signedIn()}\nHelper registered: ${registered()}`);
    console.log(`Bookmarks: ${links.length}, not described yet: ${missing}\nTidy plan waiting in the extension: ${fs.existsSync(PLAN)}`);
    return;
  }
  if (command === 'update') return update();
  const chrome = readChrome();
  const entries = sync(chrome.links, readIndex());
  if (command === 'find' && args.length) {
    const found = find(entries, args);
    console.log(found.map((e) => `${line(e)}\n  ${e.url} | ${e.folder}`).join('\n') || 'No matches');
  } else if (command === 'list') {
    const want = args.join(' ').toLowerCase();
    for (const [folder, group] of Map.groupBy(entries.filter((e) => e.folder.toLowerCase().includes(want)), (e) => e.folder)) console.log(`\n# ${folder}\n${group.map((e) => `${line(e)} | ${e.url}`).join('\n')}`);
  } else if (command === 'review') await review(entries, chrome);
  else if (command === 'set' && args.length > 2) {
    const [id, field, ...rest] = args;
    const text = rest.join(' ').trim();
    if (!['purpose', 'useWhen', 'note'].includes(field) || !text) throw new Error('Usage: set <id> <purpose|useWhen|note> <text>');
    const entry = pick(entries, id);
    entry[field] = field === 'useWhen' ? text.split(';').map((s) => s.trim()).filter(Boolean) : text;
    if (field === 'purpose') Object.assign(entry, { basis: 'owner', clear: true, question: null });
    entry.changed = Date.now(); // so it wins when the index syncs
    save(entries);
    console.log(`Saved: ${line(entry)}`);
  } else if (command === 'plan' && args[0]) {
    const plan = buildPlan(JSON.parse(fs.readFileSync(args[0], 'utf8').replace(/^\uFEFF/, '')), chrome);
    fs.writeFileSync(PLAN, JSON.stringify(plan));
    console.log(plan.items.map((i) => (i.type === 'move' ? `move: ${i.title} -> ${i.to}${i.isNew ? ' (new folder)' : ''}` : `${i.type}: ${i.title || i.path}`)).join('\n'));
    console.log(`\n${plan.items.length} changes are waiting in the extension's popup. Nothing has changed yet.`);
  } else {
    console.error('Commands: status, find <words>, list [folder], update, review, set <id> <field> <text>, plan <file>');
    process.exitCode = 1;
  }
}

module.exports = { find };
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
