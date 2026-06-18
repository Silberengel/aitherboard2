import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const SESSION_SK_KEY = 'aitherboard2_session_sk';

let activeExtensionPubkey: string | null = null;
let identityResolved = false;
let memorySecretKey: Uint8Array | null = null;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function getOrCreateSessionIdentity(): { secretKey: Uint8Array; pubkey: string } {
  if (memorySecretKey) {
    return { secretKey: memorySecretKey, pubkey: getPublicKey(memorySecretKey) };
  }

  try {
    const stored = sessionStorage.getItem(SESSION_SK_KEY);
    if (stored) {
      memorySecretKey = hexToBytes(stored);
      return { secretKey: memorySecretKey, pubkey: getPublicKey(memorySecretKey) };
    }
  } catch {
    // sessionStorage unavailable
  }

  memorySecretKey = generateSecretKey();
  try {
    sessionStorage.setItem(SESSION_SK_KEY, bytesToHex(memorySecretKey));
  } catch {
    // in-memory only for this page load
  }
  return { secretKey: memorySecretKey, pubkey: getPublicKey(memorySecretKey) };
}

/** Prefer NIP-07 when available; otherwise use the session keypair. */
export async function resolveSigningIdentity(): Promise<string> {
  if (identityResolved) return getActivePubkey();

  if (window.nostr?.getPublicKey) {
    try {
      activeExtensionPubkey = await window.nostr.getPublicKey();
    } catch {
      activeExtensionPubkey = null;
    }
  }

  identityResolved = true;
  return activeExtensionPubkey ?? getOrCreateSessionIdentity().pubkey;
}

export function getActivePubkey(): string {
  if (activeExtensionPubkey) return activeExtensionPubkey;
  return getOrCreateSessionIdentity().pubkey;
}

export function usesSessionIdentity(): boolean {
  return identityResolved && !activeExtensionPubkey;
}

export function usesExtensionIdentity(): boolean {
  return !!activeExtensionPubkey;
}

export function isAnonSessionPubkey(pubkey: string): boolean {
  if (activeExtensionPubkey && activeExtensionPubkey === pubkey) return false;
  return pubkey === getOrCreateSessionIdentity().pubkey;
}

export function anonDisplayName(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    const suffix = npub.replace(/^npub1/i, '').slice(-6).toLowerCase();
    return `AitherAnon${suffix}`;
  } catch {
    return `AitherAnon${pubkey.slice(-6).toLowerCase()}`;
  }
}

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: import('nostr-tools').EventTemplate): Promise<import('nostr-tools').Event>;
    };
  }
}
