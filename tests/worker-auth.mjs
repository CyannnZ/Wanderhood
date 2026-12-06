// Exercise the actual Worker handlers and migrations against an isolated SQLite database.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { scryptSync } from "node:crypto";
import { test } from "node:test";
import { handlePersonal } from "../cloudflare/src/auth.js";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const dir = new URL("../cloudflare/migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort())
    sql.exec(readFileSync(new URL(file, dir), "utf8"));
  const DB = {
    prepare(query) {
      const stmt = sql.prepare(query);
      return { bind: (...args) => ({
        first: () => stmt.get(...args),
        all: () => ({ results: stmt.all(...args) }),
        run: () => ({ meta: stmt.run(...args) })
      }) };
    },
    batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(s => s.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    }
  };
  const form = { name: "Test", email: "test@example.org", password: "first test phrase" };
  const call = async (action, cookie = "", data = form) => {
    const req = new Request("https://example.org/api/v1/auth/" + action, {
      method: "POST", headers: { Cookie: cookie }
    });
    return handlePersonal(req, { DB }, ["auth", action], data);
  };
  return { sql, form, call, DB };
}

const credentials = response => response.cookies.map(c => c.split(";")[0]);

test("sign-out revokes one login and password change revokes every login", async t => {
  const { sql, form, call } = fixture(t);
  const [session, recovery] = credentials(await call("signup"));
  const [, other] = credentials(await call("login"));
  const changed = { ...form, password: "another test phrase" };
  const result = await call("logout", session);
  assert.ok(result.cookies.every(c => c.includes("Max-Age=0")));
  assert.equal(sql.prepare("SELECT count(*) AS n FROM resets").get().n, 1);
  await assert.rejects(call("reset", recovery, changed), { status: 403 });
  await call("reset", other, changed);
  for (const table of ["sessions", "resets"])
    assert.equal(sql.prepare("SELECT count(*) AS n FROM " + table).get().n, 0);
  await assert.rejects(call("reset", other, form), { status: 403 });
  await assert.rejects(call("login"), { status: 401 });
  assert.equal((await call("login", "", changed)).status, 200);
});

test("orphaned and expired recovery credentials cannot authorize a change", async t => {
  const { sql, call } = fixture(t);
  const [, recovery] = credentials(await call("signup"));
  sql.exec("UPDATE sessions SET expires=0");
  await assert.rejects(call("reset", recovery), { status: 403 });
  sql.exec("DELETE FROM sessions");
  await assert.rejects(call("reset", recovery), { status: 403 });
  await call("login");
  assert.equal(sql.prepare("SELECT count(*) AS n FROM resets").get().n, 1);
});

test("logout between the recovery check and password write wins", async t => {
  const { sql, form, call, DB } = fixture(t);
  const [, recovery] = credentials(await call("signup"));
  const batch = DB.batch;
  DB.batch = statements => {
    sql.exec("DELETE FROM sessions");
    return batch(statements);
  };
  await assert.rejects(call("reset", recovery, { ...form, password: "replacement test phrase" }), { status: 403 });
  DB.batch = batch;
  assert.equal((await call("login")).status, 200);
});

test("password policy applies to new passwords, with legacy login preserved", async t => {
  const { sql, form, call } = fixture(t);
  for (const password of ["a", " ".repeat(15), "a".repeat(257), "💡".repeat(14), null])
    await assert.rejects(call("signup", "", { ...form, password }), { status: 400 });
  const [session] = credentials(await call("signup", "", { ...form, password: "a".repeat(15) }));
  await assert.rejects(call("reset", session, { ...form, password: "short" }), { status: 400 });
  await call("reset", session, { ...form, password: "💡".repeat(15) });
  const salt = Buffer.alloc(16);
  const hash = scryptSync("old", salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  sql.prepare("UPDATE users SET salt=?, password_hash=?").run(salt.toString("hex"), hash.toString("hex"));
  assert.equal((await call("login", "", { ...form, password: "old" })).status, 200);
});
