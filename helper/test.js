// node helper/test.js          quick checks, no network
// node helper/test.js --live   also asks Claude about real sites
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { isPrivate, cleanUrl, place } = require('./suggest');

function callHost(message) {
  return new Promise((resolve, reject) => {
    // On a Mac, run scripts/install.sh first: it writes host.sh.
    const child = process.platform === 'win32' ? spawn('cmd.exe', ['/d', '/c', path.join(__dirname, 'host.bat')])
      : spawn(path.join(__dirname, 'host.sh'), { env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' } }); // the bare PATH Chrome gets from the Dock
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', reject);
    child.on('close', () => {
      const out = Buffer.concat(chunks);
      try {
        assert.equal(out.readUInt32LE(0), out.length - 4, 'stdout must hold exactly one message');
        resolve(JSON.parse(out.subarray(4)));
      } catch (e) { reject(e); }
    });
    const body = Buffer.from(JSON.stringify(message));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    child.stdin.write(size); // split on purpose: Chrome may deliver it in pieces
    child.stdin.write(body);
  });
}

// Runs the real background.js against a fake Chrome.
async function extensionFlow({ reply, button, parentId = '1' }) {
  const on = {}, notes = [], moves = [], created = [], store = {};
  const event = (name) => ({ addListener: (f) => { on[name] = f; } });
  const chrome = {
    runtime: { onStartup: event('startup'), onMessage: event('message'), connectNative: () => {
      let receive;
      return { onMessage: { addListener: (f) => { receive = f; } }, onDisconnect: event('disconnect'),
        disconnect() {}, postMessage: () => setImmediate(() => receive(reply)) };
    } },
    bookmarks: {
      onCreated: event('created'), onImportBegan: event('importBegan'), onImportEnded: event('importEnded'),
      getTree: async () => [{ id: '0', children: [{ id: '1', title: 'Bar', children: [{ id: '2', title: 'Design', children: [] }] }] }],
      getChildren: async (id) => (id === '2' ? [{ id: '3', title: 'icons' }] : []),
      get: async () => [{ id: '9', title: 'Site', parentId }],
      create: async (o) => { created.push(`${o.parentId}/${o.title}`); return { id: '7' }; },
      move: async (id, to) => moves.push([id, to.parentId]),
    },
    notifications: { onButtonClicked: event('button'), create: async (id, o) => notes.push({ id, ...o }), clear: async () => {} },
    storage: { session: { set: async (o) => Object.assign(store, o), get: async (k) => ({ [k]: store[k] }), remove: async (k) => { delete store[k]; } } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), { chrome, Error, Promise });
  await on.created('9', { title: 'Site', url: 'https://example.com' });
  if (button !== undefined) await on.button(notes[0].id, button);
  return { notes, moves, created };
}

// The cards the popup shows for a review of the whole collection.
async function cardsFor(items, kept = []) {
  const event = { addListener() {} };
  const chrome = {
    runtime: { onStartup: event, onMessage: event, connectNative: () => {
      let receive;
      return { onMessage: { addListener: (f) => { receive = f; } }, onDisconnect: event, disconnect() {}, postMessage: () => setImmediate(() => receive({ items })) };
    } },
    bookmarks: { onCreated: event, onImportBegan: event, onImportEnded: event }, notifications: { onButtonClicked: event },
    storage: { session: { get: async () => ({}) }, local: { get: async () => ({ kept }) } },
  };
  const context = vm.createContext({ chrome, Error, Promise });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), context);
  return JSON.parse(JSON.stringify(await context.reviewCards()));
}

(async () => {
  for (const u of ['http://192.168.0.1/', 'http://localhost:8090/x', 'https://a.b.ts.net/', 'http://[::1]/', 'http://router/',
    'http://100.100.1.1/', 'https://bank.example/', 'https://www.bank.example/x', 'https://x.com/login', 'https://auth.x.com/', 'file:///c:/x'])
    assert(isPrivate(u, ['bank.example']), u);
  for (const u of ['https://github.com/a/b', 'https://notbank.example/', 'https://100.org/', 'https://x.com/loginless'])
    assert(!isPrivate(u, ['bank.example']), u);
  assert.equal(cleanUrl('https://x.com/a?token=1#s'), 'https://x.com/a');
  assert.equal(cleanUrl('https://www.youtube.com/watch?v=abc&t=9'), 'https://www.youtube.com/watch?v=abc');

  assert.equal(typeof (await callHost({ type: 'status' })).signedIn, 'boolean');
  assert(Array.isArray((await callHost({ type: 'index' })).entries));

  const reply = { purpose: 'Does things.', folder: 'Bar > Design', sure: true };
  assert.deepEqual((await extensionFlow({ reply, button: 0 })).moves, [['9', '2']]);
  assert.deepEqual((await extensionFlow({ reply, button: 1 })).moves, []);
  assert.equal((await extensionFlow({ reply, parentId: '2' })).notes.length, 0);
  const unsure = { ...reply, sure: false };
  assert.match((await extensionFlow({ reply: unsure })).notes[0].message, /Best guess: Bar > Design/);
  assert.deepEqual((await extensionFlow({ reply: unsure, button: 0 })).moves, [['9', '2']]);
  const parked = await extensionFlow({ reply: unsure, button: 1 });
  assert.deepEqual([parked.moves, parked.created], [[['9', '7']], ['1/Not sure']]);
  assert.deepEqual((await extensionFlow({ reply: { purpose: 'x', folder: null, sure: false }, button: 0 })).moves, [['9', '7']]);
  assert.match((await extensionFlow({ reply: { error: 'boom' } })).notes[0].message, /boom/);
  const tree = ['Bar', 'Bar > Money', 'Bar > Money > Tax'];
  const at = (folder, newFolder, sure = true) => { const p = place({ folder, newFolder, sure }, tree); return [p.folder, p.newFolder, p.newParent, p.sure]; };
  assert.deepEqual(at('Bar > Money > Tax', null), ['Bar > Money > Tax', null, null, true]);
  assert.deepEqual(at('Bar > Money > Tax', 'Budgeting'), ['Bar > Money > Tax', 'Budgeting', 'Bar > Money', true]);
  assert.deepEqual(at('Bar > Money', ' Budgeting '), ['Bar > Money', 'Budgeting', 'Bar > Money', true]);
  assert.deepEqual(at('Bar > Money', 'tax'), ['Bar > Money > Tax', null, null, true]);
  assert.deepEqual(at('Bar > Money', null), ['Bar > Money', null, null, false]);
  assert.deepEqual(at('Bar > Money', 'a > b'), ['Bar > Money', null, null, false]);
  assert.deepEqual(at('Made up', 'x'), [null, null, null, false]);

  // Already in the container: still offer the new subfolder.
  const nested = await extensionFlow({ reply: { ...reply, newFolder: 'Budgeting', newParent: 'Bar > Design' }, parentId: '2', button: 0 });
  assert.match(nested.notes[0].message, /new folder "Budgeting" in Bar > Design/);
  assert.deepEqual([nested.created, nested.moves], [['2/Budgeting'], [['9', '7']]]);
  const reused = await extensionFlow({ reply: { ...reply, newFolder: 'Icons', newParent: 'Bar > Design' }, button: 0 });
  const stretch = { ...reply, newFolder: 'Budgeting', newParent: 'Bar' };
  assert.deepEqual((await extensionFlow({ reply: stretch, button: 0 })).created, ['1/Budgeting']);
  assert.deepEqual((await extensionFlow({ reply: stretch, button: 1 })).moves, [['9', '2']]);
  assert.equal((await extensionFlow({ reply: stretch, parentId: '2' })).notes.length, 0); // you already chose it
  assert.deepEqual([reused.created, reused.moves], [[], [['9', '3']]]);

  const { sync } = require('./onboard');
  const old = [{ id: 'a', title: 'Old', folder: 'X', purpose: 'p', note: 'mine' }, { id: 'gone', title: 'z' }];
  const synced = sync([{ id: 'a', title: 'New', url: 'https://a.com/?t=1', folder: 'Y' }, { id: 'b', title: 'B', url: 'https://b.com/', folder: 'Y' }], old);
  assert.deepEqual(synced[0], { id: 'a', title: 'New', url: 'https://a.com/', folder: 'Y', purpose: 'p', note: 'mine' });
  assert.deepEqual([synced.length, synced[1].purpose], [2, undefined]);

  const { find } = require('../skills/bookmarks/bookmarks');
  const { buildPlan } = require('./review');
  const link = (id, folder) => ({ id, node: id[0], title: id, url: `https://${id}.com/`, folder });
  const chromeNow = { links: [link('aaaaaaaa', 'Bar'), link('bbbbbbbb', 'Bar > Old')], folders: ['Bar', 'Bar > Old', 'Bar > Design'].map((path) => ({ path, other: 0 })) };
  const planOf = (...changes) => buildPlan({ changes }, chromeNow).items;
  const [moved, emptied] = planOf({ removeFolder: 'Bar > Old' }, { move: 'bbbbbbbb', to: 'bar > design > Icons' });
  assert.deepEqual([moved.to, moved.isNew, moved.node, emptied.type], ['Bar > Design > Icons', true, 'b', 'removeFolder']);
  assert.equal(planOf({ move: 'aaaaaaaa', to: 'bar > DESIGN' })[0].to, 'Bar > Design');
  assert.throws(() => planOf({ removeFolder: 'Bar > Old' }), /not be empty/);
  assert.throws(() => planOf({ removeFolder: 'Bar' }), /No such folder/);
  assert.throws(() => planOf({ move: 'aaaaaaaa', to: 'Elsewhere > X' }), /starting with Bar/);
  assert.throws(() => planOf({ move: 'aaaaaaaa', to: 'Bar > Old' }, { remove: 'aaaaaaaa' }), /twice/);
  assert.throws(() => planOf({ remove: 'cccccccc' }), /No bookmark/);
  assert.throws(() => planOf({ remove: '' }), /No bookmark/);
  assert.equal(find([{ title: 'Rotato', purpose: 'Makes mockups' }, { title: 'Other' }], ['mockup']).length, 1);

  const change = (node, more) => ({ type: 'move', node, title: node, url: `https://${node}.com/`, from: 'Bar > Tax', to: 'Bar > Tax > Old', isNew: true, ...more });
  const review = [change('a'), change('b'), change('c', { to: 'Bar > Design', isNew: false }), change('d', { type: 'remove', isNew: undefined }), { type: 'removeFolder', path: 'Bar > Empty' }];
  const cards = await cardsFor(review);
  assert.deepEqual(cards.map((c) => c.choices[0].changes.length), [2, 1, 1, 1]);
  assert(cards.slice(0, 3).every((c) => c.url || c.list.every((l) => l.url)), 'every bookmark on a card needs its address');
  assert.deepEqual([cards[0].list.map((l) => l.title), cards[0].keep, !!cards[0].link, !!cards[1].link], [['a', 'b'], ['a', 'b'], false, true]);
  assert.deepEqual((await cardsFor(review, ['a', 'remove:d', 'folder:Bar > Empty'])).map((c) => c.title), ['b', 'c']);

  const { merge, fit, pack, unpack } = require('./share');
  const here = { id: '1', title: 'A', url: 'https://a.com/', folder: 'Mine', purpose: 'old', changed: 1 };
  const newer = { id: '1', title: 'x', url: 'x', purpose: 'new', note: 'my words', changed: 2 };
  assert.deepEqual(merge([here], [newer]).entries[0], { ...here, purpose: 'new', note: 'my words', changed: 2 });
  assert.equal(merge([{ ...here, changed: 3 }], [newer]).entries[0].purpose, 'old');
  assert.equal(merge([{ id: '9', title: 'A', url: 'https://a.com/', folder: 'F' }], [{ ...here, id: '1' }]).entries[0].purpose, 'old'); // new ID, same page
  assert.deepEqual(merge([here], [{ id: '2', title: 'B', url: 'b', purpose: 'p' }]).elsewhere.map((e) => e.id), ['2']);
  const many = Array.from({ length: 50 }, (_, i) => ({ id: String(i), title: 't', url: 'u', purpose: require('crypto').randomBytes(99).toString('hex'), ...(i ? {} : { note: 'keep' }) }));
  assert.deepEqual(unpack(fit(many, [], 1000).text).map((e) => e.note), ['keep']); // short of room: your words stay
  assert(fit(many, [], 1000).used > 1 && fit(many, []).used < 1); // the gauge counts what was left out
  assert.equal(unpack(pack(many)).length, 50);
  console.log('quick checks passed');

  if (process.argv.includes('--live')) {
    const folders = ['Bookmarks bar', 'Bookmarks bar > Dev & Infra > Tools & Open Source', 'Bookmarks bar > Dev & Infra > Cloud & Networking',
      'Bookmarks bar > Design & Creative > 3D & Mockups', 'Bookmarks bar > Design & Creative > Media & Image Sources', 'Bookmarks bar > Finance & Trading > Journals'];
    const cases = [['openvid', 'https://github.com/CristianOlivera1/openvid', '3D & Mockups'],
      ['Holocloth', 'https://holocloth.vercel.app/', null],
      ['Wireless Router', 'http://192.168.0.1/webpages/login.html', 'Cloud & Networking'],
      ['TradeNote', 'https://github.com/Eleven-Trading/TradeNote', 'Journals']];
    let failed = 0;
    await Promise.all(cases.map(async ([title, url, want]) => {
      const start = Date.now();
      const r = await callHost({ type: 'suggest', title, url, folders });
      const miss = r.error || (want && !r.folder?.endsWith(want));
      if (miss) failed++;
      console.log(`${miss ? 'MISS' : 'ok  '} ${title} (${((Date.now() - start) / 1000).toFixed(1)}s)`, JSON.stringify(r));
    }));
    if (failed) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exit(1); });
