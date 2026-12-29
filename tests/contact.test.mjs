import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/contact.js";

import { configuredEnv, mockMail } from "./contact-fixtures.mjs";

const origin = "https://landing.example";
let env;
test.beforeEach(() => { env = configuredEnv(); });
const visitor = { edition: "Fleet", email: "pat+test@example.org", message: "Hello <team>\nمرحبا" };
const receipt = {
  success: true, id: "eml_test", status: "sent", messageId: "test@example.org",
  timestamp: "2026-12-28T00:00:00Z",
};
const key = crypto.randomUUID();

function submit({ fields = visitor, bindings = env, ip = crypto.randomUUID(), source = origin } = {}) {
  return onRequest({
    env: bindings,
    request: new Request(origin + "/api/contact", {
      method: "POST",
      headers: {
        Origin: source, "CF-Connecting-IP": ip, "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ ...fields, turnstileToken: crypto.randomUUID() }),
    }),
  });
}

test("sends a retry with the same key and a safe visitor reply link", async (t) => {
  const send = mockMail(t, async () => Response.json(receipt));
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await submit();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.equal(send.mock.callCount(), 2);
  for (const { arguments: [url, options] } of send.mock.calls) {
    assert.equal(url, "https://reloop.sh/api/mail/v1/send");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    assert.ok(options.signal instanceof AbortSignal);
    const headers = new Headers(options.headers);
    assert.equal(headers.get("user-agent"), "AssetFlow-Landing/1.0");
    assert.equal(headers.get("x-api-key"), env.RELOOP_API_KEY);
    assert.equal(headers.has("authorization"), false);
    assert.equal(headers.get("idempotency-key"), key);
    const mail = JSON.parse(options.body);
    assert.equal(mail.from, "AssetFlow <contact@myassetsflow.com>");
    assert.deepEqual(mail.to, ["contact@myassetsflow.com"]);
    assert.equal(mail.subject, "AssetFlow Fleet enquiry");
    assert.equal(mail.reply_to, undefined);
    assert.ok(mail.text.includes(visitor.email) && mail.text.includes(visitor.message));
    assert.ok(mail.html.includes('href="mailto:pat%2Btest@example.org"'));
    assert.ok(mail.html.includes("Hello &lt;team&gt;<br>مرحبا"));
  }
});

test("uses the configured sender and keeps the recipient fixed", async (t) => {
  const send = mockMail(t, async () => Response.json(receipt));
  const sender = "forms@example.org";
  const response = await submit({
    bindings: { ...env, RELOOP_FROM: sender },
    fields: { ...visitor, to: "other@example.org", from: visitor.email },
  });
  assert.equal(response.status, 200);
  const mail = JSON.parse(send.mock.calls[0].arguments[1].body);
  assert.equal(mail.from, sender);
  assert.deepEqual(mail.to, ["contact@myassetsflow.com"]);
});

test("invalid or unconfigured submissions never send mail", async (t) => {
  const send = mockMail(t, async () => Response.json(receipt));
  for (const bindings of [{}, { ...env, RELOOP_API_KEY: "   " }]) {
    assert.equal((await submit({ bindings })).status, 503);
  }
  assert.equal((await submit({ source: "https://unrelated.example" })).status, 403);
  assert.equal((await submit({ fields: { ...visitor, website: "bot" } })).status, 200);
  for (const email of ["a,b@example.org", "a;other@example.org", "a\ud800@example.org"]) {
    assert.equal((await submit({ fields: { ...visitor, email } })).status, 400);
  }
  assert.equal(send.mock.callCount(), 0);
});

test("outages, quota and invalid receipts trigger the email fallback without leaking details", async (t) => {
  for (const reply of [
    () => { throw new Error(visitor.email); },
    () => Response.redirect("https://other.example/", 307),
    () => Response.json({ error: visitor.email }, { status: 429 }),
    () => new Response("invalid JSON"),
    () => Response.json({ id: "eml_test" }),
    () => Response.json({ ...receipt, success: false }),
    () => Response.json({ ...receipt, status: "failed" }),
    () => Response.json({ ...receipt, id: "" }),
    () => Response.json({ ...receipt, timestamp: "invalid" }),
    () => Response.json({ ...receipt, messageId: null }),
  ]) {
    const send = mockMail(t, reply);
    const response = await submit();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "email send failed" });
    assert.equal(send.mock.callCount(), 1);
    t.mock.restoreAll();
  }
});

test("the fourth attempt from one visitor is rate limited before contacting Reloop", async (t) => {
  const send = mockMail(t, async () => Response.json(receipt));
  const ip = "192.0.2.1";
  for (let attempt = 0; attempt < 3; attempt++) assert.equal((await submit({ ip })).status, 200);
  assert.equal((await submit({ ip })).status, 429);
  assert.equal(send.mock.callCount(), 3);
});
