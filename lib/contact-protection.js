const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function configured(env, hostname) {
  const hosts = (env.TURNSTILE_HOSTNAMES || "").split(",").map(host => host.trim());
  return Boolean(hosts.includes(hostname) && env.TURNSTILE_SITE_KEY?.trim() &&
    env.TURNSTILE_SECRET?.trim() && env.CONTACT_QUOTA && env.RELOOP_API_KEY?.trim());
}

export async function authorizeContact(env, hostname, ip, token) {
  if (!configured(env, hostname)) return 503;
  if (!ip || typeof token !== "string" || !token.trim() || token.length > 2048 || token !== token.trim()) {
    return 403;
  }

  try {
    const verification = await fetch(SITEVERIFY, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET.trim(), response: token, remoteip: ip }),
      signal: AbortSignal.timeout(6000),
    });
    if (!verification.ok) return 503;
    const result = await verification.json();
    if (result?.success !== true || result.action !== "contact" || result.hostname !== hostname) return 403;

    // One stable object across all Pages instances, releases and host aliases.
    // Reserve before sending. A timeout may already have consumed provider quota.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const proof = btoa(String.fromCharCode(...new Uint8Array(digest)));
    const quota = env.CONTACT_QUOTA;
    const reservation = await quota.get(quota.idFromName("landing-contact")).fetch("https://quota.internal/reserve", {
      method: "POST", body: JSON.stringify({ ip, proof }),
      signal: AbortSignal.timeout(3000),
    });
    if (reservation.status === 204) return 200;
    return reservation.status === 429 ? 429 : 503;
  } catch {
    return 503;
  }
}
