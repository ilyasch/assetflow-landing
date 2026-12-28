const DESTINATION = "contact@myassetsflow.com";
const DEFAULT_FROM = "AssetFlow <contact@myassetsflow.com>";
const EDITIONS = new Set(["General", "Business", "Fleet", "Hospitality"]);
const attempts = new Map();

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function readJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid body");
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new RangeError("body too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function onRequestPost({ request, env }) {
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return json({ error: "invalid origin" }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return json({ error: "unsupported content type" }, 415);
  }

  let body;
  try { body = await readJson(request); }
  catch (error) {
    if (error instanceof RangeError) return json({ error: "request too large" }, 413);
    return json({ error: "invalid request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid request" }, 400);
  if (typeof body.website === "string" && body.website.trim()) return json({ ok: true });

  const edition = typeof body.edition === "string" ? body.edition.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const validEmail = email.length <= 254 && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(email)
    && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email);
  if (!EDITIONS.has(edition) || !validEmail || !message || message.length > 4000) {
    return json({ error: "invalid fields" }, 400);
  }

  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const recent = (attempts.get(ip) || []).filter((time) => now - time < 15 * 60 * 1000);
  if (recent.length >= 5) return json({ error: "rate limited" }, 429);
  recent.push(now);
  attempts.set(ip, recent);
  if (attempts.size > 500) attempts.delete(attempts.keys().next().value);

  const apiKey = env.RELOOP_API_KEY?.trim();
  if (!apiKey) return json({ error: "email service unavailable" }, 503);

  // Reloop restricts Reply-To to related domains. Keep external visitors
  // reachable without putting their addresses in a provider header.
  const replyLink = "mailto:" + encodeURIComponent(email).replace("%40", "@");
  const text = `Edition: ${edition}\nReply to: ${email}\n\n${message}`;
  const html = `<p><strong>Edition:</strong> ${escapeHtml(edition)}</p><p><strong>Reply to:</strong> <a href="${escapeHtml(replyLink)}">${escapeHtml(email)}</a></p><p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>`;
  const requestedKey = request.headers.get("Idempotency-Key") || "";
  const idempotencyKey = /^[a-f0-9-]{36}$/i.test(requestedKey) ? requestedKey : crypto.randomUUID();
  let response;
  try {
    response = await fetch("https://reloop.sh/api/mail/v1/send", {
      method: "POST",
      // Never forward the key on redirects. Older Pages runtimes reject "error".
      redirect: "manual",
      headers: {
        // Reloop requires a User-Agent and Workers fetch does not supply one.
        "User-Agent": "AssetFlow-Landing/1.0",
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: env.RELOOP_FROM?.trim() || DEFAULT_FROM,
        to: [DESTINATION],
        subject: `AssetFlow ${edition} enquiry`,
        text,
        html,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch { return json({ error: "email send failed" }, 502); }

  if (response.status !== 200) return json({ error: "email send failed" }, 502);
  const result = await response.json().catch(() => null);
  if (result?.success !== true || typeof result.id !== "string" || !result.id.trim() ||
      typeof result.messageId !== "string" || !result.messageId.trim() ||
      typeof result.timestamp !== "string" || !Number.isFinite(Date.parse(result.timestamp)) ||
      !["sent", "delivered", "queued", "accepted"].includes(result.status)) {
    return json({ error: "email send failed" }, 502);
  }
  return json({ ok: true });
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  return onRequestPost({ request, env });
}
