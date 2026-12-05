import type { WalletTx, WalletTxErrorEntry } from '../types';

export const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const RPC_TIMEOUT_MS = 15_000;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Decode a base58 string to bytes, or null if it contains invalid characters. Pure. */
export function base58Decode(input: string): Uint8Array | null {
  const s = input.trim();
  if (!s) return null;
  let zeros = 0;
  while (zeros < s.length && s[zeros] === '1') zeros++;
  const bytes: number[] = [];
  for (let i = zeros; i < s.length; i++) {
    const idx = B58.indexOf(s[i]);
    if (idx < 0) return null;
    let carry = idx;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i];
  return out;
}

/**
 * Strict Solana address check: base58 that decodes to exactly 32 bytes.
 * (Length/charset alone accepts strings that decode to 31 or 33 bytes.)
 */
export function isValidSolanaAddress(addr: string): boolean {
  if (typeof addr !== 'string') return false;
  const decoded = base58Decode(addr);
  return decoded !== null && decoded.length === 32;
}

function assertValidAddress(address: string): void {
  if (!isValidSolanaAddress(address)) {
    throw new Error('Not a valid Solana address (base58 decoding to exactly 32 bytes).');
  }
}

async function rpc<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
  } catch (e) {
    if (controller.signal.aborted) {
      throw new Error(`RPC ${method} timed out after ${RPC_TIMEOUT_MS / 1000}s. Check the RPC URL / connection and retry.`);
    }
    throw new Error(`RPC ${method} network error: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new Error(
      res.status === 429
        ? `RPC rate limited (HTTP 429) on ${method}. Wait a moment or set a dedicated RPC URL in Settings.`
        : `RPC HTTP ${res.status} on ${method}`,
    );
  }
  const json = await res.json().catch(() => null);
  if (!json || typeof json !== 'object') throw new Error(`RPC ${method}: malformed (non-JSON) response.`);
  if (json.error) throw new Error(`RPC ${method}: ${json.error.message ?? JSON.stringify(json.error)}`);
  return json.result as T;
}

export const getSlot = (rpcUrl: string) => rpc<number>(rpcUrl, 'getSlot', []);

export async function getSolBalance(rpcUrl: string, address: string): Promise<number> {
  assertValidAddress(address);
  const r = await rpc<{ value: number }>(rpcUrl, 'getBalance', [address]);
  const lamports = typeof r?.value === 'number' && Number.isFinite(r.value) ? r.value : null;
  if (lamports === null) throw new Error('RPC getBalance: malformed balance in response.');
  return lamports / 1e9;
}

export interface TokenHolding {
  mint: string;
  amount: number;
  decimals: number;
  /** Token program that owns the account(s): SPL Token or Token-2022. */
  programId?: string;
}

/** uiAmount is null for very large amounts; fall back to uiAmountString. NaN-safe. */
function uiAmountOf(tokenAmount: any): number {
  const direct = tokenAmount?.uiAmount;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const parsed = parseFloat(String(tokenAmount?.uiAmountString ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Parse getTokenAccountsByOwner value[] into holdings. Pure — unit tested. */
export function parseTokenHoldings(value: unknown, programId?: string): TokenHolding[] {
  if (!Array.isArray(value)) return [];
  const out: TokenHolding[] = [];
  for (const acc of value) {
    const info = acc?.account?.data?.parsed?.info;
    if (!info?.mint) continue;
    const amount = uiAmountOf(info.tokenAmount);
    if (!(amount > 0)) continue;
    const decimalsRaw = info.tokenAmount?.decimals;
    out.push({
      mint: String(info.mint),
      amount,
      decimals: typeof decimalsRaw === 'number' && Number.isFinite(decimalsRaw) ? decimalsRaw : 0,
      ...(programId ? { programId } : {}),
    });
  }
  return out;
}

/**
 * Holdings across BOTH the SPL Token and Token-2022 programs.
 * Partial-tolerant: if one program query fails but the other succeeds, the
 * successful holdings are returned rather than losing everything.
 */
export async function getTokenHoldings(rpcUrl: string, owner: string): Promise<TokenHolding[]> {
  assertValidAddress(owner);
  const programs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
  const settled = await Promise.allSettled(
    programs.map(async (programId) => {
      const r = await rpc<{ value: any[] }>(rpcUrl, 'getTokenAccountsByOwner', [
        owner,
        { programId },
        { encoding: 'jsonParsed' },
      ]);
      return parseTokenHoldings(r?.value, programId);
    }),
  );
  const ok = settled.filter(
    (s): s is PromiseFulfilledResult<TokenHolding[]> => s.status === 'fulfilled',
  );
  if (ok.length === 0) {
    const first = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    throw first?.reason instanceof Error ? first.reason : new Error('RPC getTokenAccountsByOwner failed.');
  }
  // Merge multiple accounts of the same mint+program into one holding.
  const merged = new Map<string, TokenHolding>();
  for (const holding of ok.flatMap((s) => s.value)) {
    const key = `${holding.programId ?? ''}:${holding.mint}`;
    const prev = merged.get(key);
    if (prev) prev.amount += holding.amount;
    else merged.set(key, { ...holding });
  }
  return [...merged.values()].sort((a, b) => b.amount - a.amount);
}

/** Parse one jsonParsed transaction into balance deltas for `address`. Pure — unit tested. */
export function parseWalletTx(tx: any, address: string, signature: string): WalletTx {
  const meta = tx?.meta;
  const keys: string[] = (tx?.transaction?.message?.accountKeys ?? []).map((k: any) =>
    typeof k === 'string' ? k : k.pubkey,
  );
  const idx = keys.indexOf(address);
  let solDelta: number | null = null;
  if (idx >= 0 && Array.isArray(meta?.preBalances) && Array.isArray(meta?.postBalances)) {
    const preBal = meta.preBalances[idx];
    const postBal = meta.postBalances[idx];
    if (typeof preBal === 'number' && Number.isFinite(preBal) &&
        typeof postBal === 'number' && Number.isFinite(postBal)) {
      solDelta = (postBal - preBal) / 1e9;
    }
  }
  const tokenDeltas: WalletTx['tokenDeltas'] = [];
  const pre = new Map<string, any>();
  for (const b of meta?.preTokenBalances ?? []) {
    if (b.owner === address) pre.set(b.mint, b);
  }
  const seen = new Set<string>();
  for (const b of meta?.postTokenBalances ?? []) {
    if (b.owner !== address) continue;
    seen.add(b.mint);
    const before = uiAmountOf(pre.get(b.mint)?.uiTokenAmount);
    const after = uiAmountOf(b.uiTokenAmount);
    if (Number.isFinite(after - before) && after !== before) {
      tokenDeltas.push({ mint: b.mint, delta: after - before, decimals: b.uiTokenAmount?.decimals ?? 0 });
    }
  }
  for (const [mint, b] of pre) {
    if (!seen.has(mint)) {
      const before = uiAmountOf(b.uiTokenAmount);
      if (before !== 0) tokenDeltas.push({ mint, delta: -before, decimals: b.uiTokenAmount?.decimals ?? 0 });
    }
  }
  return {
    signature,
    slot: typeof tx?.slot === 'number' && Number.isFinite(tx.slot) ? tx.slot : 0,
    blockTime: typeof tx?.blockTime === 'number' && Number.isFinite(tx.blockTime) ? tx.blockTime : null,
    err: meta?.err ?? null,
    solDelta,
    tokenDeltas,
    feeLamports: typeof meta?.fee === 'number' && Number.isFinite(meta.fee) ? meta.fee : null,
  };
}

/** getTransaction params. maxSupportedTransactionVersion 1 so v1 txs don't error out. Pure. */
export function walletTxRequestParams(signature: string): [string, Record<string, unknown>] {
  return [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }];
}

/**
 * History entry for a signature whose transaction body could not be loaded.
 * Carries fetchError so the UI can label it instead of showing a silent
 * empty/zero placeholder. Pure — unit tested.
 */
export function buildWalletTxErrorEntry(
  sigInfo: { signature: string; slot?: number; blockTime?: number | null; err?: unknown },
  error: unknown,
): WalletTxErrorEntry {
  return {
    signature: sigInfo.signature,
    slot: typeof sigInfo.slot === 'number' && Number.isFinite(sigInfo.slot) ? sigInfo.slot : 0,
    blockTime: typeof sigInfo.blockTime === 'number' && Number.isFinite(sigInfo.blockTime) ? sigInfo.blockTime : null,
    err: sigInfo.err ?? null,
    solDelta: null,
    tokenDeltas: [],
    feeLamports: null,
    fetchError: error instanceof Error ? error.message : String(error),
  };
}

export async function getWalletHistory(
  rpcUrl: string,
  address: string,
  limit = 15,
): Promise<WalletTx[]> {
  assertValidAddress(address);
  const sigs = await rpc<any[]>(rpcUrl, 'getSignaturesForAddress', [address, { limit }]);
  const out: WalletTx[] = [];
  // Sequential: public RPC rate-limits parallel bursts.
  for (const s of Array.isArray(sigs) ? sigs : []) {
    try {
      const tx = await rpc<any>(rpcUrl, 'getTransaction', walletTxRequestParams(s.signature));
      if (tx) out.push(parseWalletTx(tx, address, s.signature));
      else {
        out.push(buildWalletTxErrorEntry(
          s,
          new Error('Transaction not returned by RPC (null) — it may be pruned or not yet available on this endpoint.'),
        ));
      }
    } catch (e) {
      out.push(buildWalletTxErrorEntry(s, e));
    }
  }
  return out;
}
