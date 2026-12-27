import "./styles.css";
import { CONFIG } from "./config";
import { SimplePool, updateRelayStatus } from "./pool";
import type { AppSigner, BunkerPointer, NostrEvent, NostrProfile, SignedNostrEvent, Supporter } from "./types";
import {
  $,
  amountLabel,
  displayName,
  esc,
  fallbackAvatar,
  formatAmount,
  hexToNpub,
  initialFor,
  isSafeUrl,
  monthKey,
  relTime,
  shortNpub,
} from "./utils";

interface AppState {
  pubkey: string | null;
  npub: string | null;
  profile: NostrProfile | null;
  profiles: Map<string, NostrProfile>;
  supporters: Map<string, Supporter>;
  signer: AppSigner | null;
  bunker: unknown;
  _pendingBunker: { close?: () => void } | null;
}

const state: AppState = {
  pubkey: null,
  npub: null,
  profile: null,
  profiles: new Map(),
  supporters: new Map(),
  signer: null,
  bunker: null,
  _pendingBunker: null,
};

const pool = new SimplePool(CONFIG.relays);

function toast(message: string, kind = "", ms = 3200): void {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast show" + (kind ? " " + kind : "");
  window.clearTimeout((toast as unknown as { _t?: number })._t);
  (toast as unknown as { _t?: number })._t = window.setTimeout(() => {
    el.classList.remove("show");
  }, ms);
}

function getActiveSigner(): AppSigner | { signEvent: (e: NostrEvent) => Promise<SignedNostrEvent>; getPublicKey: () => Promise<string> } | null {
  if (state.signer) return state.signer;
  if (window.nostr && typeof window.nostr.getPublicKey === "function") return window.nostr;
  return null;
}

async function signEventWithActiveSigner(event: NostrEvent): Promise<SignedNostrEvent> {
  const signer = getActiveSigner();
  if (!signer || typeof signer.signEvent !== "function") throw new Error("No signer connected");
  return await signer.signEvent(event);
}

function openLoginModal(): void {
  ($("#amber-panel") as HTMLElement).hidden = true;
  $("#bunker-status").textContent = "";
  $("#amber-status").textContent = "Waiting for Amber to connect…";
  const qr = $("#amber-qr") as HTMLImageElement;
  qr.removeAttribute("src");
  qr.style.display = "none";
  ($("#login-modal") as HTMLElement).hidden = false;
}

function closeLoginModal(): void {
  ($("#login-modal") as HTMLElement).hidden = true;
  if (state._pendingBunker && !state.pubkey) {
    try { state._pendingBunker.close?.(); } catch { /* ignore */ }
    state._pendingBunker = null;
  }
}

function onLoggedIn(): void {
  ($("#logged-out-cta") as HTMLElement).hidden = true;
  ($("#logged-in-cta") as HTMLElement).hidden = false;
  renderIdentity();
  syncSubscribeLink();
}

function onLoggedOut(): void {
  ($("#logged-out-cta") as HTMLElement).hidden = false;
  ($("#logged-in-cta") as HTMLElement).hidden = true;
  syncLoginButton();
}

function syncLoginButton(): void {
  const txt = $("#login-btn-text");
  if (state.pubkey) {
    txt.textContent = "Log out (" + shortNpub(state.npub, 8, 4) + ")";
  } else {
    txt.textContent = "Log in with Nostr";
  }
}

function renderIdentity(): void {
  if (!state.pubkey) return;
  const profile = state.profile || state.profiles.get(state.pubkey) || null;
  $("#you-name").textContent = displayName(profile, state.npub);
  $("#you-npub").textContent = shortNpub(state.npub, 14, 8);
  const avatar = $("#you-avatar") as HTMLImageElement;
  const pic = profile && isSafeUrl(profile.picture) ? profile.picture : "";
  if (pic) {
    avatar.src = pic;
    avatar.onerror = () => {
      avatar.onerror = null;
      avatar.src = fallbackAvatar(state.npub);
    };
  } else {
    avatar.src = fallbackAvatar(state.npub);
  }
}

function renderConfig(): void {
  $("#display-amount").textContent = formatAmount(CONFIG.amount, CONFIG.currency);
  $("#display-unit").textContent = (CONFIG.currency === "USD" ? "USD" : "sats") + " / month";
  $("#inline-amount").textContent = amountLabel(CONFIG.amount, CONFIG.currency);
  $("#inline-recipient").textContent = CONFIG.recipient;
  syncSubscribeLink();
}

function setAmount(amount: string | number, currency: string): void {
  CONFIG.amount = Number(amount);
  CONFIG.currency = currency === "SATS" ? "SATS" : "USD";
  document.querySelectorAll<HTMLButtonElement>(".amount-pill").forEach((btn) => {
    const on = Number(btn.dataset.amount) === CONFIG.amount && btn.dataset.currency === CONFIG.currency;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  renderConfig();
}

function buildZapPlannerUrl(): string {
  const base = CONFIG.zapPlannerBase.replace(/\/+$/, "") + "/confirm";
  const params = new URLSearchParams();
  params.set("amount", String(CONFIG.amount));
  params.set("recipient", CONFIG.recipient);
  params.set("timeframe", "30d");
  params.set("comment", CONFIG.message);
  if (CONFIG.currency && CONFIG.currency !== "SATS") params.set("currency", CONFIG.currency);
  if (state.npub) {
    const payer = { name: displayName(state.profile, state.npub), pubkey: state.pubkey, nostr: state.npub };
    params.set("payerdata", JSON.stringify(payer));
  }
  params.set("returnUrl", window.location.href.split("#")[0]);
  return base + "?" + params.toString();
}

function syncSubscribeLink(): void {
  const a = $("#subscribe-link") as HTMLAnchorElement;
  a.href = buildZapPlannerUrl();
  $("#inline-amount").textContent = amountLabel(CONFIG.amount, CONFIG.currency);
  $("#inline-recipient").textContent = CONFIG.recipient;
}

async function loginWithExtension(): Promise<void> {
  if (!window.nostr || typeof window.nostr.getPublicKey !== "function") {
    toast("No Nostr extension found. Install Alby, nos2x, or another NIP-07 extension.", "bad", 5000);
    return;
  }
  const btn = $("#login-extension-btn") as HTMLButtonElement;
  btn.disabled = true;
  try {
    const pubkey = await window.nostr.getPublicKey();
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error("Invalid pubkey from extension");
    await finishLogin(pubkey.toLowerCase(), { type: "nip07", signEvent: (e) => window.nostr!.signEvent(e) });
    closeLoginModal();
    toast("Logged in as " + shortNpub(state.npub), "good");
  } catch (e) {
    console.error("Extension login failed", e);
    const msg = e instanceof Error ? e.message : "denied";
    toast("Login failed: " + msg, "bad");
  } finally {
    btn.disabled = false;
  }
}

interface NostrToolsBundle {
  nip46: {
    BunkerSigner: new (
      clientSk: Uint8Array,
      bp: BunkerPointer,
      opts: { pool: unknown },
    ) => {
      connect: () => Promise<void>;
      getPublicKey: () => Promise<string>;
      signEvent: (ev: NostrEvent) => Promise<SignedNostrEvent>;
      nip04Encrypt?: (pk: string, txt: string) => Promise<string>;
      nip04Decrypt?: (pk: string, ct: string) => Promise<string>;
      close: () => void;
    };
  };
  pure: {
    generateSecretKey: () => Uint8Array;
    getPublicKey: (sk: Uint8Array) => string;
    finalizeEvent: (event: NostrEvent, sk: Uint8Array) => SignedNostrEvent;
  };
  poolMod: {
    SimplePool: new () => {
      subscribeMany: (
        relays: string[],
        filters: Record<string, unknown>[],
        handlers: { onevent: (ev: SignedNostrEvent) => void | Promise<void> },
      ) => { close: () => void };
      publish: (relays: string[], event: SignedNostrEvent) => Promise<unknown>[];
      close: (relays: string[]) => void;
    };
  };
  nip44: {
    getConversationKey: (sk: Uint8Array, pk: string) => Uint8Array;
    encrypt: (text: string, key: Uint8Array) => string;
    decrypt: (payload: string, key: Uint8Array) => string;
  };
}

let _nostrTools: NostrToolsBundle | null = null;
async function loadNostrTools(): Promise<NostrToolsBundle> {
  if (_nostrTools) return _nostrTools;
  const [nip46, pure, poolMod, nip44] = await Promise.all([
    import("https://esm.sh/nostr-tools@2.10.4/nip46"),
    import("https://esm.sh/nostr-tools@2.10.4/pure"),
    import("https://esm.sh/nostr-tools@2.10.4/pool"),
    import("https://esm.sh/nostr-tools@2.10.4/nip44"),
  ]);
  _nostrTools = { nip46, pure, poolMod, nip44 } as unknown as NostrToolsBundle;
  return _nostrTools;
}

function makeNostrConnectUri(clientPubkey: string, secret: string): string {
  const params = new URLSearchParams();
  for (const r of ["wss://relay.damus.io", "wss://relay.primal.net", "wss://nos.lol"]) params.append("relay", r);
  params.set("secret", secret);
  params.set("name", "Monthly Coffee");
  params.set("url", window.location.origin + window.location.pathname);
  params.set("perms", "sign_event:30078");
  return "nostrconnect://" + clientPubkey + "?" + params.toString();
}

function parseBunkerUrl(raw: string): BunkerPointer {
  const input = (raw || "").trim();
  const m = input.match(/^bunker:\/\/([0-9a-f]{64})\??(.*)$/i);
  if (!m) throw new Error("Invalid bunker URL. It should look like bunker://<pubkey>?relay=wss://...&secret=...");
  const pubkey = m[1].toLowerCase();
  const params = new URLSearchParams(m[2] || "");
  const relays = params.getAll("relay").map((r) => r.trim()).filter(Boolean);
  const secret = params.get("secret") || "";
  if (relays.length === 0) throw new Error("Bunker URL is missing a relay parameter");
  return { pubkey, relays, secret: secret || null };
}

function waitForNostrConnectResponse(
  poolInstance: { subscribeMany: NostrToolsBundle["poolMod"]["SimplePool"] extends new () => infer P ? P extends { subscribeMany: infer S } ? S : never : never; close: (relays: string[]) => void },
  relays: string[],
  clientPubkey: string,
  clientSk: Uint8Array,
  secret: string,
  nip44: NostrToolsBundle["nip44"],
  pure: NostrToolsBundle["pure"],
  timeoutMs: number,
): Promise<{ remotePubkey: string; relays: string[]; secret: string }> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      try { sub.close(); } catch { /* ignore */ }
      try { (poolInstance as { close: (r: string[]) => void }).close(relays); } catch { /* ignore */ }
      fn();
    };
    const timer = window.setTimeout(() => {
      finish(() => reject(new Error("Timed out waiting for Amber. Approve the connection in Amber, or paste a bunker:// URL instead.")));
    }, timeoutMs || 120000);

    const sub = (poolInstance as unknown as { subscribeMany: (relays: string[], filters: Record<string, unknown>[], handlers: { onevent: (ev: SignedNostrEvent) => Promise<void> }) => { close: () => void } }).subscribeMany(
      relays,
      [{ kinds: [24133], "#p": [clientPubkey], since: Math.floor(Date.now() / 1000) - 30 }],
      {
        async onevent(ev: SignedNostrEvent) {
          if (done) return;
          try {
            const convKey = nip44.getConversationKey(clientSk, ev.pubkey);
            const plain = nip44.decrypt(ev.content, convKey);
            const msg = JSON.parse(plain) as { method?: string; id?: string; result?: string; params?: string[] };
            if (!msg) return;
            if (msg.method === "connect") {
              try {
                const reply = JSON.stringify({ id: msg.id, result: secret || "ack", error: null });
                const enc = nip44.encrypt(reply, convKey);
                const replyEv = pure.finalizeEvent({
                  kind: 24133,
                  created_at: Math.floor(Date.now() / 1000),
                  tags: [["p", ev.pubkey]],
                  content: enc,
                  pubkey: pure.getPublicKey(clientSk),
                }, clientSk);
                await Promise.any((poolInstance as unknown as { publish: (relays: string[], event: SignedNostrEvent) => Promise<unknown>[] }).publish(relays, replyEv));
              } catch (e) {
                console.warn("ack reply failed", e);
              }
              finish(() => resolve({ remotePubkey: ev.pubkey, relays, secret: (msg.params && msg.params[1]) || secret }));
              return;
            }
            if (msg.result === secret || msg.result === "ack" || msg.result === "pong") {
              finish(() => resolve({ remotePubkey: ev.pubkey, relays, secret }));
            }
          } catch {
            /* ignore unrelated/undecryptable events */
          }
        },
      },
    );
  });
}

async function connectWithBunkerPointer(bp: BunkerPointer, clientSk: Uint8Array, opts: { sendConnect?: boolean } = {}): Promise<string> {
  const { nip46, poolMod } = await loadNostrTools();
  const p = new poolMod.SimplePool();
  const bunker = new nip46.BunkerSigner(clientSk, bp, { pool: p });
  if (opts.sendConnect) {
    try { await bunker.connect(); } catch (e) { console.warn("bunker.connect() failed, continuing:", e); }
  }
  let pubkey = "";
  try {
    pubkey = await bunker.getPublicKey();
  } catch (e) {
    if (!opts.sendConnect) {
      try { await bunker.connect(); } catch { /* ignore */ }
      pubkey = await bunker.getPublicKey();
    } else {
      throw e;
    }
  }
  if (!/^[0-9a-f]{64}$/i.test(pubkey || "")) throw new Error("Invalid pubkey from signer");
  state.bunker = bunker;
  state.signer = {
    type: "nip46",
    getPublicKey: () => bunker.getPublicKey(),
    signEvent: (ev) => bunker.signEvent(ev),
    nip04Encrypt: bunker.nip04Encrypt?.bind(bunker),
    nip04Decrypt: bunker.nip04Decrypt?.bind(bunker),
    close: () => {
      try { bunker.close(); p.close(bp.relays); } catch { /* ignore */ }
    },
  };
  try {
    localStorage.setItem("mc_bunker", JSON.stringify({
      clientSecretKey: Array.from(clientSk),
      bp: { pubkey: bp.pubkey, relays: bp.relays || [], secret: bp.secret || null },
    }));
  } catch { /* ignore */ }
  return pubkey.toLowerCase();
}

async function loginWithAmber(): Promise<void> {
  const panel = $("#amber-panel") as HTMLElement;
  const status = $("#amber-status");
  const openLink = $("#amber-open-link") as HTMLAnchorElement;
  panel.hidden = false;
  status.textContent = "Preparing connection…";
  try {
    const { pure, poolMod, nip44 } = await loadNostrTools();
    const clientSk = pure.generateSecretKey();
    const clientPubkey = pure.getPublicKey(clientSk);
    const secret = Math.random().toString(36).slice(2, 14);
    const uri = makeNostrConnectUri(clientPubkey, secret);
    const relays = ["wss://relay.damus.io", "wss://relay.primal.net", "wss://nos.lol"];

    ($("#amber-uri-input") as HTMLInputElement).value = uri;
    const intent = "intent:" + uri + "#Intent;scheme=nostrconnect;package=com.greenart7c3.nostrsigner;S.browser_fallback_url=" + encodeURIComponent(window.location.href) + ";end";
    const isAndroid = /Android/i.test(navigator.userAgent);
    openLink.href = isAndroid ? intent : uri;
    openLink.onclick = null;

    const qr = $("#amber-qr") as HTMLImageElement;
    qr.src = "https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=" + encodeURIComponent(uri);
    qr.style.display = "block";
    status.textContent = "Tap 'Open Amber' on your Android phone (with Amber installed), approve the connection, then return here. Keep this page open.";
    $("#bunker-status").textContent = "If Amber doesn't auto-connect, copy the bunker URL from Amber and paste it here, then press Connect.";

    const p = new poolMod.SimplePool();
    const response = await waitForNostrConnectResponse(p as unknown as Parameters<typeof waitForNostrConnectResponse>[0], relays, clientPubkey, clientSk, secret, nip44, pure, 120000);
    status.textContent = "Amber approved. Finishing connection…";

    const bp: BunkerPointer = { pubkey: response.remotePubkey, relays, secret: response.secret || secret };
    const pubkey = await connectWithBunkerPointer(bp, clientSk, { sendConnect: false });
    await finishLogin(pubkey, state.signer as AppSigner);
    closeLoginModal();
    toast("Connected with Amber as " + shortNpub(state.npub), "good");
  } catch (e) {
    console.error("Amber/NIP-46 login failed", e);
    const msg = e instanceof Error ? e.message : "error";
    status.textContent = "Connection failed: " + msg + " — you can also paste a bunker:// URL below.";
    toast("Amber connection failed. Try pasting a bunker:// URL.", "bad", 5000);
  }
}

async function loginWithBunkerUrl(): Promise<void> {
  const raw = (($("#bunker-input") as HTMLInputElement).value || "").trim();
  const status = $("#bunker-status");
  if (!raw.startsWith("bunker://")) {
    status.textContent = "Enter a bunker:// URL (from Amber: copy bunker URL).";
    return;
  }
  const btn = $("#bunker-connect-btn") as HTMLButtonElement;
  btn.disabled = true;
  status.textContent = "Connecting…";
  try {
    const { pure } = await loadNostrTools();
    const clientSk = pure.generateSecretKey();
    const bp = parseBunkerUrl(raw);
    const pubkey = await connectWithBunkerPointer(bp, clientSk, { sendConnect: true });
    await finishLogin(pubkey, state.signer as AppSigner);
    closeLoginModal();
    toast("Connected as " + shortNpub(state.npub), "good");
  } catch (e) {
    console.error("Bunker login failed", e);
    const msg = e instanceof Error ? e.message : "error";
    status.textContent = "Failed: " + msg;
    toast("Bunker connection failed: " + msg, "bad", 5000);
  } finally {
    btn.disabled = false;
  }
}

async function restoreBunkerSession(): Promise<boolean> {
  const raw = localStorage.getItem("mc_bunker");
  if (!raw) return false;
  try {
    const saved = JSON.parse(raw) as { clientSecretKey?: number[]; bp?: BunkerPointer };
    if (!saved || !saved.bp || !saved.bp.pubkey || !Array.isArray(saved.clientSecretKey)) return false;
    const { nip46, poolMod } = await loadNostrTools();
    const clientSk = Uint8Array.from(saved.clientSecretKey);
    const p = new poolMod.SimplePool();
    const bunker = new nip46.BunkerSigner(clientSk, saved.bp, { pool: p });
    try { await bunker.connect(); } catch (e) { console.warn("restore connect failed", e); }
    const pubkey = await bunker.getPublicKey();
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error("bad pubkey");
    state.bunker = bunker;
    state.signer = {
      type: "nip46",
      getPublicKey: () => bunker.getPublicKey(),
      signEvent: (ev) => bunker.signEvent(ev),
      close: () => { try { bunker.close(); } catch { /* ignore */ } },
    };
    await finishLogin(pubkey.toLowerCase(), state.signer, { silent: true });
    return true;
  } catch (e) {
    console.warn("Could not restore bunker session", e);
    localStorage.removeItem("mc_bunker");
    return false;
  }
}

async function finishLogin(pubkey: string, signer: AppSigner, opts: { silent?: boolean } = {}): Promise<void> {
  state.pubkey = pubkey.toLowerCase();
  state.npub = hexToNpub(state.pubkey);
  if (signer) state.signer = signer;
  localStorage.setItem("mc_pubkey", state.pubkey);
  localStorage.setItem("mc_npub", state.npub);
  onLoggedIn();
  void fetchProfiles([state.pubkey]).then(() => {
    state.profile = state.profiles.get(state.pubkey as string) || null;
    renderIdentity();
    syncSubscribeLink();
  });
  if (!opts.silent) syncLoginButton();
}

function logout(): void {
  try { state.signer?.close?.(); } catch { /* ignore */ }
  state.pubkey = null;
  state.npub = null;
  state.profile = null;
  state.signer = null;
  state.bunker = null;
  localStorage.removeItem("mc_pubkey");
  localStorage.removeItem("mc_npub");
  localStorage.removeItem("mc_bunker");
  onLoggedOut();
  toast("Logged out.");
}

function upsertSupporterEvent(ev: NostrEvent): void {
  if (!ev || !/^[0-9a-f]{64}$/i.test(ev.pubkey || "")) return;
  const pubkey = ev.pubkey.toLowerCase();
  const d = (ev.tags || []).find((t) => t[0] === "d");
  if (!d || d[1] !== CONFIG.supporterDTag) return;

  const existing = state.supporters.get(pubkey);
  if (existing && existing.created_at >= ev.created_at) return;

  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(ev.content || "{}") as Record<string, unknown>; } catch { meta = {}; }

  state.supporters.set(pubkey, {
    pubkey,
    npub: hexToNpub(pubkey),
    created_at: ev.created_at,
    amount: Number(meta.amount || (ev.tags.find((t) => t[0] === "amount") || [])[1] || CONFIG.amount),
    month: typeof meta.month === "string" ? meta.month : monthKey(ev.created_at),
    nameHint: typeof meta.name === "string" ? meta.name : "",
  });
}

function loadSupporters(): void {
  updateRelayStatus(pool);
  const grid = $("#supporters-grid");
  grid.setAttribute("aria-busy", "true");

  const seen = new Set<string>();
  pool.sub(
    [{ kinds: [CONFIG.supporterKind], "#d": [CONFIG.supporterDTag], limit: 500 }],
    {
      onEvent: (ev) => {
        if (!ev || (ev.id && seen.has(ev.id))) return;
        if (ev.id) seen.add(ev.id);
        upsertSupporterEvent(ev);
      },
      onEose: () => {
        grid.setAttribute("aria-busy", "false");
        const pubkeys = [...state.supporters.keys()];
        if (pubkeys.length === 0) {
          renderSupporters();
          return;
        }
        void fetchProfiles(pubkeys).then(renderSupporters);
        renderSupporters();
      },
    },
  );

  window.setTimeout(() => {
    grid.setAttribute("aria-busy", "false");
    renderSupporters();
  }, 5500);
}

function fetchProfiles(pubkeys: string[]): Promise<void> {
  const missing = [...new Set(pubkeys)].filter((pk) => /^[0-9a-f]{64}$/i.test(pk));
  if (missing.length === 0) return Promise.resolve();

  return new Promise((resolve) => {
    const done = () => resolve();
    const timer = window.setTimeout(done, 5000);
    const latest = new Map<string, number>();
    pool.sub(
      [{ kinds: [0], authors: missing, limit: missing.length }],
      {
        onEvent: (ev) => {
          if (!ev || ev.kind !== 0 || !/^[0-9a-f]{64}$/i.test(ev.pubkey || "")) return;
          const pk = ev.pubkey.toLowerCase();
          const prev = latest.get(pk) || 0;
          if (ev.created_at < prev) return;
          latest.set(pk, ev.created_at);
          try {
            const content = JSON.parse(ev.content || "{}") as NostrProfile;
            if (content && typeof content === "object") state.profiles.set(pk, content);
          } catch { /* ignore bad profile */ }
        },
        onEose: () => {
          window.clearTimeout(timer);
          done();
        },
      },
    );
  });
}

function getActiveSupporters(): Supporter[] {
  const cutoff = Math.floor(Date.now() / 1000) - (CONFIG.activeDays * 86400);
  const list = [...state.supporters.values()].filter((s) => s.created_at >= cutoff);
  list.sort((a, b) => b.created_at - a.created_at);
  return list;
}

function supporterCardHtml(s: Supporter): string {
  const profile = state.profiles.get(s.pubkey) || null;
  const name = displayName(profile, s.npub) || s.nameHint || shortNpub(s.npub, 12, 6);
  const about = profile && (profile.about || profile.nip05 || "") ? String(profile.about || profile.nip05) : "";
  const aboutShort = about.length > 60 ? about.slice(0, 57) + "…" : about;
  const picture = profile && isSafeUrl(profile.picture) ? profile.picture : "";
  const initial = initialFor(profile, s.npub);
  const profileUrl = "https://njump.me/" + encodeURIComponent(s.npub);
  const when = relTime(s.created_at);

  const avatarInner = picture
    ? `<img class="supporter-avatar" src="${esc(picture)}" alt="${esc(name)}" loading="lazy" decoding="async"
         data-fallback="1" data-initial="${esc(initial)}" />`
    : `<div class="supporter-avatar-fallback" aria-hidden="true">${esc(initial.toUpperCase())}</div>`;

  return `
    <a class="supporter-card" href="${esc(profileUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(name)} on Nostr">
      <div class="supporter-avatar-wrap">
        ${avatarInner}
        <span class="supporter-badge" aria-hidden="true" title="Monthly supporter">☕</span>
      </div>
      <div class="supporter-info">
        <div class="supporter-name">${esc(name)}</div>
        <div class="supporter-about">${esc(aboutShort || "Monthly coffee supporter")}</div>
        <div class="supporter-meta">
          <span class="status-live" aria-hidden="true"></span>
          <span>active · ${esc(when)}</span>
        </div>
      </div>
    </a>`;
}

function renderSupporters(): void {
  const grid = $("#supporters-grid");
  const empty = $("#supporters-empty") as HTMLElement;
  const list = getActiveSupporters();

  grid.querySelectorAll(".skeleton-card").forEach((n) => n.remove());
  $("#supporter-count").textContent = list.length + " supporter" + (list.length === 1 ? "" : "s");

  if (list.length === 0) {
    grid.innerHTML = "";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  grid.innerHTML = list.map((s) => supporterCardHtml(s)).join("");

  grid.querySelectorAll<HTMLImageElement>("img.supporter-avatar[data-fallback]").forEach((img) => {
    img.addEventListener("error", () => {
      const fallback = img.getAttribute("data-fallback");
      if (!fallback) return;
      const wrap = img.parentElement;
      if (!wrap) return;
      img.remove();
      const div = document.createElement("div");
      div.className = "supporter-avatar-fallback";
      div.textContent = (img.getAttribute("data-initial") || "?").toUpperCase();
      wrap.insertBefore(div, wrap.firstChild);
    }, { once: true });
  });
}

async function claimSupporterSpot(): Promise<void> {
  if (!state.pubkey) { toast("Log in with Nostr first.", "bad"); return; }
  const signer = getActiveSigner();
  if (!signer || typeof signer.signEvent !== "function") {
    toast("Your Nostr signer cannot sign events.", "bad"); return;
  }
  const btn = $("#claim-btn") as HTMLButtonElement;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-icon" aria-hidden="true">…</span> Publishing…';
  try {
    const now = Math.floor(Date.now() / 1000);
    const content = JSON.stringify({
      npub: state.npub,
      name: displayName(state.profile, state.npub),
      amount: CONFIG.amount,
      currency: CONFIG.currency,
      period: "monthly",
      month: monthKey(now),
      message: "Monthly coffee supporter ☕",
    });
    const event: NostrEvent = {
      kind: CONFIG.supporterKind,
      created_at: now,
      tags: [
        ["d", CONFIG.supporterDTag],
        ["amount", String(CONFIG.amount)],
        ["currency", CONFIG.currency],
        ["period", "monthly"],
        ["recipient", CONFIG.recipient],
      ],
      content,
      pubkey: state.pubkey,
    };
    const signed = await signEventWithActiveSigner(event);
    if (!signed || !signed.id || !signed.sig || signed.pubkey !== state.pubkey) {
      throw new Error("Extension returned an invalid signed event");
    }
    updateRelayStatus(pool);
    const results = await pool.publish(signed);
    const okCount = results.filter((r) => r.ok).length;
    if (okCount === 0) {
      const reasons = results.map((r) => r.reason).filter(Boolean).join("; ");
      throw new Error("No relay accepted the event" + (reasons ? ": " + reasons : ""));
    }
    upsertSupporterEvent(signed);
    renderSupporters();
    toast("You're on the wall! Thanks for the coffee. (" + okCount + " relay" + (okCount === 1 ? "" : "s") + ")", "good", 5000);
    void fetchProfiles([state.pubkey]).then(renderSupporters);
  } catch (e) {
    console.error("Claim failed", e);
    const msg = e instanceof Error ? e.message : "unknown error";
    toast("Could not publish: " + msg, "bad", 5000);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span class="btn-icon" aria-hidden="true">✦</span> I subscribed — feature my profile';
  }
}

async function restoreSession(): Promise<void> {
  if (localStorage.getItem("mc_bunker")) {
    const ok = await restoreBunkerSession();
    if (ok) return;
  }
  const pk = localStorage.getItem("mc_pubkey");
  const npub = localStorage.getItem("mc_npub");
  if (pk && /^[0-9a-f]{64}$/i.test(pk)) {
    state.pubkey = pk.toLowerCase();
    state.npub = npub && npub.startsWith("npub1") ? npub : hexToNpub(state.pubkey);
    if (window.nostr) state.signer = { type: "nip07", signEvent: (e) => window.nostr!.signEvent(e) };
    onLoggedIn();
    void fetchProfiles([state.pubkey]).then(() => {
      state.profile = state.profiles.get(state.pubkey as string) || null;
      renderIdentity();
      syncSubscribeLink();
    });
  } else {
    onLoggedOut();
  }
}

function bindUi(): void {
  $("#login-btn").addEventListener("click", () => {
    if (state.pubkey) { logout(); return; }
    openLoginModal();
  });
  $("#hero-login-btn").addEventListener("click", openLoginModal);
  $("#logout-btn").addEventListener("click", logout);

  $("#login-modal-close").addEventListener("click", closeLoginModal);
  $("#login-modal-backdrop").addEventListener("click", closeLoginModal);
  $("#login-extension-btn").addEventListener("click", () => { void loginWithExtension(); });
  $("#login-amber-btn").addEventListener("click", () => { void loginWithAmber(); });
  $("#login-bunker-btn").addEventListener("click", () => {
    ($("#amber-panel") as HTMLElement).hidden = false;
    ($("#bunker-input") as HTMLInputElement).focus();
  });
  $("#bunker-connect-btn").addEventListener("click", () => { void loginWithBunkerUrl(); });
  $("#bunker-input").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      e.preventDefault();
      void loginWithBunkerUrl();
    }
  });
  $("#amber-copy-btn").addEventListener("click", async () => {
    const v = ($("#amber-uri-input") as HTMLInputElement).value;
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      toast("Connection URI copied", "good");
    } catch {
      ($("#amber-uri-input") as HTMLInputElement).select();
      document.execCommand("copy");
      toast("Connection URI copied", "good");
    }
  });
  $("#claim-btn").addEventListener("click", () => { void claimSupporterSpot(); });
  $("#refresh-btn").addEventListener("click", () => {
    toast("Refreshing supporters…");
    loadSupporters();
  });

  document.querySelectorAll<HTMLButtonElement>(".amount-pill").forEach((btn) => {
    btn.addEventListener("click", () => setAmount(btn.dataset.amount || "5", btn.dataset.currency || "USD"));
  });

  $("#subscribe-link").addEventListener("pointerdown", syncSubscribeLink);
  $("#subscribe-link").addEventListener("focus", syncSubscribeLink);
}

function main(): void {
  renderConfig();
  bindUi();
  void restoreSession();
  updateRelayStatus(pool);
  loadSupporters();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main);
else main();
