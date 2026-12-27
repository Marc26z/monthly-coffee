import type { Currency, NostrProfile } from "./types";

const BECH32_CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}

function convertBits(data: number[], fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv)) {
    throw new Error("invalid padding");
  }
  return out;
}

function bech32Encode(hrp: string, data: number[]): string {
  const values = bech32HrpExpand(hrp).concat(data);
  const polymod = bech32Polymod(values.concat([0, 0, 0, 0, 0, 0])) ^ 1;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >> (5 * (5 - i))) & 31);
  return hrp + "1" + data.concat(checksum).map((d) => BECH32_CHARS[d]).join("");
}

export function hexToNpub(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bech32Encode("npub", convertBits(bytes, 8, 5, true));
}

export function shortNpub(npub: string | null | undefined, a = 10, b = 6): string {
  if (!npub || npub.length <= a + b + 3) return npub || "";
  return npub.slice(0, a) + "…" + npub.slice(-b);
}

export function $(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}

export function esc(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtSats(n: number): string {
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 });
}

export function monthKey(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
}

export function relTime(tsSec: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - tsSec));
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 86400 * 30) return Math.floor(s / 86400) + "d ago";
  return new Date(tsSec * 1000).toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

export function isSafeUrl(u: unknown): u is string {
  return typeof u === "string" && /^https?:\/\//i.test(u);
}

export function displayName(profile: NostrProfile | null | undefined, npub: string | null | undefined): string {
  const p = profile || {};
  const name = String(p.display_name || p.displayName || p.name || "").trim();
  return name || shortNpub(npub, 12, 6);
}

export function initialFor(profile: NostrProfile | null | undefined, npub: string | null | undefined): string {
  const name = String(profile?.display_name || profile?.displayName || profile?.name || "").trim();
  return (name || npub || "?").replace(/^npub1/, "").slice(0, 1) || "?";
}

export function formatAmount(amount: number, currency: Currency): string {
  if (currency === "USD") return "$" + Number(amount).toFixed(2);
  return fmtSats(amount) + " sats";
}

export function amountLabel(amount: number, currency: Currency): string {
  if (currency === "USD") return "$" + Number(amount).toFixed(2) + " USD (in Bitcoin)";
  return fmtSats(amount) + " sats";
}

export function fallbackAvatar(seed: string | null | undefined): string {
  const s = String(seed || "anon");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  const hue2 = (hue + 50) % 360;
  const letter = initialFor(null, s);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="hsl(${hue},55%,42%)"/>
    <stop offset="100%" stop-color="hsl(${hue2},55%,28%)"/>
  </linearGradient></defs>
  <rect width="96" height="96" rx="48" fill="url(#g)"/>
  <text x="48" y="54" font-family="Inter,Arial,sans-serif" font-size="38" font-weight="700"
    fill="white" text-anchor="middle" dominant-baseline="middle">${esc(letter.toUpperCase())}</text>
</svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}
