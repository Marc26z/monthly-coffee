export type Currency = "USD" | "SATS";

export interface AppConfig {
  recipient: string;
  amount: number;
  currency: Currency;
  message: string;
  zapPlannerBase: string;
  relays: string[];
  supporterKind: number;
  supporterDTag: string;
  activeDays: number;
}

export interface NostrProfile {
  name?: string;
  display_name?: string;
  displayName?: string;
  about?: string;
  picture?: string;
  nip05?: string;
  [key: string]: unknown;
}

export interface Supporter {
  pubkey: string;
  npub: string;
  created_at: number;
  amount: number;
  month: string;
  nameHint: string;
}

export interface NostrEvent {
  id?: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig?: string;
}

export interface SignedNostrEvent extends NostrEvent {
  id: string;
  sig: string;
}

export interface Nip07Signer {
  getPublicKey: () => Promise<string>;
  signEvent: (event: NostrEvent) => Promise<SignedNostrEvent>;
  nip04?: {
    encrypt: (pubkey: string, plaintext: string) => Promise<string>;
    decrypt: (pubkey: string, ciphertext: string) => Promise<string>;
  };
}

export interface AppSigner {
  type: "nip07" | "nip46";
  getPublicKey?: () => Promise<string>;
  signEvent: (event: NostrEvent) => Promise<SignedNostrEvent>;
  nip04Encrypt?: (pk: string, txt: string) => Promise<string>;
  nip04Decrypt?: (pk: string, ct: string) => Promise<string>;
  close?: () => void;
}

export interface BunkerPointer {
  pubkey: string;
  relays: string[];
  secret: string | null;
}

declare global {
  interface Window {
    nostr?: Nip07Signer;
  }
}
