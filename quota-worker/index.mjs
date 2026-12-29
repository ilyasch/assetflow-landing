// Accessed only by the Pages binding. No public route or mail credential.
const WINDOW = 15 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const MONTH = 31 * DAY;
const STATE = "budget";

async function tag(salt, value) {
  const bytes = new TextEncoder().encode(salt + ":" + value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function prune(state, now) {
  state.times = state.times.filter(time => time > now - MONTH);
  state.recent = state.recent.filter(entry => entry.at > now - WINDOW);
  if (!state.recent.length) delete state.salt;
}

function nextExpiry(state) {
  const oldest = state.times[0] + MONTH;
  return state.recent.length ? Math.min(oldest, state.recent[0].at + WINDOW) : oldest;
}

export class ContactQuota {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const { ip, proof } = await request.json();
    if (typeof ip !== "string" || !ip || ip.length > 64 ||
        typeof proof !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(proof)) {
      return new Response(null, { status: 400 });
    }
    // Serialize the entire read/check/write, including the async digest. No
    // external I/O or mail delivery occurs while holding the object lock.
    return this.ctx.blockConcurrencyWhile(async () => {
      const storage = this.ctx.storage;
      const state = (await storage.get(STATE)) ?? { times: [], recent: [] };
      const now = Date.now();
      prune(state, now);
      if (state.times.length >= 300 || state.times.filter(time => time > now - DAY).length >= 20 ||
          state.recent.some(entry => entry.proof === proof)) {
        return new Response(null, { status: 429 });
      }
      state.salt ??= crypto.randomUUID();
      const visitor = await tag(state.salt, ip);
      if (state.recent.filter(entry => entry.visitor === visitor).length >= 3) {
        return new Response(null, { status: 429 });
      }
      state.times.push(now);
      state.recent.push({ at: now, visitor, proof });
      await storage.setAlarm(nextExpiry(state));
      await storage.put(STATE, state);
      return new Response(null, { status: 204 });
    });
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const storage = this.ctx.storage;
      const state = await storage.get(STATE);
      if (!state) return;
      prune(state, Date.now());
      if (!state.times.length) {
        await storage.delete(STATE);
        return;
      }
      await storage.setAlarm(nextExpiry(state));
      await storage.put(STATE, state);
    });
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
