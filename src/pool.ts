import type { NostrEvent, SignedNostrEvent } from "./types";
import { $ } from "./utils";

type SubHandlers = {
  onEvent?: (ev: NostrEvent, url: string) => void;
  onEose?: (url?: string) => void;
};

type SocketEntry = {
  ws: WebSocket;
  ready: boolean;
  queue: string[];
  okWaiters: Map<string, (r: { ok: boolean; reason: string }) => void>;
  subs: Map<string, { onEvent?: (ev: NostrEvent, url: string) => void; onEose?: (url: string) => void }>;
};

export class SimplePool {
  urls: string[];
  sockets: Map<string, SocketEntry>;

  constructor(urls: string[]) {
    this.urls = [...new Set(urls)];
    this.sockets = new Map();
  }

  private _socket(url: string): SocketEntry {
    let entry = this.sockets.get(url);
    if (entry && (entry.ws.readyState === 0 || entry.ws.readyState === 1)) return entry;
    const ws = new WebSocket(url);
    entry = { ws, ready: false, queue: [], okWaiters: new Map(), subs: new Map() };
    ws.addEventListener("open", () => {
      entry!.ready = true;
      for (const msg of entry!.queue) ws.send(msg);
      entry!.queue = [];
      updateRelayStatus(this);
    });
    ws.addEventListener("close", () => {
      entry!.ready = false;
      updateRelayStatus(this);
    });
    ws.addEventListener("error", () => {
      entry!.ready = false;
      updateRelayStatus(this);
    });
    ws.addEventListener("message", (ev: MessageEvent<string>) => {
      let msg: unknown;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!Array.isArray(msg)) return;
      if (msg[0] === "OK") {
        const [, id, ok, reason] = msg as [string, string, boolean, string?];
        const waiter = entry!.okWaiters.get(id);
        if (waiter) {
          entry!.okWaiters.delete(id);
          waiter({ ok, reason: reason || "" });
        }
      }
      if (msg[0] === "EVENT") {
        const sub = entry!.subs.get(msg[1] as string);
        if (sub?.onEvent) sub.onEvent(msg[2] as NostrEvent, url);
      }
      if (msg[0] === "EOSE") {
        const sub = entry!.subs.get(msg[1] as string);
        if (sub?.onEose) sub.onEose(url);
      }
    });
    this.sockets.set(url, entry);
    return entry;
  }

  private _send(url: string, obj: unknown): void {
    const entry = this._socket(url);
    const data = JSON.stringify(obj);
    if (entry.ready && entry.ws.readyState === 1) entry.ws.send(data);
    else entry.queue.push(data);
  }

  sub(filters: Record<string, unknown>[], { onEvent, onEose }: SubHandlers): { close: () => void } {
    const subId = "sub_" + Math.random().toString(36).slice(2, 10);
    const eoseSeen = new Set<string>();
    let eoseFired = false;
    const maybeEose = () => {
      if (eoseFired) return;
      eoseFired = true;
      if (onEose) onEose();
    };
    for (const url of this.urls) {
      const entry = this._socket(url);
      entry.subs.set(subId, {
        onEvent: (ev, u) => onEvent?.(ev, u),
        onEose: (u) => {
          eoseSeen.add(u);
          if (eoseSeen.size >= this.urls.length) maybeEose();
        },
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
          if (entry.ws.readyState === 1) {
            try {
              entry.ws.send(JSON.stringify(["CLOSE", subId]));
            } catch {
              /* ignore */
            }
          }
        }
      },
    };
  }

  publish(event: SignedNostrEvent): Promise<Array<{ url: string; ok: boolean; reason: string }>> {
    const results: Promise<{ url: string; ok: boolean; reason: string }>[] = [];
    for (const url of this.urls) {
      results.push(
        new Promise((resolve) => {
          const entry = this._socket(url);
          const timer = window.setTimeout(() => {
            entry.okWaiters.delete(event.id);
            resolve({ url, ok: false, reason: "timeout" });
          }, 6000);
          entry.okWaiters.set(event.id, (r) => {
            window.clearTimeout(timer);
            resolve({ url, ...r });
          });
          this._send(url, ["EVENT", event]);
        }),
      );
    }
    return Promise.all(results);
  }

  status(): { open: number; total: number } {
    let open = 0;
    for (const url of this.urls) {
      const e = this.sockets.get(url);
      if (e && e.ready && e.ws.readyState === 1) open++;
    }
    return { open, total: this.urls.length };
  }
}

export function updateRelayStatus(pool: SimplePool): void {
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
