const HOST = 'com.bookmark_manager.helper';
const NOT_SURE = 'Not sure'; // holding folder on the bookmarks bar, triaged later
let importing = false;
const restoring = new Set(); // addresses Undo is putting back, which need no suggestion

// One helper process per request. The open port also keeps this worker alive while Claude thinks.
function askHelper(message) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(HOST);
    port.onMessage.addListener((reply) => {
      port.disconnect();
      reply.error ? reject(new Error(reply.error)) : resolve(reply);
    });
    port.onDisconnect.addListener(() =>
      reject(new Error(chrome.runtime.lastError?.message || 'The helper closed without answering')));
    port.postMessage(message);
  });
}

function notify(id, title, message, buttons = []) {
  return chrome.notifications.create(id, {
    type: 'basic', iconUrl: 'icon.png', title, message, buttons,
    requireInteraction: buttons.length > 0,
  });
}

async function bookmarksBar() {
  return (await chrome.bookmarks.getTree())[0].children[0];
}

// Reuses a folder with the same name instead of making a second one.
async function ensureFolder(parentId, title) {
  const found = (await chrome.bookmarks.getChildren(parentId))
    .find((c) => !c.url && c.title.toLowerCase() === title.toLowerCase());
  return (found || await chrome.bookmarks.create({ parentId, title })).id;
}

async function listFolders() {
  const folders = [];
  const walk = (node, path) => {
    for (const child of node.children || []) {
      if (child.url) continue;
      if (path.length === 1 && child.title === NOT_SURE) continue; // never a suggestion
      const childPath = [...path, child.title];
      folders.push({ id: child.id, path: childPath.join(' > ') });
      walk(child, childPath);
    }
  };
  const bar = await bookmarksBar();
  folders.push({ id: bar.id, path: bar.title });
  walk(bar, [bar.title]);
  return folders;
}

async function suggestFor(link, folders) {
  return toCard(link, await askHelper({ type: 'suggest', ...link, folders: folders.map((f) => f.path) }), folders);
}

// Returns null when there is nothing to suggest: the link was deleted or is already in the right place.
async function toCard({ id, url }, reply, folders) {
  const [now] = await chrome.bookmarks.get(id).catch(() => []);
  if (!now) return null; // deleted while we were looking
  const folder = folders.find((f) => f.path === reply.folder);
  const parent = reply.newFolder && folders.find((f) => f.path === reply.newParent);
  if (folder?.id === now.parentId && parent?.id !== folder.id) return null; // already filed in the right place
  // Each choice matches a button. Ignoring them leaves the bookmark alone.
  const sure = folder && reply.sure;
  const choices = [];
  if (parent) choices.push({ title: 'Create and move', parentId: parent.id, newFolder: reply.newFolder });
  const stretch = parent && parent.id !== folder.id; // an existing folder nearly fits: offer both
  if (stretch) choices.push({ title: `Use ${folder.path.split(' > ').pop()}`, parentId: folder.id });
  else if (folder && !parent) choices.push({ title: sure ? 'Move' : 'Use best guess', parentId: folder.id });
  if (choices.length < 2) choices.push(sure ? { title: 'Leave it' }
    : { title: `Put in ${NOT_SURE}`, parentId: (await bookmarksBar()).id, newFolder: NOT_SURE });
  const target = folder && (parent ? `new folder "${reply.newFolder}" in ${parent.path}` : folder.path);
  const question = sure ? `Move to ${target}?`
    : folder ? `Not certain. Best guess: ${target}` : 'No existing folder fits well.';
  return { id, url, sure: !!sure, title: now.title, purpose: reply.purpose, question, choices };
}

async function applyChoice(id, choice) {
  if (!choice?.parentId) return;
  const parentId = choice.newFolder ? await ensureFolder(choice.parentId, choice.newFolder) : choice.parentId;
  await chrome.bookmarks.move(id, { parentId });
}

async function onBookmark(id, { title, url }) {
  if (importing || restoring.delete(url) || !/^https?:/.test(url || '')) return;
  try {
    const found = await suggestFor({ id, title, url }, await listFolders());
    if (!found) return;
    await chrome.storage.session.set({ [`move-${id}`]: found });
    await notify(`move-${id}`, found.title, `${found.purpose}\n${found.question}`, found.choices.map(({ title }) => ({ title })));
  } catch (error) {
    await notify(`error-${id}`, 'Could not suggest a folder', error.message);
  }
}

async function onButton(notificationId, button) {
  const move = (await chrome.storage.session.get(notificationId))[notificationId];
  await chrome.notifications.clear(notificationId);
  await chrome.storage.session.remove(notificationId);
  try {
    await applyChoice(move?.id, move?.choices[button]);
  } catch (error) {
    await notify(`error-${move.id}`, 'Could not move the bookmark', error.message);
  }
}

// ---- Tidy. Kept things are not suggested again: a link's ID, "remove:<ID>" or "folder:<path>".
const keptList = async () => (await chrome.storage.local.get('kept')).kept || [];

// Loose on the bookmarks bar or in Other bookmarks, or parked in Not sure.
async function untidy() {
  const kept = await keptList();
  const [bar, other] = (await chrome.bookmarks.getTree())[0].children;
  const parked = bar.children.find((c) => !c.url && c.title === NOT_SURE);
  return [bar, other, parked].flatMap((f) => f?.children || [])
    .filter((c) => /^https?:/.test(c.url || '') && !kept.includes(c.id));
}

const keepKey = (c) => (c.type === 'removeFolder' ? `folder:${c.path}` : c.type === 'remove' ? `remove:${c.node}` : c.node);

// Turns the helper's review of the whole collection into cards. Links bound for one new folder share a card.
async function reviewCards() {
  const kept = await keptList();
  const changes = (await askHelper({ type: 'review' })).items.filter((c) => !kept.includes(keepKey(c)));
  const groups = Map.groupBy(changes, (c) => (c.isNew ? `new:${c.to}` : keepKey(c)));
  return [...groups].map(([id, group]) => {
    const [c] = group;
    const card = { id, sure: true, purpose: c.why, keep: group.map(keepKey), keepLabel: 'Leave as is' };
    const choice = (title) => [{ title, changes: group }];
    if (c.type === 'removeFolder') return { ...card, title: c.path.split(' > ').pop(), question: `Remove this empty folder? ${c.path}`, choices: choice('Remove') };
    if (c.type === 'remove') return { ...card, title: c.title, url: c.url, question: `Remove it from ${c.from}?`, choices: choice('Remove') };
    const parent = c.to.split(' > ');
    const name = parent.pop();
    const target = c.isNew ? `new folder "${name}" in ${parent.join(' > ')}` : c.to;
    if (group.length > 1) return { ...card, title: `${group.length} links for a new folder`, list: group.map(({ title, url }) => ({ title, url })), question: `Move them to ${target}?`, choices: choice('Create and move') };
    return { ...card, title: c.title, url: c.url, link: { id: c.node, url: c.url, title: c.title }, question: `Move from ${c.from} to ${target}?`, choices: choice(c.isNew ? 'Create and move' : 'Move') };
  });
}

// Results live in session storage, so closing the popup does not lose them.
let tidy = null;
chrome.storage.session.get('tidy').then((s) => { // a run that stopped part-way would block the button
  if (!tidy && s.tidy?.running) chrome.storage.session.set({ tidy: { ...s.tidy, running: false } });
});
const saveTidy = () => chrome.storage.session.set({ tidy });
const loadTidy = async () => { tidy ??= (await chrome.storage.session.get('tidy')).tidy; };

async function runTidy() {
  if (tidy?.running) return;
  tidy = { running: true, started: Date.now(), total: 1, done: 0, items: [], error: null };
  const run = tidy;
  const step = async (work) => {
    try { const cards = await work(); run.items.push(...cards); } catch (error) { run.error = error.message; }
    run.done++;
    await saveTidy();
  };
  const todo = await untidy();
  run.total += todo.length;
  await saveTidy();
  const folders = await listFolders();
  await Promise.all([step(reviewCards), ...[1, 2, 3].map(async () => {
    for (let link; (link = todo.shift());) {
      const { id, title, url } = link;
      await step(async () => [await suggestFor({ id, title, url }, folders)].filter(Boolean).map((card) => ({ ...card, link: { id, title, url }, keep: [id] })));
    }
  })]);
  run.items = run.items.filter((i) => !run.items.some((other) => other.id === `remove:${i.id}`)); // a duplicate about to go needs no folder
  run.running = false;
  await saveTidy();
}

// Applies these cards' choices as part of this tidy, so one Undo covers everything accepted in it.
async function accept(picks) {
  await inTurn(() => applyItems(picks.flatMap(([item, choice]) => choice.changes
    || [{ type: 'move', node: item.id, url: item.url, title: item.title, parentId: choice.parentId, newFolder: choice.newFolder }]), tidy.started));
  tidy.items = tidy.items.filter((i) => !picks.some(([item]) => item.id === i.id));
}

async function settle(id, button) {
  await loadTidy();
  const item = tidy?.items.find((i) => i.id === id);
  if (!item) return;
  const choice = item.choices[button];
  if (choice?.parentId || choice?.changes) await accept([[item, choice]]);
  else {
    await chrome.storage.local.set({ kept: [...await keptList(), ...item.keep] });
    tidy.items = tidy.items.filter((i) => i.id !== id);
  }
  tidy.said = null;
  await saveTidy();
}

// Takes the main choice on every card, except where Claude was only guessing.
async function acceptAll() {
  await loadTidy();
  await accept((tidy?.items || []).filter((i) => i.sure).map((i) => [i, i.choices[0]]));
  tidy.said = null;
  await saveTidy();
}

// The owner says what a link really is. The helper remembers it and Claude suggests again.
async function correct(id, text) {
  await loadTidy();
  const link = tidy?.items.find((i) => i.id === id)?.link;
  if (!link) return;
  const folders = await listFolders();
  const reply = await inIndexTurn(() => askHelper({ type: 'correct', ...link, text, folders: folders.map((f) => f.path) }));
  inIndexTurn(syncIndex).catch(() => {});
  const card = await toCard(link, reply, folders);
  tidy.items = tidy.items.flatMap((i) => (i.id !== id ? [i] : card ? [{ ...card, link, keep: [link.id] }] : []));
  tidy.said = card ? null : `Noted. ${link.title} is already in the right folder.`;
  await saveTidy();
}

// ---- Making changes, only ever after a click. Every step is recorded first, so Undo can reverse it.
const childFolder = async (parentId, name) => (await chrome.bookmarks.getChildren(parentId)).find((c) => !c.url && c.title.toLowerCase() === name.toLowerCase());

async function findPath(path, onMissing) {
  let id = (await bookmarksBar()).id;
  for (const name of path.split(' > ').slice(1)) {
    const next = await childFolder(id, name) || await onMissing?.(id, name);
    if (!next) return null;
    id = next.id;
  }
  return id;
}

// Runs one piece of work at a time.
const turns = () => {
  let last = Promise.resolve();
  return (work) => (last = last.catch(() => {}).then(work));
};
const inTurn = turns(); // changes to bookmarks
const inIndexTurn = turns(); // changes to the index

async function applyPlan() {
  const { plan } = await askHelper({ type: 'plan' });
  if (!plan) throw new Error('The plan is no longer there');
  await applyItems(plan.items, plan.created);
  await askHelper({ type: 'planDone' });
}

// batch says which changes one Undo reverses together.
async function applyItems(items, batch) {
  const { undo: before } = await chrome.storage.local.get('undo');
  const undo = before?.created === batch ? before : { created: batch, done: 0, skipped: [], steps: [] };
  undo.skipped = [];
  const record = (step) => { undo.steps.push(step); return chrome.storage.local.set({ undo }); };
  const makeFolder = async (parentId, title) => {
    const made = await chrome.bookmarks.create({ parentId, title });
    await record({ made: made.id });
    return made;
  };
  for (const item of items) {
    try {
      const id = item.type === 'removeFolder' ? await findPath(item.path) : item.node;
      const [now] = id ? await chrome.bookmarks.get(id).catch(() => []) : [];
      // Anything that changed since the plan was made is left alone.
      const changed = !now || now.url !== item.url || (!now.url && (await chrome.bookmarks.getChildren(id)).length);
      if (changed) { undo.skipped.push(item.title || item.path); continue; }
      const place = { parentId: now.parentId, index: now.index };
      if (item.type === 'move') {
        const parentId = item.newFolder ? (await childFolder(item.parentId, item.newFolder) || await makeFolder(item.parentId, item.newFolder)).id
          : item.parentId || await findPath(item.to, makeFolder);
        if (parentId === now.parentId) continue;
        await record({ moved: id, ...place });
        await chrome.bookmarks.move(id, { parentId });
      } else {
        await record({ removed: id, ...place, title: now.title, url: now.url });
        await chrome.bookmarks.remove(id);
      }
      undo.done++;
    } catch (error) { undo.skipped.push(`${item.title || item.path} (${error.message})`); }
  }
  if (undo.steps.length || undo.skipped.length) await chrome.storage.local.set({ undo });
}

async function undoPlan() {
  const { undo } = await chrome.storage.local.get('undo');
  const newIds = {}; // a removed folder comes back with a new ID
  const failed = [];
  for (const step of (undo?.steps || []).reverse()) {
    const place = { parentId: newIds[step.parentId] || step.parentId, index: step.index };
    try {
      if (step.moved) await chrome.bookmarks.move(step.moved, place);
      else if (step.made) await chrome.bookmarks.remove(step.made); // fails, on purpose, if you have put something in it
      else {
        if ((await chrome.bookmarks.get(step.removed).catch(() => [])).length) continue; // it was never removed
        if (step.url) restoring.add(step.url);
        newIds[step.removed] = (await chrome.bookmarks.create({ ...place, title: step.title, url: step.url })).id;
      }
    } catch (error) { failed.push(error.message); }
  }
  await chrome.storage.local.remove('undo');
  if (failed.length) throw new Error(`Undone, except ${failed.length}: ${failed[0]}`);
}

// ---- Copy of the index in Chrome's sync storage, which allows 8 KB per item.
async function syncIndex() {
  const saved = await chrome.storage.sync.get(null);
  const parts = Array.from({ length: saved.count || 0 }, (_, i) => saved[`part${i}`] || '');
  const { copy, used } = await askHelper({ type: 'share', copy: parts.join('') });
  if (!copy) return used;
  const next = copy.match(/.{1,8000}/g);
  await chrome.storage.sync.set({ count: next.length, ...Object.fromEntries(next.map((p, i) => [`part${i}`, p])) });
  await chrome.storage.sync.remove(parts.map((_, i) => `part${i}`).slice(next.length));
  return used;
}

const popupRequests = {
  applyPlan: () => inTurn(applyPlan),
  undoPlan: () => inTurn(undoPlan),
  helper: ({ ask }) => askHelper({ type: ask }), // status, index or plan
  find: ({ query }) => askHelper({ type: 'find', query }),
  sync: () => inIndexTurn(syncIndex),
  refresh: () => inIndexTurn(() => askHelper({ type: 'refresh' })),
  untidy: async () => (await untidy()).length,
  tidy: () => { runTidy(); },
  settle: ({ id, button }) => settle(id, button),
  acceptAll,
  correct: ({ id, text }) => correct(id, text),
};

chrome.runtime.onStartup.addListener(() => { inIndexTurn(syncIndex).catch(() => {}); }); // the popup reports problems
chrome.bookmarks.onImportBegan.addListener(() => { importing = true; });
chrome.bookmarks.onImportEnded.addListener(() => { importing = false; });
chrome.bookmarks.onCreated.addListener(onBookmark);
chrome.notifications.onButtonClicked.addListener(onButton);
chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  Promise.resolve().then(() => popupRequests[message.type](message))
    .then((value) => respond({ value }), (error) => respond({ error: error.message }));
  return true; // answers later
});
