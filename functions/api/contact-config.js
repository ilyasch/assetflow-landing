import { configured } from "../../lib/contact-protection.js";

export function onRequest({ request, env }) {
  const headers = { "Cache-Control": "no-store" };
  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  if (!configured(env, new URL(request.url).hostname)) return new Response(null, { status: 503, headers });
  return new Response(JSON.stringify({ sitekey: env.TURNSTILE_SITE_KEY.trim() }), {
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
