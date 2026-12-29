import assert from "node:assert/strict";
import { ContactQuota } from "../quota-worker/index.mjs";

// Emulate the Durable Object storage and serialization contract. Exercise
// the production reservation logic through its private fetch handler.
export function quotaFixture() {
  const values = new Map();
  let nextAlarm;
  const storage = {
    get: async key => structuredClone(values.get(key)),
    put: async (key, value) => values.set(key, structuredClone(value)),
    delete: async key => values.delete(key),
    setAlarm: async time => { nextAlarm = time; },
  };
  let queue = Promise.resolve();
  function restart() {
    return new ContactQuota({
      storage,
      blockConcurrencyWhile(fn) {
        const run = queue.then(fn);
        queue = run.catch(() => {});
        return run;
      },
    });
  }
  let object = restart();
  return {
    idFromName: name => name,
    get(name) {
      assert.equal(name, "landing-contact");
      return { fetch: (url, opts) => object.fetch(new Request(url, opts)) };
    },
    restart: () => { object = restart(); },
    snapshot: () => storage.get("budget"),
    nextAlarm: () => nextAlarm,
    alarm: () => object.alarm(),
  };
}

export function configuredEnv() {
  return {
    RELOOP_API_KEY: "synthetic-landing-key",
    TURNSTILE_SITE_KEY: "synthetic-public",
    TURNSTILE_SECRET: "synthetic-private",
    TURNSTILE_HOSTNAMES: "landing.example, www.landing.example",
    CONTACT_QUOTA: quotaFixture(),
  };
}

export function mockMail(t, respond) {
  const send = t.mock.fn(respond);
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, action: "contact", hostname: "landing.example" });
    }
    return send(url, options);
  });
  return send;
}
