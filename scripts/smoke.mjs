// Live API smoke test — real endpoints, no keys required.
// Usage: node scripts/smoke.mjs
// Optional: COINGECKO_API_KEY + COINGECKO_KEY_TYPE=demo|pro in env (never commit).
const CG_KEY = process.env.COINGECKO_API_KEY || '';
const CG_TYPE = process.env.COINGECKO_KEY_TYPE || 'demo';
const cgBase = CG_KEY && CG_TYPE === 'pro'
  ? 'https://pro-api.coingecko.com/api/v3'
  : 'https://api.coingecko.com/api/v3';
const cgHeaders = CG_KEY
  ? { [CG_TYPE === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: CG_KEY }
  : {};
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    console.log(`PASS ${name} (${Date.now() - t0}ms) ${detail}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name} (${Date.now() - t0}ms) ${e.message}`);
  }
  await sleep(1500); // stay polite on keyless ~5/min shared limits
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { accept: 'application/json', ...headers } });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`);
  return JSON.parse(text);
}

let firstPool = null;

await check('CoinGecko categories list contains solana-ecosystem', async () => {
  const data = await getJson(`${cgBase}/coins/categories/list`, cgHeaders);
  const hit = data.find((c) => c.category_id === 'solana-ecosystem');
  if (!hit) throw new Error(`solana-ecosystem not found among ${data.length} categories`);
  return `category="${hit.name}" total=${data.length}`;
});

await check('CoinGecko markets (solana-ecosystem)', async () => {
  const data = await getJson(
    `${cgBase}/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=5&page=1&sparkline=true&price_change_percentage=24h`,
    cgHeaders,
  );
  if (!Array.isArray(data) || !data.length) throw new Error('empty markets array');
  const top = data[0];
  return `n=${data.length} top=${top.symbol} price=$${top.current_price} mcap=$${top.market_cap}`;
});

await check('Onchain trending pools (solana) [unified w/ key, else GeckoTerminal]', async () => {
  const url = CG_KEY
    ? `${cgBase}/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1`
    : 'https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1';
  const data = await getJson(url, CG_KEY ? cgHeaders : {});
  const pools = data.data || [];
  if (!pools.length) throw new Error('no pools returned');
  firstPool = pools[0];
  const a = firstPool.attributes;
  return `n=${pools.length} first="${a.name}" reserve=$${a.reserve_in_usd} vol24h=$${a.volume_usd?.h24}`;
});

await check('Onchain new pools (solana) [unified w/ key, else GeckoTerminal]', async () => {
  const url = CG_KEY
    ? `${cgBase}/onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page=1`
    : 'https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,quote_token,dex&page=1';
  const data = await getJson(url, CG_KEY ? cgHeaders : {});
  const pools = data.data || [];
  if (!pools.length) throw new Error('no pools returned');
  return `n=${pools.length} first="${pools[0].attributes.name}" created=${pools[0].attributes.pool_created_at}`;
});

await check('Onchain pool trades (whale feed source)', async () => {
  if (!firstPool) throw new Error('skipped: no trending pool captured');
  const addr = firstPool.attributes.address;
  const url = CG_KEY
    ? `${cgBase}/onchain/networks/solana/pools/${addr}/trades`
    : `https://api.geckoterminal.com/api/v2/networks/solana/pools/${addr}/trades`;
  const data = await getJson(url, CG_KEY ? cgHeaders : {});
  const trades = data.data || [];
  if (!trades.length) throw new Error('no trades returned');
  const a = trades[0].attributes;
  return `n=${trades.length} keys=${Object.keys(a).join(',')}`;
});

async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error).slice(0, 160)}`);
  return json.result;
}

await check('Solana RPC getSlot', async () => `slot=${await rpc('getSlot', [])}`);

// Wrapped SOL mint account as a stable, public, read-only probe target.
const WSOL = 'So11111111111111111111111111111111111111112';
await check('Solana RPC getSignaturesForAddress (wSOL mint)', async () => {
  const sigs = await rpc('getSignaturesForAddress', [WSOL, { limit: 3 }]);
  if (!sigs.length) throw new Error('no signatures');
  return `n=${sigs.length} latest=${sigs[0].signature.slice(0, 16)}… slot=${sigs[0].slot}`;
});

await check('Solana RPC getBalance (wSOL mint)', async () => {
  const bal = await rpc('getBalance', [WSOL]);
  return `lamports=${bal.value} slot=${bal.context.slot}`;
});

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
