const $ = (id) => document.getElementById(id);
const el = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
// A bookmark's name, linked to its page. Folders have no address, so they stay plain text.
const named = (title, url) => (url ? Object.assign(el('a', title), { href: url, target: '_blank', title: url }) : document.createTextNode(title));
const heading = (title, url) => { const s = el('strong', ''); s.append(named(title, url)); return s; };

async function ask(type, extra = {}) {
  const { value, error } = await chrome.runtime.sendMessage({ type, ...extra });
  if (error) throw new Error(error);
  return value;
}

// ---- Bookmarks in Chrome that the index does not describe yet
let missing = 0;

// The index stores addresses without query strings, so compare them that way.
function key(url) {
  const u = new URL(url);
  return u.origin + u.pathname + (u.searchParams.get('v') || '');
}

async function countMissing(entries) {
  const byKey = Map.groupBy(entries, (e) => key(e.url));
  let count = 0;
  const walk = (node) => {
    for (const c of node.children || []) {
      if (!c.url) { walk(c); continue; }
      if (!/^https?:/.test(c.url)) continue;
      const same = byKey.get(key(c.url)) || [];
      const about = same.find((e) => e.title === c.title) || (same.length === 1 ? same[0] : null);
      if (!about?.purpose) count++;
    }
  };
  walk((await chrome.bookmarks.getTree())[0]);
  missing = count;
}

// ---- Search: Claude looks by meaning, on Enter or Ask.
function drawResults(found, note) {
  $('results').replaceChildren(...found.map((l) => {
    const a = Object.assign(el('a', ''), { href: l.url, target: '_blank', title: l.url });
    a.append(el('strong', l.title), el('span', l.purpose || 'Not described yet', 'dim'), document.createElement('br'), el('span', l.path, 'path'));
    return a;
  }));
  if (note) $('results').append(el('p', note, 'dim'));
}

let asked = 0; // a newer question or more typing makes an older answer stale
function clearResults() {
  asked++;
  drawResults([]);
  chrome.storage.session.remove('search');
}

// Chrome closes the popup when you open a link, so the last search is kept until you change it or quit Chrome.
async function restoreSearch() {
  const { search } = await chrome.storage.session.get('search');
  if (!search || $('query').value) return;
  $('query').value = search.query;
  $('query').select(); // typing replaces it
  drawResults(search.found, search.note);
}

async function askForResults() {
  const query = $('query').value.trim();
  if (!query) return;
  const mine = ++asked;
  drawResults([], 'Claude is looking through your bookmarks…');
  chrome.storage.session.set({ search: { query, found: [] } });
  let found = [], note = '';
  try {
    ({ matches: found } = await ask('find', { query }));
    if (!found.length) note = 'You have nothing saved for that.';
  } catch (error) { note = error.message; }
  if (mine !== asked) return;
  drawResults(found, note);
  chrome.storage.session.set({ search: { query, found, note } });
}

// ---- Tidy: results come through session storage, so they survive closing this popup.
const drawn = new Map(); // cards on screen, reused so a half-typed correction survives an update

function tidyText(tidy, loose) {
  const items = tidy?.items || [];
  if (tidy?.running) return `Checking your bookmarks: ${tidy.done} of ${tidy.total}`;
  if (tidy?.said) return tidy.said;
  if (tidy?.error) return tidy.error;
  if (items.length) return `${items.length} to decide`;
  if (tidy) return 'Nothing left to suggest.';
  return loose ? `${loose} loose link${loose === 1 ? '' : 's'}` : 'Find misplaced, duplicate and dead links';
}

function drawCard(item) {
  const card = el('div', '', 'card');
  const buttons = el('div', '');
  const error = el('p', '');
  const run = async (type, extra) => {
    for (const b of card.querySelectorAll('button')) b.disabled = true;
    error.textContent = '';
    try { await ask(type, { id: item.id, ...extra }); } catch (e) { error.textContent = e.message; }
    for (const b of card.querySelectorAll('button')) b.disabled = false;
  };
  const add = (title, onclick, className = '') => buttons.append(Object.assign(el('button', title, className), { onclick }));
  item.choices.forEach((choice, i) => { if (choice.parentId || choice.changes) add(choice.title, () => run('settle', { button: i }), i ? '' : 'main'); });
  add(item.keepLabel || 'Keep here', () => run('settle', { button: -1 }));
  card.append(heading(item.title, item.url), el('p', item.purpose, 'dim'));
  if (item.list) {
    const list = el('ul', '');
    list.append(...item.list.map(({ title, url }) => { const li = el('li', ''); li.append(named(title, url)); return li; }));
    card.append(list);
  }
  card.append(el('p', item.question), buttons);
  if (item.link) {
    const form = el('form', '');
    const input = Object.assign(el('input', ''), { placeholder: 'What is it, or where should it go?', required: true, maxLength: 300 });
    input.setAttribute('aria-label', `What is ${item.title}?`);
    const send = el('button', 'Try again', 'main');
    form.append(input, send);
    form.hidden = true;
    form.onsubmit = async (event) => {
      event.preventDefault();
      send.textContent = 'Thinking…';
      await run('correct', { text: input.value });
      send.textContent = 'Try again';
    };
    add('Not right?', () => { form.hidden = !form.hidden; if (!form.hidden) input.focus(); }, 'quiet');
    card.append(form);
  }
  card.append(error);
  return card;
}

async function showTidy(tidy) {
  const items = tidy?.items || [];
  const loose = await ask('untidy');
  $('tidy-text').textContent = tidyText(tidy, loose);
  $('tidy').disabled = !!tidy?.running;
  $('tidy').textContent = tidy && !tidy.running ? 'Check again' : 'Tidy';
  $('tidy').className = items.length ? '' : 'main';
  const sure = items.filter((i) => i.sure).length;
  $('accept-all').hidden = tidy?.running || sure < 2;
  $('accept-all').disabled = false;
  $('accept-all').textContent = sure === items.length ? `Accept all ${sure}` : `Accept the ${sure} Claude is sure of`;
  const cards = items.map((item) => {
    const key = JSON.stringify(item);
    if (!drawn.has(key)) drawn.set(key, drawCard(item));
    return drawn.get(key);
  });
  for (const old of [...$('items').children]) if (!cards.includes(old)) old.remove();
  cards.forEach((card, i) => { if ($('items').children[i] !== card) $('items').insertBefore(card, $('items').children[i] || null); });
}

// ---- Plan from the bookmarks skill
let plan = null;
const loadPlan = async () => { ({ plan } = await ask('helper', { ask: 'plan' })); };

async function showPlan() {
  const { undo } = await chrome.storage.local.get('undo');
  const box = $('plan');
  box.hidden = !plan && !undo;
  if (box.hidden) return;
  const buttons = el('div', '', 'row');
  const button = (label, className, work) => {
    const b = el('button', label, className);
    b.onclick = async () => {
      for (const other of buttons.children) other.disabled = true;
      try { await work(); await loadPlan(); await showPlan(); await loadIndex(); } catch (error) { box.append(el('p', error.message)); }
      showTidy((await chrome.storage.session.get('tidy')).tidy);
    };
    buttons.append(b);
  };
  if (plan) {
    const list = el('div', '', 'changes');
    list.append(...plan.items.map((i) => {
      const p = el('p', '');
      p.append(heading(i.title || i.path.split(' > ').pop(), i.url), el('span', i.type === 'move' ? `${i.from} → ${i.to}${i.isNew ? ' (new folder)' : ''}`
        : i.type === 'remove' ? `Remove from ${i.from}${i.why ? `: ${i.why}` : ''}` : `Remove this empty folder: ${i.path}`, 'dim'));
      return p;
    }));
    button(`Apply ${plan.items.length} change${plan.items.length === 1 ? '' : 's'}`, 'main', () => ask('applyPlan'));
    button('Discard', '', () => ask('helper', { ask: 'planDone' }));
    box.replaceChildren(el('strong', plan.summary), list, buttons);
  } else {
    button(undo.done > 1 ? 'Undo all' : 'Undo', '', () => ask('undoPlan'));
    button('OK', '', () => chrome.storage.local.remove('undo'));
    box.replaceChildren(el('strong', `Tidy done: ${undo.done} change${undo.done === 1 ? '' : 's'}`), buttons);
    if (undo.skipped.length) buttons.before(el('p', `Left alone, because they changed: ${undo.skipped.join(', ')}`, 'dim'));
  }
}

// ---- Status
function status(ok, text) {
  $('dot').className = `dot ${ok ? 'ok' : 'bad'}`;
  $('status').textContent = text;
}

// How full Chrome's sync storage is. Past 100%, the helper has left something out of the copy.
async function syncSpace() {
  const used = await ask('sync');
  $('space').hidden = used == null;
  if (used == null) return;
  $('space-used').value = used;
  $('space-text').textContent = used > 1 ? 'Full: only part is synced' : `${Math.ceil(used * 100)}% used`;
}

async function loadIndex() {
  await countMissing((await ask('helper', { ask: 'index' })).entries);
  $('refresh').hidden = !missing;
  $('refresh').disabled = false;
  $('refresh').textContent = `Describe ${missing} new`;
}

async function start() {
  restoreSearch();
  $('query').oninput = clearResults;
  $('search').onsubmit = (event) => { event.preventDefault(); askForResults(); };
  $('tidy').onclick = () => ask('tidy');
  $('accept-all').onclick = () => {
    $('accept-all').disabled = true;
    ask('acceptAll').catch((error) => { $('tidy-text').textContent = error.message; });
  };
  $('refresh').onclick = async () => {
    $('refresh').disabled = true;
    $('refresh').textContent = 'Describing…';
    try { await ask('refresh'); await loadIndex(); await syncSpace(); } catch (error) { status(false, error.message); $('refresh').hidden = true; }
  };
  chrome.storage.session.onChanged.addListener((change) => { if (change.tidy) showTidy(change.tidy.newValue); });
  chrome.storage.local.onChanged.addListener((change) => { if (change.undo) showPlan(); });
  showTidy((await chrome.storage.session.get('tidy')).tidy);
  try {
    await loadIndex();
    await loadPlan();
    await showPlan();
    const { signedIn } = await ask('helper', { ask: 'status' });
    const syncError = await syncSpace().then(loadIndex).then(() => null, (error) => error.message);
    status(signedIn && !syncError, signedIn && syncError ? `Index not synced: ${syncError}` : signedIn ? 'Claude is ready' : 'Claude is signed out. Run: claude auth login');
  } catch (error) {
    status(false, `Helper not connected: ${error.message}`);
  }
}
start();
