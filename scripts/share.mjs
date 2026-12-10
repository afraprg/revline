#!/usr/bin/env node
// npm run share — run the game on this machine and expose it through one ngrok HTTPS tunnel so
// friends can join from anywhere with just the invitation link. Only the host needs ngrok;
// players use a normal browser. The page and the WebSocket (wss://) share the same port/tunnel.
//
// Auth: ngrok reads its token from its own config (`ngrok config add-authtoken …`) or from the
// NGROK_AUTHTOKEN environment variable. This script never reads, prints or stores the token, and
// it scrubs token-like strings from any ngrok output it relays.
//
// Options: PORT=8080 (env), --rebuild (force a fresh production build), --region eu (ngrok region)

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 8080);
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

const c = { dim: (s) => `\x1b[2m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m`, green: (s) => `\x1b[32m${s}\x1b[0m`, red: (s) => `\x1b[31m${s}\x1b[0m`, yellow: (s) => `\x1b[33m${s}\x1b[0m`, cyan: (s) => `\x1b[36m${s}\x1b[0m` };
const say = (m) => console.log(`${c.cyan('[share]')} ${m}`);
const fail = (m, hint) => { console.error(`\n${c.red('✖')} ${m}`); if (hint) console.error(`  ${hint.split('\n').join('\n  ')}`); };

/** Remove anything that looks like a credential before echoing ngrok output. */
const scrub = (s) => String(s)
  .replace(/(authtoken|token|api[_-]?key|secret)(["'\s:=]+)[\w-]{8,}/gi, '$1$2[redacted]')
  .replace(/\b[0-9A-Za-z]{20,}_[0-9A-Za-z]{10,}\b/g, '[redacted]');

// ---------------------------------------------------------------- 1. production build
function newestMtime(dir) {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return t;
}
const serverEntry = join(root, 'dist', 'server', 'index.mjs');
const clientIndex = join(root, 'dist', 'client', 'index.html');
const built = existsSync(serverEntry) && existsSync(clientIndex);
const stale = built && Math.max(...['client', 'server', 'shared'].map((d) => newestMtime(join(root, d)))) > Math.min(statSync(serverEntry).mtimeMs, statSync(clientIndex).mtimeMs);
if (!built || stale || flag('rebuild')) {
  say(built ? 'sources changed since the last build — rebuilding…' : 'building the game (first run)…');
  const r = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { fail('Build failed.', 'Fix the errors above, then run `npm run share` again.'); process.exit(1); }
}

// ---------------------------------------------------------------- 2. ngrok available?
const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ngrok'], { encoding: 'utf8' });
if (which.status !== 0) {
  fail('ngrok is not installed (only the host needs it; players just use the link).',
    'Install it from https://ngrok.com/download (free account), then run:\n' +
    '  ngrok config add-authtoken <your token>\n' +
    'Or play on your local network without ngrok: npm run serve, then share http://<your-LAN-IP>:' + PORT);
  process.exit(1);
}

// ---------------------------------------------------------------- 3. start the game server
process.env.PORT = String(PORT);
let app;
try {
  const { start } = await import(pathToFileURL(serverEntry).href);
  app = await start(null, { handleSignals: false });
} catch (e) {
  if (e?.code === 'EADDRINUSE') fail(`Port ${PORT} is already in use.`, `Stop whatever is using it (another \`npm run dev\`/\`serve\`?) or run: PORT=8090 npm run share`);
  else fail(`The game server could not start: ${e?.message ?? e}`);
  process.exit(1);
}

// ---------------------------------------------------------------- 4. start the tunnel
const ngrokArgs = ['http', String(PORT), '--log', 'stdout', '--log-format', 'json'];
if (opt('region')) ngrokArgs.push('--region', opt('region'));
say(`starting ngrok tunnel to localhost:${PORT}…`);
const ngrok = spawn('ngrok', ngrokArgs, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });

const KNOWN = {
  ERR_NGROK_4018: ['ngrok needs an auth token (free account).', 'Sign up at https://dashboard.ngrok.com, copy your token, then run:\n  ngrok config add-authtoken <your token>\nOr set NGROK_AUTHTOKEN in your environment (never commit it).'],
  ERR_NGROK_105: ['ngrok rejected the auth token.', 'Get a fresh one from https://dashboard.ngrok.com/get-started/your-authtoken and run:\n  ngrok config add-authtoken <your token>'],
  ERR_NGROK_107: ['ngrok rejected the auth token.', 'Get a fresh one from https://dashboard.ngrok.com/get-started/your-authtoken and run:\n  ngrok config add-authtoken <your token>'],
  ERR_NGROK_108: ['Your ngrok account already has an agent session running (free accounts allow one).', 'Close the other ngrok (or `npm run share`) and try again.'],
  ERR_NGROK_334: ['That ngrok endpoint is already online elsewhere.', 'Stop the other tunnel and try again.'],
  ERR_NGROK_8012: [`ngrok could not reach the game on localhost:${PORT}.`, 'The server may have stopped; check the output above.'],
};

let publicUrl = null;
let buffered = '';
let lastError = null;

function onTunnel(url) {
  if (publicUrl || !url?.startsWith('https://')) return;
  publicUrl = url;
  app.setPublicUrl(url);
  console.log('\n' + c.green('━'.repeat(64)));
  console.log(`  ${c.bold('Revline is online')}  →  ${c.bold(c.green(url))}`);
  console.log(`  Open it, create a room and send friends the invitation link.`);
  console.log(`  Players need only a browser — no ngrok, no account.`);
  console.log(c.dim(`  (ngrok's free plan shows a one-time "Visit Site" notice to visitors.)`));
  console.log(c.green('━'.repeat(64)) + '\n');
  say(c.dim('Ctrl+C stops the game and closes the tunnel.'));
}

function handleLine(line) {
  if (!line.trim()) return;
  let ev;
  try { ev = JSON.parse(line); } catch { if (/ERR_NGROK_\d+/.test(line)) lastError = scrub(line); return; }
  if (ev.url && (ev.msg === 'started tunnel' || ev.obj === 'tunnels')) onTunnel(ev.url);
  const text = `${ev.err ?? ''} ${ev.msg ?? ''}`;
  const code = text.match(/ERR_NGROK_\d+/)?.[0];
  if (ev.lvl === 'eror' || ev.lvl === 'crit' || code) lastError = scrub((ev.err && ev.err !== '<nil>' ? ev.err : '') || ev.msg || line);
}

const feed = (chunk) => {
  buffered += chunk.toString();
  const lines = buffered.split('\n');
  buffered = lines.pop() ?? '';
  for (const l of lines) handleLine(l);
};
ngrok.stdout.on('data', feed);
ngrok.stderr.on('data', feed);

// Fallback: ask the agent's local API (only used if the log line was missed).
const poll = setInterval(async () => {
  if (publicUrl) { clearInterval(poll); return; }
  try {
    const res = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(1500) });
    const data = await res.json();
    const t = data.tunnels?.find((x) => x.public_url?.startsWith('https://') && String(x.config?.addr ?? '').endsWith(`:${PORT}`));
    if (t) onTunnel(t.public_url);
  } catch { /* agent not up yet */ }
}, 1000);

const giveUp = setTimeout(() => {
  if (publicUrl) return;
  fail('ngrok did not report a public URL within 25 s.', (lastError ? `Last ngrok message: ${lastError}\n` : '') + 'Check your internet connection and `ngrok config check`, then try again.\nThe game is still running locally at http://localhost:' + PORT);
}, 25_000);

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearInterval(poll);
  clearTimeout(giveUp);
  if (!ngrok.killed) ngrok.kill('SIGTERM');
  await app.close().catch(() => undefined);
  process.exit(code);
}

ngrok.on('error', (e) => { fail(`Could not run ngrok: ${e.message}`); void stop(1); });
ngrok.on('exit', (code) => {
  if (stopping) return;
  const known = lastError && Object.entries(KNOWN).find(([k]) => lastError.includes(k));
  if (known) fail(known[1][0], known[1][1]);
  else fail(`ngrok exited (code ${code}).`, lastError ? `ngrok said: ${lastError}` : 'Run `ngrok config check` to verify your setup.');
  console.error(c.dim(`\n  The game server is stopping. To play on your LAN instead: npm run serve`));
  void stop(1);
});

process.on('SIGINT', () => { console.log(''); say('shutting down…'); void stop(0); });
process.on('SIGTERM', () => void stop(0));
