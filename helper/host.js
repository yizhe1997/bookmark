// Chrome native messaging: a 4-byte little-endian length, then JSON. Never print anything else to stdout.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { DATA, suggest, signedIn } = require('./suggest');
const { readIndex, correct, ownerNote } = require('./onboard');
const { reviewAll } = require('./review');
const { findByMeaning } = require('./find');
const { share } = require('./share');

const PLAN = path.join(DATA, 'plan.json'); // written by the bookmarks skill

function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([size, body]), () => process.exit(0));
}

// A separate process, because onboard.js prints progress and stdout here belongs to Chrome.
const refresh = () => new Promise((resolve, reject) => execFile(process.execPath, [path.join(__dirname, 'onboard.js')], { windowsHide: true },
  (error, stdout) => (error ? reject(new Error(stdout.trim().split('\n')[0] || error.message)) : resolve({ ok: true }))));

async function handle(message) {
  if (message.type === 'status') return { signedIn: await signedIn() };
  // ponytail: Chrome caps one reply at 1 MB, about 1,700 links; send it in parts beyond that.
  if (message.type === 'index') return { entries: readIndex().map(({ title, url, purpose, useWhen }) => ({ title, url, purpose, useWhen })) };
  if (message.type === 'refresh') return refresh();
  if (message.type === 'plan') return { plan: fs.existsSync(PLAN) ? JSON.parse(fs.readFileSync(PLAN, 'utf8')) : null };
  if (message.type === 'planDone') { fs.rmSync(PLAN, { force: true }); return { ok: true }; }
  if (message.type === 'suggest') return suggest({ ...message, note: ownerNote(message) });
  if (message.type === 'find') return { matches: await findByMeaning(message.query) };
  if (message.type === 'share') return share(message.copy);
  if (message.type === 'review') return { items: await reviewAll() };
  if (message.type === 'correct') {
    const text = String(message.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!text) throw new Error('Say what the link is first');
    const { note, redescribe } = await correct(message, text);
    const [reply] = await Promise.all([suggest({ ...message, note }), redescribe()]);
    return reply;
  }
  throw new Error('Unknown request');
}

let input = Buffer.alloc(0);
let started = false;
process.stdin.on('data', async (chunk) => {
  input = Buffer.concat([input, chunk]);
  if (started || input.length < 4 || input.length < 4 + input.readUInt32LE(0)) return;
  started = true;
  try {
    send(await handle(JSON.parse(input.subarray(4, 4 + input.readUInt32LE(0)))));
  } catch (error) {
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(path.join(DATA, 'helper.log'), `${new Date().toISOString()} ${error.message}\n`);
    const signedOut = /authenticate|OAuth|not logged in/i.test(error.message);
    send({ error: signedOut ? 'Claude is signed out. Run this in a terminal: claude auth login' : `${error.message}\nDetails: data/helper.log` });
  }
});
