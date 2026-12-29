import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/contact.js";

import { configuredEnv } from "./contact-fixtures.mjs";
import { onRequest as publicConfig } from "../functions/api/contact-config.js";

const origin = "https://landing.example";
const verified = { success: true, hostname: "landing.example", action: "contact" };
const mail = { success: true, id: "eml_test", status: "sent", messageId: "test@example.org", timestamp: "2026-12-29T00:00:00Z" };
const visitor = { edition: "General", email: "pat@example.org", message: "Synthetic only" };

function submit(bindings, { token = crypto.randomUUID(), ip = "192.0.2.1", host = origin } = {}, handler = onRequest) {
  const headers = { Origin: host, "Content-Type": "application/json" };
  if (ip) headers["CF-Connecting-IP"] = ip;
  return handler({ env: bindings, request: new Request(host + "/api/contact", {
    method: "POST", headers, body: JSON.stringify({ ...visitor, turnstileToken: token }),
  }) });
}

function providers(t, verify = () => Response.json(verified), send = () => Response.json(mail)) {
  const calls = { verify: 0, mail: 0 };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      calls.verify++;
      return verify(opts);
    }
    assert.equal(url, "https://reloop.sh/api/mail/v1/send");
    calls.mail++;
    return send(opts);
  });
  return calls;
}

test("missing challenge must never reach Reloop", async (t) => {
  const calls = providers(t);
  const response = await submit(configuredEnv(), { token: "" });
  assert.equal(response.status, 403);
  assert.deepEqual(calls, { verify: 0, mail: 0 });
});

test("only the public site key is available to an allowed hostname", async () => {
  const env = configuredEnv();
  const config = (url, bindings = env) => publicConfig({ request: new Request(url + "/api/contact-config"), env: bindings });
  const result = await config(origin);
  assert.deepEqual(await result.json(), { sitekey: env.TURNSTILE_SITE_KEY });
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal((await config("https://other.example")).status, 503);
  assert.equal((await config(origin, { ...env, CONTACT_QUOTA: undefined })).status, 503);
});

test("incomplete bindings, wrong host and missing trusted IP fail before verification", async t => {
  const calls = providers(t);
  const env = configuredEnv();
  for (const binding of Object.keys(env)) {
    assert.equal((await submit({ ...env, [binding]: undefined })).status, 503);
  }
  assert.equal((await submit(env, { host: "https://preview.example" })).status, 503);
  assert.equal((await submit(env, { ip: "" })).status, 403);
  for (const token of [" ", false, {}, "a".repeat(2049), " proof "]) {
    assert.equal((await submit(env, { token })).status, 403);
  }
  assert.deepEqual(calls, { verify: 0, mail: 0 });
});

test("verification binds the request IP, hostname and action without forwarding any mail content", async t => {
  const env = configuredEnv();
  let options;
  const calls = providers(t, opts => { options = opts; return Response.json(verified); });
  assert.equal((await submit(env, { token: "unique-proof" })).status, 200);
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "manual");
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(Object.fromEntries(options.body), {
    secret: env.TURNSTILE_SECRET, response: "unique-proof", remoteip: "192.0.2.1",
  });
  assert.deepEqual(calls, { verify: 1, mail: 1 });
  const data = JSON.stringify(await env.CONTACT_QUOTA.snapshot());
  for (const privateField of ["192.0.2.1", "unique-proof", visitor.message, visitor.email, env.TURNSTILE_SECRET]) {
    assert.ok(!data.includes(privateField));
  }
});

test("failed, malformed or misbound verification and outages never reserve or send", async t => {
  const env = configuredEnv();
  const replies = [
    () => Response.json({ ...verified, success: false }),
    () => Response.json({ ...verified, hostname: "www.landing.example" }),
    () => Response.json({ ...verified, action: "login" }),
    () => Response.json({ ...verified, success: "true" }),
    () => new Response("broken"),
    () => Response.json(verified, { status: 503 }),
    () => { throw new Error(env.TURNSTILE_SECRET); },
  ];
  const calls = providers(t, () => replies.shift()());
  while (replies.length) {
    const response = await submit(env);
    assert.ok([403, 503].includes(response.status));
    assert.ok(!(await response.text()).includes(env.TURNSTILE_SECRET));
  }
  assert.equal(calls.mail, 0);
  assert.equal(await env.CONTACT_QUOTA.snapshot(), undefined);
});

test("an unavailable or ambiguous quota result never reaches Reloop", async t => {
  const env = configuredEnv();
  const calls = providers(t);
  for (const reserve of [() => new Response("ok"), () => { throw new Error("offline"); }]) {
    env.CONTACT_QUOTA.get = () => ({ fetch: reserve });
    assert.equal((await submit(env)).status, 503);
  }
  assert.equal(calls.mail, 0);
});

test("parallel traffic across Pages instances shares one IP and site budget", async t => {
  const env = configuredEnv();
  const instances = await Promise.all([1, 2, 3].map(i => import("../functions/api/contact.js?copy=" + i)));
  const calls = providers(t);
  const burst = async (count, ip) => {
    const responses = await Promise.all(Array.from({ length: count }, (_, i) =>
      submit(env, { ip: ip(i) }, instances[i % instances.length].onRequest)));
    assert.ok(responses.every(r => r.status === 200 || r.status === 429));
    return responses.filter(r => r.status === 200).length;
  };
  assert.equal(await burst(12, () => "192.0.2.1"), 3);
  env.CONTACT_QUOTA.restart();
  assert.equal(await burst(40, i => "198.51.100." + (i + 1)), 17);
  assert.equal(calls.mail, 20);
  assert.equal((await env.CONTACT_QUOTA.snapshot()).times.length, 20);
});

test("two simultaneous redemptions of a single proof reserve only once", async t => {
  const env = configuredEnv();
  const calls = providers(t);
  const results = await Promise.all([1, 2].map(n => submit(env, { token: "same", ip: "192.0.2." + n })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 429]);
  assert.equal(calls.mail, 1);
});

test("timeouts retain reservations and rolling IP limits expire after 15 minutes", async t => {
  let time = Date.UTC(2026, 11, 31, 23, 58);
  t.mock.method(Date, "now", () => time);
  const env = configuredEnv();
  const calls = providers(t, undefined, () => { throw new Error("ambiguous"); });
  for (let i = 0; i < 3; i++) assert.equal((await submit(env)).status, 502);
  time += 899999;
  assert.equal((await submit(env)).status, 429);
  time++;
  assert.equal(env.CONTACT_QUOTA.nextAlarm(), time);
  await env.CONTACT_QUOTA.alarm();
  const retained = await env.CONTACT_QUOTA.snapshot();
  assert.deepEqual(retained.recent, []);
  assert.equal(retained.salt, undefined);
  assert.equal(retained.times.length, 3);
  assert.equal((await submit(env)).status, 502);
  assert.equal(calls.mail, 4);
});

test("a new visitor cannot delay cleanup of the oldest monthly timestamp", async t => {
  const start = Date.UTC(2026, 11, 31);
  const expiry = start + 31 * 86400000;
  let now = start;
  t.mock.method(Date, "now", () => now);
  const env = configuredEnv();
  providers(t);
  assert.equal((await submit(env)).status, 200);
  now += 900000;
  await env.CONTACT_QUOTA.alarm();
  now = expiry - 60000;
  assert.equal((await submit(env)).status, 200);
  assert.equal(env.CONTACT_QUOTA.nextAlarm(), expiry);
  now = expiry;
  await env.CONTACT_QUOTA.alarm();
  const state = await env.CONTACT_QUOTA.snapshot();
  assert.deepEqual(state.times, [expiry - 60000]);
  assert.equal(state.recent.length, 1);
  assert.equal(env.CONTACT_QUOTA.nextAlarm(), expiry - 60000 + 900000);
});

test("global reservations enforce rolling 24-hour and 31-day limits, then expire", async t => {
  const day = 86400000;
  const start = Date.UTC(2026, 11, 31, 23, 58);
  let now = start;
  t.mock.method(Date, "now", () => now);
  const env = configuredEnv();
  const calls = providers(t);
  for (let d = 0; d < 15; d++) {
    now = start + d * day;
    const batch = await Promise.all(Array.from({ length: 22 }, (_, i) => submit(env, { ip: "192.0.2." + (i + 1) })));
    assert.equal(batch.filter(r => r.status === 200).length, 20);
    assert.equal(batch.filter(r => r.status === 429).length, 2);
    now += day - 1;
    assert.equal((await submit(env)).status, 429);
  }
  now = start + 31 * day - 1;
  assert.equal((await submit(env)).status, 429);
  assert.equal(calls.mail, 300);
  now++;
  assert.equal((await submit(env)).status, 200);
  now += 31 * day;
  await env.CONTACT_QUOTA.alarm();
  assert.equal(await env.CONTACT_QUOTA.snapshot(), undefined);
});
