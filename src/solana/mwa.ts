import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { base58Encode, base64Decode } from '../utils/format';
import { isValidSolanaAddress } from './rpc';

/**
 * Solana Mobile Wallet Adapter — read-only authorization only.
 * We request an account address; we never ask the wallet to sign or send
 * anything, and never handle seed phrases / private keys.
 *
 * Requires a development/production build (native module) on Android —
 * e.g. Solana Seeker or any Android phone with an MWA wallet installed.
 * In Expo Go the native module is absent and this returns a clear error.
 *
 * The MWA auth token (needed to deauthorize on disconnect) is kept only in
 * SecureStore, never in AsyncStorage/settings, and never logged.
 */

const AUTH_TOKEN_STORE = 'mwa_auth_token';
const IDENTITY = { name: 'Whale Radar AI', uri: 'https://whaleradar.ai' };

function loadTransact(): (callback: (wallet: any) => Promise<any>) => Promise<any> {
  if (Platform.OS !== 'android') {
    throw new Error('Mobile Wallet Adapter is Android-only. Use manual address watch on this platform.');
  }
  try {
    // Dynamic require so Expo Go (no native MWA module) fails gracefully.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@solana-mobile/mobile-wallet-adapter-protocol').transact;
  } catch {
    throw new Error(
      'Mobile Wallet Adapter native module not available. This needs a development/production build (not Expo Go) on Android / Seeker.',
    );
  }
}

/** Map raw MWA/protocol errors to a user-readable message. */
export function mapMwaError(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  const message = e instanceof Error ? e.message : String(e);
  switch (code) {
    case 'ERROR_WALLET_NOT_FOUND':
      return 'No Mobile Wallet Adapter wallet found on this device. Install an MWA-compatible Solana wallet (e.g. Phantom, Solflare, Seed Vault) and retry.';
    case 'ERROR_ASSOCIATION_CANCELLED':
      return 'Wallet connection was cancelled.';
    case 'ERROR_SESSION_TIMEOUT':
      return 'Wallet connection timed out. Unlock your wallet app and retry.';
    case 'ERROR_SESSION_CLOSED':
      return 'Wallet session closed before completing. Retry and approve in your wallet app.';
    case 'ERROR_INVALID_PROTOCOL_VERSION':
      return 'Your wallet app uses an incompatible Mobile Wallet Adapter protocol version. Update the wallet app and retry.';
    case -1: // ERROR_AUTHORIZATION_FAILED
      return 'Wallet declined authorization. Approve the connection in your wallet app to continue.';
    default:
      if (/cancel|declin|reject/i.test(message)) return 'Wallet connection was cancelled or declined.';
      return `Wallet connection failed: ${message}`;
  }
}

export async function connectWalletReadOnly(): Promise<string> {
  const transact = loadTransact();
  let result: any;
  try {
    result = await transact(async (wallet: any) => {
      return wallet.authorize({
        identity: IDENTITY,
        chain: 'solana:mainnet',
      });
    });
  } catch (e) {
    throw new Error(mapMwaError(e));
  }
  const account = result?.accounts?.[0];
  if (!account?.address) throw new Error('Wallet returned no account.');
  // MWA returns the address base64-encoded; convert to base58 for RPC use.
  const raw = String(account.address);
  const decoded = base64Decode(raw);
  const address = decoded.length === 32 ? base58Encode(decoded) : raw;
  if (!isValidSolanaAddress(address)) {
    throw new Error('Wallet returned an address that is not a valid 32-byte Solana address.');
  }
  // Persist the auth token (SecureStore only) so disconnect can deauthorize.
  // Best-effort: without it, disconnect still removes the wallet locally.
  if (typeof result?.auth_token === 'string' && result.auth_token) {
    try {
      if (await SecureStore.isAvailableAsync()) {
        await SecureStore.setItemAsync(AUTH_TOKEN_STORE, result.auth_token);
      }
    } catch {
      /* local-only disconnect remains available */
    }
  }
  return address;
}

export interface DisconnectResult {
  /** True when the wallet confirmed deauthorization. */
  deauthorized: boolean;
  message: string;
}

/**
 * Disconnect: deauthorize with the wallet when a stored auth token exists
 * and the wallet supports deauthorize (MWA protocol v3 does), then drop the
 * stored token. Callers should still clear connectedWallet in settings
 * (removeConnectedWallet) regardless of the result.
 */
export async function disconnectWallet(): Promise<DisconnectResult> {
  let token: string | null = null;
  try {
    if (await SecureStore.isAvailableAsync()) {
      token = await SecureStore.getItemAsync(AUTH_TOKEN_STORE);
    }
  } catch {
    token = null;
  }
  if (!token) {
    return {
      deauthorized: false,
      message: 'Wallet removed locally. No stored authorization token, so there was nothing to deauthorize with the wallet.',
    };
  }

  const transact = loadTransact();
  try {
    const supported = await transact(async (wallet: any) => {
      if (typeof wallet.deauthorize !== 'function') return false;
      await wallet.deauthorize({ auth_token: token });
      return true;
    });
    await SecureStore.deleteItemAsync(AUTH_TOKEN_STORE).catch(() => {});
    return supported
      ? { deauthorized: true, message: 'Wallet deauthorized and removed.' }
      : {
          deauthorized: false,
          message: 'Wallet removed locally. This wallet does not support deauthorize, so its authorization may remain until revoked in the wallet app.',
        };
  } catch (e) {
    // Keep the token so a retry can still deauthorize; surface a friendly error.
    throw new Error(mapMwaError(e));
  }
}
