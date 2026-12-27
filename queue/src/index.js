import { DurableObject } from "cloudflare:workers";
import qrcode from "qrcode-generator";
import guestHtml from "./guest.html";
import adminHtml from "./admin.html";
import posterHtml from "./poster.html";
import lato from "./lato.bin"; // Lato Regular（SIL Open Font License），只留英數字

const TOKEN = /^[A-Za-z0-9-]{16,64}$/;
const DEFAULTS = { title: "現場取號", accepting: false, opensAt: null, limit: 500 };
const FAIL_LIMIT = 10;
const FAIL_WINDOW = 10 * 60 * 1000;

// 離線時仍能打開頁面看到自己的號碼
const SW = `
addEventListener("install", e => e.waitUntil(caches.open("q1").then(c => c.add("/")).then(() => skipWaiting())));
addEventListener("activate", e => e.waitUntil(clients.claim()));
addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname !== "/") return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open("q1").then(c => c.put("/", copy))); }
    return r;
  }).catch(() => caches.match("/")));
});`;

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const text = (body, type) =>
  new Response(body, { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "no-cache" } });

/** 全場只有一個實例，請求依序處理，所以不會發出重複號碼。 */
export class Queue extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS tickets (number INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS calls (upto INTEGER PRIMARY KEY, start INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
    `);
    this.fails = new Map();
  }

  one(query, ...args) {
    return this.sql.exec(query, ...args).toArray()[0];
  }

  settings() {
    const row = this.one("SELECT value FROM settings WHERE id = 1");
    return { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  }

  state(token) {
    const s = this.settings();
    const issued = this.one("SELECT number FROM tickets ORDER BY number DESC LIMIT 1")?.number ?? 0;
    const last = this.one("SELECT start, upto, at FROM calls ORDER BY upto DESC LIMIT 1") ?? null;
    const mine = token ? this.one("SELECT number FROM tickets WHERE token = ?", token) : null;
    const now = Date.now();
    return {
      now,
      title: s.title,
      opensAt: s.opensAt,
      limit: s.limit,
      status: !s.accepting ? "closed" : issued >= s.limit ? "full" : s.opensAt && now < s.opensAt ? "scheduled" : "open",
      issued,
      called: last?.upto ?? 0,
      last,
      number: mine?.number ?? null,
    };
  }

  /** 同一個 token 重送只會拿到同一個號碼，網路差時可以放心重試。 */
  take(token, byStaff = false) {
    const state = this.state(token);
    if (state.number) return state;
    if (state.status === "full" || (!byStaff && state.status !== "open")) return { ...state, error: state.status };
    this.sql.exec("INSERT INTO tickets (number, token, at) VALUES (?, ?, ?)", state.issued + 1, token, Date.now());
    return this.state(token);
  }

  admin(action, body) {
    const state = this.state();
    if (action === "take") {
      if (!TOKEN.test(body.token)) return { error: "bad_request" };
      return this.take(body.token, true);
    }
    if (action === "call" || action === "undo") {
      // expect 防止重送或兩位工作人員同時按而多叫一批
      if (body.expect !== state.called) return { ...state, error: "changed" };
      if (action === "undo") {
        this.sql.exec("DELETE FROM calls WHERE upto = ?", state.called);
      } else {
        if (!Number.isInteger(body.count) || body.count < 1) return { ...state, error: "bad_request" };
        const upto = Math.min(state.called + body.count, state.issued);
        if (upto <= state.called) return { ...state, error: "nobody" };
        this.sql.exec("INSERT INTO calls (upto, start, at) VALUES (?, ?, ?)", upto, state.called + 1, Date.now());
      }
    }
    if (action === "settings") {
      const s = this.settings();
      if (typeof body.title === "string" && body.title.trim()) s.title = body.title.trim().slice(0, 40);
      if (typeof body.accepting === "boolean") s.accepting = body.accepting;
      if (body.opensAt === null || Number.isFinite(body.opensAt)) s.opensAt = body.opensAt;
      if (Number.isInteger(body.limit) && body.limit >= 1 && body.limit <= 9999) s.limit = body.limit;
      this.sql.exec("INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)", JSON.stringify(s));
    }
    if (action === "reset") {
      this.sql.exec("DELETE FROM tickets");
      this.sql.exec("DELETE FROM calls");
      const s = { ...this.settings(), accepting: false, opensAt: null };
      this.sql.exec("INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)", JSON.stringify(s));
    }
    return {
      ...this.state(),
      calls: this.sql.exec("SELECT start, upto, at FROM calls ORDER BY upto DESC LIMIT 30").toArray(),
    };
  }

  /** 回傳 null 表示通過。 */
  async denied(key, ip) {
    if (!this.env.ADMIN_KEY) return "no_key";
    const now = Date.now();
    const f = this.fails.get(ip);
    if (f && now - f.since > FAIL_WINDOW) this.fails.delete(ip);
    else if (f && f.count >= FAIL_LIMIT) return "locked";
    const hash = (v) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
    const [a, b] = await Promise.all([hash(key), hash(this.env.ADMIN_KEY)]);
    if (crypto.subtle.timingSafeEqual(a, b)) return null;
    const cur = this.fails.get(ip) ?? { count: 0, since: now };
    cur.count++;
    this.fails.set(ip, cur);
    return "wrong_key";
  }

  async fetch(req) {
    const url = new URL(req.url);
    let body = {};
    if (req.method === "POST") {
      try { body = await req.json(); } catch { /* 當成空物件，由下方驗證擋下 */ }
      if (!body || typeof body !== "object") body = {};
    }
    if (url.pathname === "/api/state") {
      const token = req.headers.get("x-ticket") ?? "";
      return json(this.state(TOKEN.test(token) ? token : null));
    }
    if (url.pathname === "/api/take" && req.method === "POST") {
      if (!TOKEN.test(body.token)) return json({ error: "bad_request" }, 400);
      return json(this.take(body.token));
    }
    const action = url.pathname.match(/^\/api\/admin\/(state|take|call|undo|settings|reset)$/)?.[1];
    if (action && req.method === "POST") {
      let key = req.headers.get("x-admin-key") ?? "";
      try { key = decodeURIComponent(key); } catch { /* 用原值比對 */ }
      const why = await this.denied(key, req.headers.get("cf-connecting-ip") ?? "");
      if (why) return json({ error: why }, 401);
      return json(this.admin(action, body));
    }
    return json({ error: "not_found" }, 404);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return env.QUEUE.get(env.QUEUE.idFromName("main")).fetch(req);
    if (url.pathname === "/") return text(guestHtml, "text/html");
    if (url.pathname === "/admin") return text(adminHtml, "text/html");
    if (url.pathname === "/poster") return text(posterHtml, "text/html");
    if (url.pathname === "/sw.js") return text(SW, "text/javascript");
    if (url.pathname === "/lato.woff2")
      return new Response(lato, { headers: { "content-type": "font/woff2", "cache-control": "public, max-age=604800" } });
    if (url.pathname === "/qr.svg") {
      const qr = qrcode(0, "M");
      qr.addData(url.origin + "/");
      qr.make();
      return text(qr.createSvgTag({ cellSize: 10, margin: 40, scalable: true }), "image/svg+xml");
    }
    return new Response("Not found", { status: 404 });
  },
};
