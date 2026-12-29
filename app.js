/* ==========================================================================
 * Monthly Coffee — Nostr login + ZapPlanner subscription + supporter wall
 * --------------------------------------------------------------------------
 * - Login: NIP-07 browser extension (window.nostr.getPublicKey / signEvent)
 * - Profiles: fetched from Nostr relays (kind 0)
 * - Subscription: link to ZapPlanner /confirm (NWC-powered recurring payment)
 * - Supporter wall: public kind 30078 events (d = "monthly-coffee-supporter")
 *   signed by each supporter, containing their npub + month + amount.
 *   This lets supporters "claim" their spot after subscribing.
 * ========================================================================== */

/* ------------------------------ CONFIG ----------------------------------- */
// >>> EDIT THESE to make the page yours <<<
const CONFIG = {
  // Lightning address that receives the monthly coffee payments
  recipient: "funwithfreedomtech@breez.cash",

  // Default amount (5 USD worth of Bitcoin). Options are selectable in the UI.
  amount: 5,
  currency: "USD", // "USD" or "SATS"

  // Shown in the ZapPlanner comment
  message: "Monthly coffee ☕ (funwithfreedomtech.com)",

  // Where ZapPlanner is hosted
  zapPlannerBase: "https://zapplanner.albylabs.com",

  // Relays to read/write supporter events and profiles
  relays: [
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://relay.primal.net",
    "wss://relay.nostr.band",
    "wss://purplepag.es",
  ],

  // Nostr event kind for the public supporter badge (parameterized replaceable)
  supporterKind: 30078,
  supporterDTag: "monthly-coffee-supporter",

  // A supporter is considered "active" if their badge is within this many days
  activeDays: 35,
};

/* ----------------------------- Bech32 (npub) ----------------------------- */
const BECH32_CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_MAP = {};
for (let i = 0; i < BECH32_CHARS.length; i++) BECH32_MAP[BECH32_CHARS[i]] = i;

function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function bech32HrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}
function convertBits(data, fromBits, toBits, pad) {
  let acc = 0, bits = 0;
  const out = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) { bits -= toBits; out.push((acc >> bits) & maxv); }
  }
  if (pad) { if (bits > 0) out.push((acc << (toBits - bits)) & maxv); }
  else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv)) throw new Error("invalid padding");
  return out;
}
function bech32Encode(hrp, data) {
  const values = bech32HrpExpand(hrp).concat(data);
  const polymod = bech32Polymod(values.concat([0, 0, 0, 0, 0, 0])) ^ 1;
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >> (5 * (5 - i))) & 31);
  return hrp + "1" + data.concat(checksum).map((d) => BECH32_CHARS[d]).join("");
}
function hexToNpub(hex) {
  const bytes = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bech32Encode("npub", convertBits(bytes, 8, 5, true));
}
function shortNpub(npub, a = 10, b = 6) {
  if (!npub || npub.length <= a + b + 3) return npub || "";
  return npub.slice(0, a) + "…" + npub.slice(-b);
}

/* ------------------------------ Helpers ---------------------------------- */
const $ = (s) => document.querySelector(s);
const esc = (str) =>
  String(str ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function fmtSats(n) {
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 });
}
function monthKey(tsSec) {
  const d = new Date(tsSec * 1000);
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
}
function relTime(tsSec) {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - tsSec));
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 86400 * 30) return Math.floor(s / 86400) + "d ago";
  return new Date(tsSec * 1000).toLocaleDateString(undefined, { month: "short", year: "numeric" });
}
function isSafeUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u);
}
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || "Timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function displayName(profile, npub) {
  const p = profile || {};
  const name = (p.display_name || p.displayName || p.name || "").trim();
  return name || shortNpub(npub, 12, 6);
}
function initialFor(profile, npub) {
  const name = (profile?.display_name || profile?.displayName || profile?.name || "").trim();
  return (name || npub || "?").replace(/^npub1/, "").slice(0, 1) || "?";
}

/* -------------------------------- State ---------------------------------- */
const state = {
  pubkey: null,      // hex
  npub: null,
  profile: null,     // kind 0 content for logged-in user
  profiles: new Map(), // pubkey hex -> profile object
  supporters: new Map(), // pubkey hex -> supporter event info
  signer: null,      // { type: 'nip07'|'nip46', getPublicKey, signEvent, nip04?, close? }
  bunker: null,      // nostr-tools BunkerSigner when using NIP-46/Amber
};

/* ----------------------------- Nostr relay pool -------------------------- */
/**
 * Minimal relay pool (no deps). Enough for REQ + publish + await OK.
 */
class SimplePool {
  constructor(urls) {
    this.urls = [...new Set(urls)];
    this.sockets = new Map(); // url -> { ws, ready, queue }
  }

  _socket(url) {
    let entry = this.sockets.get(url);
    if (entry && (entry.ws.readyState === 0 || entry.ws.readyState === 1)) return entry;
    const ws = new WebSocket(url);
    entry = { ws, ready: false, queue: [], okWaiters: new Map(), subs: new Map() };
    ws.addEventListener("open", () => {
      entry.ready = true;
      for (const msg of entry.queue) ws.send(msg);
      entry.queue = [];
      updateRelayStatus();
    });
    ws.addEventListener("close", () => { entry.ready = false; updateRelayStatus(); });
    ws.addEventListener("error", () => { entry.ready = false; updateRelayStatus(); });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!Array.isArray(msg)) return;
      if (msg[0] === "OK") {
        const [, id, ok, reason] = msg;
        const waiter = entry.okWaiters.get(id);
        if (waiter) { entry.okWaiters.delete(id); waiter({ ok, reason: reason || "" }); }
      }
      if (msg[0] === "EVENT") {
        const sub = entry.subs.get(msg[1]);
        if (sub && sub.onEvent) sub.onEvent(msg[2], url);
      }
      if (msg[0] === "EOSE") {
        const sub = entry.subs.get(msg[1]);
        if (sub && sub.onEose) sub.onEose(url);
      }
    });
    this.sockets.set(url, entry);
    return entry;
  }

  _send(url, obj) {
    const entry = this._socket(url);
    const data = JSON.stringify(obj);
    if (entry.ready && entry.ws.readyState === 1) entry.ws.send(data);
    else entry.queue.push(data);
  }

  sub(filters, { onEvent, onEose }) {
    const subId = "sub_" + Math.random().toString(36).slice(2, 10);
    const eoseSeen = new Set();
    let eoseFired = false;
    const maybeEose = () => { if (eoseFired) return; eoseFired = true; if (onEose) onEose(); };
    for (const url of this.urls) {
      const entry = this._socket(url);
      entry.subs.set(subId, {
        onEvent: (ev, u) => onEvent && onEvent(ev, u),
        onEose: (u) => { eoseSeen.add(u); if (eoseSeen.size >= this.urls.length) maybeEose(); },
      });
      this._send(url, ["REQ", subId, ...filters]);
    }
    setTimeout(maybeEose, 5000);
    return {
      close: () => {
        for (const url of this.urls) {
          const entry = this.sockets.get(url);
          if (!entry) continue;
          entry.subs.delete(subId);
          if (entry.ws.readyState === 1) { try { entry.ws.send(JSON.stringify(["CLOSE", subId])); } catch {} }
        }
      },
    };
  }

  publish(event) {
    const results = [];
    for (const url of this.urls) {
      results.push(new Promise((resolve) => {
        const entry = this._socket(url);
        const timer = setTimeout(() => {
          entry.okWaiters.delete(event.id);
          resolve({ url, ok: false, reason: "timeout" });
        }, 6000);
        entry.okWaiters.set(event.id, (r) => { clearTimeout(timer); resolve({ url, ...r }); });
        this._send(url, ["EVENT", event]);
      }));
    }
    return Promise.all(results);
  }

  status() {
    let open = 0;
    for (const url of this.urls) {
      const e = this.sockets.get(url);
      if (e && e.ready && e.ws.readyState === 1) open++;
    }
    return { open, total: this.urls.length };
  }
}

const pool = new SimplePool(CONFIG.relays);

function updateRelayStatus() {
  const el = $("#relay-status");
  const txt = $("#relay-status-text");
  const { open, total } = pool.status();
  if (open === 0) {
    el.dataset.state = "connecting";
    txt.textContent = "connecting…";
  } else {
    el.dataset.state = "ok";
    txt.textContent = open + "/" + total + " relays";
  }
}

/* ------------------------------ Login / Signers -------------------------- */
function getActiveSigner() {
  if (state.signer) return state.signer;
  if (window.nostr && typeof window.nostr.getPublicKey === "function") return window.nostr;
  return null;
}

async function signEventWithActiveSigner(event) {
  const signer = getActiveSigner();
  if (!signer || typeof signer.signEvent !== "function") throw new Error("No signer connected");
  return await signer.signEvent(event);
}

function openLoginModal() {
  $("#amber-panel").hidden = true;
  $("#bunker-status").textContent = "";
  $("#amber-status").textContent = "Waiting for Amber to connect…";
  const qr = $("#amber-qr"); if (qr) { qr.removeAttribute("src"); qr.style.display = "none"; }
  $("#login-modal").hidden = false;
}
function closeLoginModal() {
  $("#login-modal").hidden = true;
  // if a pending amber connect was never completed, close it
  if (state._pendingBunker && !state.pubkey) {
    try { state._pendingBunker.close(); } catch {}
    state._pendingBunker = null;
  }
}

async function loginWithExtension() {
  if (!window.nostr || typeof window.nostr.getPublicKey !== "function") {
    toast("No Nostr extension found. Install Alby, nos2x, or another NIP-07 extension.", "bad", 5000);
    return;
  }
  const btn = $("#login-extension-btn");
  btn.disabled = true;
  try {
    const pubkey = await window.nostr.getPublicKey();
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error("Invalid pubkey from extension");
    await finishLogin(pubkey.toLowerCase(), { type: "nip07" });
    closeLoginModal();
    toast("Logged in as " + shortNpub(state.npub), "good");
  } catch (e) {
    console.error("Extension login failed", e);
    toast("Login failed: " + (e && e.message ? e.message : "denied"), "bad");
  } finally {
    btn.disabled = false;
  }
}

/* --------------------------- NIP-46 / Amber ------------------------------ */
let _nostrTools = null;
async function loadNostrTools() {
  if (_nostrTools) return _nostrTools;
  // Use non-bundled imports so nip46/pool/pure share the same module instances.
  const [nip46, pure, poolMod, nip44] = await Promise.all([
    import("https://esm.sh/nostr-tools@2.10.4/nip46"),
    import("https://esm.sh/nostr-tools@2.10.4/pure"),
    import("https://esm.sh/nostr-tools@2.10.4/pool"),
    import("https://esm.sh/nostr-tools@2.10.4/nip44"),
  ]);
  _nostrTools = { nip46, pure, poolMod, nip44 };
  return _nostrTools;
}

function makeNostrConnectUri(clientPubkey, secret) {
  const params = new URLSearchParams();
  for (const r of ["wss://relay.damus.io", "wss://relay.primal.net", "wss://nos.lol"]) params.append("relay", r);
  params.set("secret", secret);
  params.set("name", "Monthly Coffee");
  params.set("url", window.location.origin + window.location.pathname);
  params.set("perms", "sign_event:30078");
  return "nostrconnect://" + clientPubkey + "?" + params.toString();
}

function parseBunkerUrl(raw) {
  const input = (raw || "").trim();
  const m = input.match(/^bunker:\/\/([0-9a-f]{64})\??(.*)$/i);
  if (!m) throw new Error("Invalid bunker URL. It should look like bunker://<pubkey>?relay=wss://...&secret=...");
  const pubkey = m[1].toLowerCase();
  const params = new URLSearchParams(m[2] || "");
  const relays = params.getAll("relay").map((r) => r.trim()).filter(Boolean);
  const secret = params.get("secret") || "";
  if (relays.length === 0) throw new Error("Bunker URL is missing a relay parameter");
  // Amber can run a private relay on the phone itself. Other apps can reach it, a browser page cannot.
  const isLoopback = (r) => /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(r);
  if (relays.every(isLoopback)) {
    throw new Error("This bunker URL only uses Amber's local relay, which a browser cannot reach. In Amber, turn off the local bunker relay setting and copy a new bunker:// URL.");
  }
  return { pubkey, relays, secret };
}

function waitForNostrConnectResponse(pool, relays, clientPubkey, clientSk, secret, nip44, pure, timeoutMs) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sub.close(); } catch {}
      try { pool.close(relays); } catch {}
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error("Timed out waiting for Amber. Approve the connection in Amber, or paste a bunker:// URL instead.")));
    }, timeoutMs || 120000);

    const sub = pool.subscribeMany(relays, [{ kinds: [24133], "#p": [clientPubkey], since: Math.floor(Date.now() / 1000) - 30 }], {
      async onevent(ev) {
        if (done) return;
        try {
          const convKey = nip44.getConversationKey(clientSk, ev.pubkey);
          const plain = nip44.decrypt(ev.content, convKey);
          const msg = JSON.parse(plain);
          if (!msg) return;
          // Amber may send a connect request; reply with ack so it can proceed.
          if (msg.method === "connect") {
            try {
              const reply = JSON.stringify({ id: msg.id, result: "ack", error: null });
              const enc = nip44.encrypt(reply, convKey);
              const replyEv = pure.finalizeEvent({
                kind: 24133,
                created_at: Math.floor(Date.now() / 1000),
                tags: [["p", ev.pubkey]],
                content: enc,
              }, clientSk);
              await Promise.any(pool.publish(relays, replyEv));
            } catch (e) { console.warn("ack reply failed", e); }
            finish(() => resolve({ remotePubkey: ev.pubkey, relays, secret: (msg.params && msg.params[1]) || secret }));
            return;
          }
          // Response-style ack
          if (msg.result === secret || msg.result === "ack" || msg.result === "pong") {
            finish(() => resolve({ remotePubkey: ev.pubkey, relays, secret }));
          }
        } catch (e) {
          // ignore unrelated/undecryptable events
        }
      },
    });
  });
}

async function connectWithBunkerPointer(bp, clientSk, opts = {}) {
  const { nip46, poolMod } = await loadNostrTools();
  const pool = new poolMod.SimplePool();
  // Open the relay sockets *before* the signer subscribes. nostr-tools does not
  // re-subscribe when a relay connects late or drops, so on a slow mobile link the
  // requests could go out while the replies are never heard (stuck on "Connecting…").
  await Promise.allSettled((bp.relays || []).map((r) => pool.ensureRelay(r)));
  const bunker = new nip46.BunkerSigner(clientSk, bp, { pool });
  const connectTimeout = "Timed out reaching your signer's relays. Check your connection and try again.";
  // For a pasted bunker:// URL we must send connect. For nostrconnect:// flow
  // where Amber already approved, skip connect() (we already got the response).
  if (opts.sendConnect) {
    try { await withTimeout(bunker.connect(), 20000, connectTimeout); } catch (e) { console.warn("bunker.connect() failed, continuing:", e); }
  }
  let pubkey = "";
  try {
    pubkey = await withTimeout(bunker.getPublicKey(), 20000, connectTimeout);
  } catch (e) {
    // Some signers need a connect first
    if (!opts.sendConnect) {
      try { await withTimeout(bunker.connect(), 20000, connectTimeout); } catch {}
      pubkey = await withTimeout(bunker.getPublicKey(), 20000, connectTimeout);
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
    nip04Encrypt: (pk, txt) => bunker.nip04Encrypt(pk, txt),
    nip04Decrypt: (pk, ct) => bunker.nip04Decrypt(pk, ct),
    close: () => { try { bunker.close(); pool.close(bp.relays); } catch {} },
  };
  try {
    localStorage.setItem("mc_bunker", JSON.stringify({
      clientSecretKey: Array.from(clientSk),
      bp: { pubkey: bp.pubkey, relays: bp.relays || [], secret: bp.secret || null },
    }));
  } catch {}
  return pubkey.toLowerCase();
}

async function loginWithAmber() {
  const panel = $("#amber-panel");
  const status = $("#amber-status");
  const details = panel.querySelector("details.amber-alt");
  if (details) details.open = true;
  panel.hidden = false;
  status.textContent = "Preparing connection…";
  try {
    const { pure, poolMod, nip44 } = await loadNostrTools();
    const clientSk = pure.generateSecretKey();
    const clientPubkey = pure.getPublicKey(clientSk);
    const secret = Math.random().toString(36).slice(2, 14);
    const uri = makeNostrConnectUri(clientPubkey, secret);
    const relays = ["wss://relay.damus.io", "wss://relay.primal.net", "wss://nos.lol"];

    $("#amber-uri-input").value = uri;
    // NOTE: there is deliberately no "Open Amber" button here. Amber only registers the
    // `nostrsigner://` scheme with Android (not `nostrconnect://`), so a browser link or an
    // intent:// URL pinned to Amber's package can never resolve. Same-device users must paste
    // a bunker:// URL instead; the QR below only works from a second device running Amber.
    const qr = $("#amber-qr");
    if (qr) {
      qr.src = "https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=" + encodeURIComponent(uri);
      qr.style.display = "block";
    }
    status.textContent = "Scan the QR with Amber on another device, approve, then return here. Keep this page open.";
    $("#bunker-status").textContent = "On this phone: copy the bunker URL from Amber, paste it above and press Connect.";

    const pool = new poolMod.SimplePool();
    const response = await waitForNostrConnectResponse(pool, relays, clientPubkey, clientSk, secret, nip44, pure, 120000);
    status.textContent = "Amber approved. Finishing connection…";

    const bp = { pubkey: response.remotePubkey, relays, secret: response.secret || secret };
    const pubkey = await connectWithBunkerPointer(bp, clientSk, { sendConnect: false });
    await finishLogin(pubkey, state.signer);
    closeLoginModal();
    toast("Connected with Amber as " + shortNpub(state.npub), "good");
  } catch (e) {
    console.error("Amber/NIP-46 login failed", e);
    status.textContent = "Connection failed: " + (e && e.message ? e.message : "error") + " — you can also paste a bunker:// URL below.";
    toast("Amber connection failed. Try pasting a bunker:// URL.", "bad", 5000);
  }
}

async function loginWithBunkerUrl() {
  const raw = ($("#bunker-input").value || "").trim();
  const status = $("#bunker-status");
  if (!raw.startsWith("bunker://")) {
    status.textContent = "Enter a bunker:// URL (from Amber: copy bunker URL).";
    return;
  }
  const btn = $("#bunker-connect-btn");
  btn.disabled = true;
  status.textContent = "Connecting…";
  try {
    const { pure } = await loadNostrTools();
    const clientSk = pure.generateSecretKey();
    const bp = parseBunkerUrl(raw);
    const pubkey = await connectWithBunkerPointer(bp, clientSk, { sendConnect: true });
    await finishLogin(pubkey, state.signer);
    closeLoginModal();
    toast("Connected as " + shortNpub(state.npub), "good");
  } catch (e) {
    console.error("Bunker login failed", e);
    status.textContent = "Failed: " + (e && e.message ? e.message : "error");
    toast("Bunker connection failed: " + (e && e.message ? e.message : "error"), "bad", 5000);
  } finally {
    btn.disabled = false;
  }
}

async function restoreBunkerSession() {
  const raw = localStorage.getItem("mc_bunker");
  if (!raw) return false;
  try {
    const saved = JSON.parse(raw);
    if (!saved || !saved.bp || !saved.bp.pubkey || !Array.isArray(saved.clientSecretKey)) return false;
    const { nip46, poolMod } = await loadNostrTools();
    const clientSk = Uint8Array.from(saved.clientSecretKey);
    const pool = new poolMod.SimplePool();
    const bunker = new nip46.BunkerSigner(clientSk, saved.bp, { pool });
    const connectTimeout = "Timed out reaching your signer's relays.";
    try { await withTimeout(bunker.connect(), 20000, connectTimeout); } catch (e) { console.warn("restore connect failed", e); }
    const pubkey = await withTimeout(bunker.getPublicKey(), 20000, connectTimeout);
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error("bad pubkey");
    state.bunker = bunker;
    state.signer = {
      type: "nip46",
      getPublicKey: () => bunker.getPublicKey(),
      signEvent: (ev) => bunker.signEvent(ev),
      close: () => { try { bunker.close(); } catch {} },
    };
    await finishLogin(pubkey.toLowerCase(), state.signer, { silent: true });
    return true;
  } catch (e) {
    console.warn("Could not restore bunker session", e);
    localStorage.removeItem("mc_bunker");
    return false;
  }
}

/**
 * Android suspends Firefox while Amber is in the foreground, which drops the relay
 * sockets. nostr-tools will not re-subscribe on its own, so test the link when the
 * page becomes visible again and rebuild the session from storage if it is dead.
 */
async function ensureBunkerAlive() {
  if (!state.bunker || state._bunkerCheck) return;
  state._bunkerCheck = true;
  try {
    await withTimeout(state.bunker.ping(), 8000, "ping timed out");
  } catch (e) {
    console.warn("Signer connection lost, reconnecting", e);
    try { state.bunker.close(); } catch {}
    state.bunker = null;
    state.signer = null;
    const ok = await restoreBunkerSession();
    if (!ok) {
      toast("Lost the connection to your signer. Please log in again.", "bad", 5000);
      logout();
    }
  } finally {
    state._bunkerCheck = false;
  }
}

async function finishLogin(pubkey, signer, opts = {}) {
  state.pubkey = pubkey.toLowerCase();
  state.npub = hexToNpub(state.pubkey);
  if (signer) state.signer = signer;
  localStorage.setItem("mc_pubkey", state.pubkey);
  localStorage.setItem("mc_npub", state.npub);
  onLoggedIn();
  fetchProfiles([state.pubkey]).then(() => {
    state.profile = state.profiles.get(state.pubkey) || null;
    renderIdentity();
    syncSubscribeLink();
  });
  if (!opts.silent) syncLoginButton();
}

function logout() {
  try { if (state.signer && typeof state.signer.close === "function") state.signer.close(); } catch {}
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

function onLoggedIn() {
  $("#logged-out-cta").hidden = true;
  $("#logged-in-cta").hidden = false;
  renderIdentity();
  syncSubscribeLink();
}

function onLoggedOut() {
  $("#logged-out-cta").hidden = false;
  $("#logged-in-cta").hidden = true;
  syncLoginButton();
}

function syncLoginButton() {
  const txt = $("#login-btn-text");
  if (state.pubkey) {
    txt.textContent = "Log out (" + shortNpub(state.npub, 8, 4) + ")";
  } else {
    txt.textContent = "Log in with Nostr";
  }
}

function renderIdentity() {
  if (!state.pubkey) return;
  const profile = state.profile || state.profiles.get(state.pubkey) || null;
  $("#you-name").textContent = displayName(profile, state.npub);
  $("#you-npub").textContent = shortNpub(state.npub, 14, 8);
  const avatar = $("#you-avatar");
  const pic = profile && isSafeUrl(profile.picture) ? profile.picture : "";
  if (pic) {
    avatar.src = pic;
    avatar.onerror = () => { avatar.onerror = null; avatar.src = fallbackAvatar(state.npub); };
  } else {
    avatar.src = fallbackAvatar(state.npub);
  }
}

function fallbackAvatar(seed) {
  // deterministic soft gradient avatar via inline SVG data URL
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

/* --------------------------- Amount selection ---------------------------- */
function formatAmount(amount, currency) {
  if (currency === "USD") return "$" + Number(amount).toFixed(2);
  return fmtSats(amount) + " sats";
}
function amountLabel(amount, currency) {
  if (currency === "USD") return "$" + Number(amount).toFixed(2) + " USD (in Bitcoin)";
  return fmtSats(amount) + " sats";
}
function setAmount(amount, currency) {
  CONFIG.amount = Number(amount);
  CONFIG.currency = currency;
  document.querySelectorAll(".amount-pill").forEach((btn) => {
    const on = Number(btn.dataset.amount) === CONFIG.amount && btn.dataset.currency === CONFIG.currency;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  renderConfig();
}

/* --------------------------- ZapPlanner link ----------------------------- */
function buildZapPlannerUrl() {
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

function syncSubscribeLink() {
  const a = $("#subscribe-link");
  a.href = buildZapPlannerUrl();
  $("#inline-amount").textContent = amountLabel(CONFIG.amount, CONFIG.currency);
  $("#inline-recipient").textContent = CONFIG.recipient;
}

function renderConfig() {
  $("#display-amount").textContent = formatAmount(CONFIG.amount, CONFIG.currency);
  const unit = $("#display-unit");
  if (unit) unit.textContent = (CONFIG.currency === "USD" ? "USD" : "sats") + " / month";
  $("#inline-amount").textContent = amountLabel(CONFIG.amount, CONFIG.currency);
  $("#inline-recipient").textContent = CONFIG.recipient;
  syncSubscribeLink();
}

/* --------------------------- Supporter publishing ------------------------ */
async function claimSupporterSpot() {
  if (!state.pubkey) { toast("Log in with Nostr first.", "bad"); return; }
  const signer = getActiveSigner();
  if (!signer || typeof signer.signEvent !== "function") {
    toast("Your Nostr signer cannot sign events.", "bad"); return;
  }
  const btn = $("#claim-btn");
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
    const event = {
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
    // basic sanity
    if (!signed || !signed.id || !signed.sig || signed.pubkey !== state.pubkey) {
      throw new Error("Extension returned an invalid signed event");
    }
    updateRelayStatus();
    const results = await pool.publish(signed);
    const okCount = results.filter((r) => r.ok).length;
    if (okCount === 0) {
      const reasons = results.map((r) => r.reason).filter(Boolean).join("; ");
      throw new Error("No relay accepted the event" + (reasons ? ": " + reasons : ""));
    }
    // Optimistically add to local list
    upsertSupporterEvent(signed);
    renderSupporters();
    toast("You're on the wall! Thanks for the coffee. (" + okCount + " relay" + (okCount === 1 ? "" : "s") + ")", "good", 5000);
    // refresh profiles to be sure we have ours
    fetchProfiles([state.pubkey]).then(renderSupporters);
  } catch (e) {
    console.error("Claim failed", e);
    toast("Could not publish: " + (e && e.message ? e.message : "unknown error"), "bad", 5000);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span class="btn-icon" aria-hidden="true">✦</span> I subscribed — feature my profile';
  }
}

/* --------------------------- Supporter loading --------------------------- */
function upsertSupporterEvent(ev) {
  if (!ev || !/^[0-9a-f]{64}$/i.test(ev.pubkey || "")) return;
  const pubkey = ev.pubkey.toLowerCase();
  const d = (ev.tags || []).find((t) => t[0] === "d");
  if (!d || d[1] !== CONFIG.supporterDTag) return;

  const existing = state.supporters.get(pubkey);
  if (existing && existing.created_at >= ev.created_at) return;

  let meta = {};
  try { meta = JSON.parse(ev.content || "{}"); } catch { meta = {}; }

  state.supporters.set(pubkey, {
    pubkey,
    npub: hexToNpub(pubkey),
    created_at: ev.created_at,
    amount: Number(meta.amount || (ev.tags.find(t=>t[0]==="amount")||[])[1] || CONFIG.amountSats),
    month: meta.month || monthKey(ev.created_at),
    nameHint: typeof meta.name === "string" ? meta.name : "",
  });
}

function loadSupporters() {
  updateRelayStatus();
  const grid = $("#supporters-grid");
  grid.setAttribute("aria-busy", "true");

  const seen = new Set();
  pool.sub(
    [{ kinds: [CONFIG.supporterKind], "#d": [CONFIG.supporterDTag], limit: 500 }],
    {
      onEvent: (ev) => {
        if (!ev || seen.has(ev.id)) return;
        seen.add(ev.id);
        upsertSupporterEvent(ev);
      },
      onEose: () => {
        grid.setAttribute("aria-busy", "false");
        // fetch profiles for all supporters
        const pubkeys = [...state.supporters.keys()];
        if (pubkeys.length === 0) {
          renderSupporters();
          return;
        }
        fetchProfiles(pubkeys).then(renderSupporters);
        renderSupporters(); // render immediately with hints, then again after profiles
      },
    }
  );

  // safety: render even if no EOSE
  setTimeout(() => {
    grid.setAttribute("aria-busy", "false");
    renderSupporters();
  }, 5500);
}

function fetchProfiles(pubkeys) {
  const missing = [...new Set(pubkeys)].filter((pk) => /^[0-9a-f]{64}$/i.test(pk));
  if (missing.length === 0) return Promise.resolve();

  return new Promise((resolve) => {
    const done = () => resolve();
    const timer = setTimeout(done, 5000);
    const latest = new Map(); // pubkey -> created_at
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
            const content = JSON.parse(ev.content || "{}");
            if (content && typeof content === "object") state.profiles.set(pk, content);
          } catch { /* ignore bad profile */ }
        },
        onEose: () => { clearTimeout(timer); done(); },
      }
    );
  });
}

/* --------------------------- Supporter rendering ------------------------- */
function getActiveSupporters() {
  const cutoff = Math.floor(Date.now() / 1000) - (CONFIG.activeDays * 86400);
  const list = [...state.supporters.values()].filter((s) => s.created_at >= cutoff);
  // sort newest first
  list.sort((a, b) => b.created_at - a.created_at);
  return list;
}

function renderSupporters() {
  const grid = $("#supporters-grid");
  const empty = $("#supporters-empty");
  const list = getActiveSupporters();

  // remove skeletons
  grid.querySelectorAll(".skeleton-card").forEach((n) => n.remove());

  $("#supporter-count").textContent = list.length + " supporter" + (list.length === 1 ? "" : "s");

  if (list.length === 0) {
    grid.innerHTML = "";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  // Rebuild (small list, simple & safe)
  grid.innerHTML = list.map((s) => supporterCardHtml(s)).join("");

  // wire avatar fallbacks
  grid.querySelectorAll("img.supporter-avatar[data-fallback]").forEach((img) => {
    img.addEventListener("error", () => {
      const fallback = img.getAttribute("data-fallback");
      if (!fallback) return;
      const wrap = img.parentElement;
      img.remove();
      const div = document.createElement("div");
      div.className = "supporter-avatar-fallback";
      div.textContent = (img.getAttribute("data-initial") || "?").toUpperCase();
      wrap.insertBefore(div, wrap.firstChild);
    }, { once: true });
  });
}

function supporterCardHtml(s) {
  const profile = state.profiles.get(s.pubkey) || null;
  const name = displayName(profile, s.npub) || s.nameHint || shortNpub(s.npub, 12, 6);
  const about = (profile && (profile.about || profile.nip05 || "")) ? String(profile.about || profile.nip05) : "";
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

/* ------------------------------ Toast ------------------------------------ */
let toastTimer = null;
function toast(message, kind = "", ms = 3200) {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast show" + (kind ? " " + kind : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove("show"); }, ms);
}

/* ------------------------------ Init ------------------------------------- */
async function restoreSession() {
  // try NIP-46 bunker session first
  if (localStorage.getItem("mc_bunker")) {
    const ok = await restoreBunkerSession();
    if (ok) return;
  }
  const pk = localStorage.getItem("mc_pubkey");
  const npub = localStorage.getItem("mc_npub");
  if (pk && /^[0-9a-f]{64}$/i.test(pk)) {
    state.pubkey = pk.toLowerCase();
    state.npub = npub && npub.startsWith("npub1") ? npub : hexToNpub(state.pubkey);
    // extension session: will work if extension is present
    if (window.nostr) state.signer = { type: "nip07" };
    onLoggedIn();
    fetchProfiles([state.pubkey]).then(() => {
      state.profile = state.profiles.get(state.pubkey) || null;
      renderIdentity();
      syncSubscribeLink();
    });
  } else {
    onLoggedOut();
  }
}

function bindUi() {
  $("#login-btn").addEventListener("click", () => {
    if (state.pubkey) { logout(); return; }
    openLoginModal();
  });
  $("#hero-login-btn").addEventListener("click", openLoginModal);
  $("#logout-btn").addEventListener("click", logout);

  // login modal
  $("#login-modal-close").addEventListener("click", closeLoginModal);
  $("#login-modal-backdrop").addEventListener("click", closeLoginModal);
  $("#login-extension-btn").addEventListener("click", loginWithExtension);
  $("#login-amber-btn").addEventListener("click", loginWithAmber);
  $("#login-bunker-btn").addEventListener("click", () => { $("#amber-panel").hidden = false; $("#bunker-input").focus(); });
  $("#bunker-connect-btn").addEventListener("click", loginWithBunkerUrl);
  $("#bunker-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); loginWithBunkerUrl(); } });
  $("#amber-copy-btn").addEventListener("click", async () => {
    const v = $("#amber-uri-input").value;
    if (!v) return;
    try { await navigator.clipboard.writeText(v); toast("Connection URI copied", "good"); }
    catch { $("#amber-uri-input").select(); document.execCommand("copy"); toast("Connection URI copied", "good"); }
  });
  $("#claim-btn").addEventListener("click", claimSupporterSpot);
  $("#refresh-btn").addEventListener("click", () => {
    toast("Refreshing supporters…");
    loadSupporters();
  });

  // Amount selection
  document.querySelectorAll(".amount-pill").forEach((btn) => {
    btn.addEventListener("click", () => setAmount(btn.dataset.amount, btn.dataset.currency));
  });

  // Keep subscribe link fresh (payerdata depends on profile name)
  $("#subscribe-link").addEventListener("pointerdown", syncSubscribeLink);
  $("#subscribe-link").addEventListener("focus", syncSubscribeLink);

  // Returning from Amber (or any other app): make sure the signer link is still alive
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") ensureBunkerAlive();
  });
}

function main() {
  renderConfig();
  bindUi();
  restoreSession();
  updateRelayStatus();
  loadSupporters();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main);
else main();
