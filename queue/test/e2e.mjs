// 先在另一個終端機跑：npx wrangler dev --var ADMIN_KEY:test-key（會清空本機資料）
import assert from "node:assert/strict";
const base = process.env.BASE ?? "http://localhost:8787";
assert.match(base, /\/\/(localhost|127\.0\.0\.1)[:/]/, "只能對本機執行，測試會清空號碼");
const post = async (path, body = {}, key = "test-key") =>
  (await fetch(base + path, { method: "POST", headers: { "x-admin-key": key }, body: JSON.stringify(body) })).json();
const admin = (a, b) => post("/api/admin/" + a, b);
const tok = (i) => "guest-token-0000-" + i;

assert.equal((await post("/api/admin/state", {}, "nope")).error, "wrong_key");
await admin("reset");
assert.equal((await post("/api/take", { token: tok(0) })).error, "closed");
await admin("settings", { accepting: true, opensAt: Date.now() + 60000, limit: 60 });
assert.equal((await post("/api/take", { token: tok(0) })).error, "scheduled");
await admin("settings", { opensAt: null });
assert.equal((await post("/api/take", { token: "x" })).error, "bad_request");

// 50 人同時取號，每人重送一次
const got = await Promise.all([...Array(100)].map((_, i) => post("/api/take", { token: tok(i % 50) })));
assert.deepEqual([...new Set(got.map((g) => g.number))].sort((a, b) => a - b), [...Array(50)].map((_, i) => i + 1));
got.slice(0, 50).forEach((g, i) => assert.equal(g.number, got[i + 50].number));

// 兩位工作人員同時叫號，只算一次
const calls = await Promise.all([admin("call", { count: 20, expect: 0 }), admin("call", { count: 20, expect: 0 })]);
assert.equal(calls.filter((c) => c.error === "changed").length, 1);
let s = await admin("call", { count: 10, expect: 20 });
assert.deepEqual([s.last.start, s.last.upto], [21, 30]);
s = await admin("undo", { expect: 30 });
assert.equal(s.called, 20);
s = await admin("call", { count: 999, expect: 20 });
assert.equal(s.called, 50);
assert.equal((await admin("call", { count: 1, expect: 50 })).error, "nobody");

await admin("settings", { limit: 51, accepting: false });
assert.equal((await admin("take", { token: tok("staff") })).number, 51);
await admin("settings", { accepting: true });
assert.equal((await post("/api/take", { token: tok("late") })).error, "full");
await admin("reset");
assert.equal((await admin("state")).issued, 0);
console.log("ok");
