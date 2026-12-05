// Capture web-preview screenshots of each tab at a phone viewport using
// headless Chromium via CDP (no extra dependencies; Node >= 22 WebSocket).
// These are WEB PREVIEW screenshots, not Android/Seeker captures.
// Usage: node scripts/screenshots.mjs [baseUrl] [chromePath]
import { spawn } from 'node:child_process';
import { createServer, connect as netConnect } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:8088';
const chrome =
  process.argv[3] ??
  join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const outDir = join(process.cwd(), 'docs/screenshots');
mkdirSync(outDir, { recursive: true });
const tmp = join(homedir(), 'workspace/tools/tmp', `chrome-profile-${Date.now()}`);
mkdirSync(tmp, { recursive: true });

const tabs = ['radar', 'whales', 'gems', 'analyst', 'wallet'];
const port = 9333;

// Local CONNECT relay: headless Chrome cannot use the environment's
// authenticated proxy directly. The relay injects proxy auth from env at
// runtime; credentials are never written to disk or printed.
let relayServer = null;
let proxyArg = [];
const proxyEnv = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.all_proxy;
if (proxyEnv) {
  const u = new URL(proxyEnv);
  const auth = u.username
    ? 'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')
    : null;
  relayServer = createServer((client) => {
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const head = buf.toString('latin1');
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) return;
      client.removeListener('data', onData);
      const firstLine = head.slice(0, head.indexOf('\r\n'));
      const upstream = netConnect(Number(u.port || 80), u.hostname, () => {
        if (firstLine.startsWith('CONNECT ')) {
          upstream.write(
            `${firstLine}\r\nHost: ${firstLine.split(' ')[1]}\r\n` +
              (auth ? `Proxy-Authorization: ${auth}\r\n` : '') +
              '\r\n',
          );
          let ubuf = Buffer.alloc(0);
          const onUp = (c) => {
            ubuf = Buffer.concat([ubuf, c]);
            const uh = ubuf.toString('latin1');
            const ue = uh.indexOf('\r\n\r\n');
            if (ue === -1) return;
            upstream.removeListener('data', onUp);
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            const rest = ubuf.subarray(ue + 4);
            if (rest.length) client.write(rest);
            const leftover = buf.subarray(end + 4);
            if (leftover.length) upstream.write(leftover);
            client.pipe(upstream);
            upstream.pipe(client);
          };
          upstream.on('data', onUp);
        } else {
          // Plain HTTP proxy request: forward as-is plus auth header.
          const injected = auth
            ? head.slice(0, end) + `\r\nProxy-Authorization: ${auth}` + head.slice(end)
            : head;
          upstream.write(Buffer.from(injected, 'latin1'));
          const leftover = buf.subarray(end + 4);
          if (leftover.length) upstream.write(leftover);
          client.pipe(upstream);
          upstream.pipe(client);
        }
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    };
    client.on('data', onData);
  });
  await new Promise((res) => relayServer.listen(8899, '127.0.0.1', res));
  proxyArg = ['--proxy-server=http://127.0.0.1:8899', '--proxy-bypass-list=127.0.0.1;localhost'];
}

const proc = spawn(
  chrome,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    // Screenshot environment only: its egress proxy MITMs TLS with a
    // private CA Chrome does not trust. Never ship this in the app.
    '--ignore-certificate-errors',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${tmp}`,
    '--window-size=412,915',
    ...proxyArg,
    'about:blank',
  ],
  { stdio: 'ignore', env: { ...process.env, TMPDIR: join(homedir(), 'workspace/tools/tmp') } },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wsUrl() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('Chromium CDP endpoint did not come up');
}

let id = 0;
const pending = new Map();
const ws = new WebSocket(await wsUrl());
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Fetch.requestPaused') {
    // Fulfill API calls via Node fetch: this environment's egress proxy
    // MITMs TLS with a CA Node trusts (NODE_EXTRA_CA_CERTS) but Chrome
    // does not. Data is still the real live API response.
    const { requestId, request } = msg.params;
    (async () => {
      try {
        const res = await fetch(request.url, {
          method: request.method,
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: request.postData,
        });
        const body = Buffer.from(await res.arrayBuffer()).toString('base64');
        await send('Fetch.fulfillRequest', {
          requestId,
          responseCode: res.status,
          responseHeaders: [
            { name: 'Content-Type', value: res.headers.get('content-type') ?? 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ],
          body,
        });
      } catch {
        await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
      }
    })();
  }
  if (process.env.SCREENSHOT_DEBUG && msg.method?.startsWith('Network.')) {
    console.log(msg.method, msg.params?.errorText ?? msg.params?.response?.status ?? '', msg.params?.response?.url ?? msg.params?.request?.url ?? '');
  }
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

await send('Page.enable');
if (process.env.SCREENSHOT_DEBUG) await send('Network.enable');
await send('Fetch.enable', {
  patterns: [
    { urlPattern: 'https://api.coingecko.com/*' },
    { urlPattern: 'https://pro-api.coingecko.com/*' },
    { urlPattern: 'https://api.geckoterminal.com/*' },
    { urlPattern: 'https://api.mainnet-beta.solana.com/*' },
  ],
});
await send('Emulation.setDeviceMetricsOverride', {
  width: 412,
  height: 915,
  deviceScaleFactor: 2,
  mobile: true,
});

for (const tab of tabs) {
  await send('Page.navigate', { url: `${base}/?tab=${tab}` });
  await sleep(9000); // live data fetch + render
  if (tab === 'analyst') {
    // Open picker and select SOL (or first pool) so the shot shows a real
    // generated report, not the empty state.
    const click = (expr) =>
      send('Runtime.evaluate', { expression: expr, returnByValue: true });
    await click(`[...document.querySelectorAll('*')].find(e=>e.textContent==='Change token')?.click()`);
    await sleep(6000);
    await click(`(document.querySelector('[aria-label="Analyze Solana"]') || document.querySelector('[aria-label^="Analyze pool"]'))?.click()`);
    await sleep(2500);
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const data = shot.result?.data;
  if (!data) throw new Error(`screenshot failed for ${tab}: ${JSON.stringify(shot)}`);
  const file = join(outDir, `${tab}-web-preview.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log('wrote', file);
}

ws.close();
proc.kill();
relayServer?.close();
