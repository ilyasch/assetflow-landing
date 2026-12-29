# Cloudflare Pages deployment

The landing site uses Cloudflare Pages Direct Upload. The production branch
is `main`.

## One-time setup

1. In Cloudflare Workers & Pages, create a **Pages Direct Upload** project named
   `assetflow-landing` with production branch `main`. Do not enable a second
   Git integration deployment path. Direct Upload projects cannot later switch
   to Git integration in place.
2. Create a custom API token with **Account → Cloudflare Pages → Edit**, scoped
   to the specific account. Use an API token rather than the Global API Key.
3. In `ilyasch/assetflow-landing` → Settings → Environments → `production`, add:
   - Secret `CLOUDFLARE_API_TOKEN`: the token from step 2.
   - Variable `CLOUDFLARE_ACCOUNT_ID`: the target account ID from Cloudflare.
   The deploy job selects this environment and follows its protection rules.
4. Merge the workflow into `main`, or run **Cloudflare Pages** manually on
   `main` after secrets are configured.

Pull requests validate JavaScript syntax, all six locale JSON files, and package
the static assets without deployment credentials. Pushes to `main` deploy that
same artifact to production. Manual runs deploy only when run from `main`.
Only public files are copied to `dist/`; `.git`, documentation, scripts, and the
GitHub Pages `CNAME` file are excluded. Pages Function source stays at the
project root so Wrangler can bundle it with the static deployment. The deploy
job checks out the source alongside the packaged artifact. There is no
application build step.

## Contact form email

The localized contact form posts to the `/api/contact` Pages Function. It
supports general questions and edition enquiries.
The Function validates same-origin JSON and sends through the
[Reloop mail API](https://reloop.sh/docs/api/mail/post-api-mail-v1send) to
`contact@myassetsflow.com`. It keeps the visitor's address in the text and
provides a clickable email link in the HTML because Reloop restricts
cross-domain `Reply-To`. Use that link to reply to a visitor.

Before deploying from `main`:

1. Verify the sending domain and confirm that the contact mailbox or its
   forwarding rule receives messages. Preserve incoming mail routing.
2. In Cloudflare Workers & Pages → `assetflow-landing` → Settings →
   Variables and Secrets → Production, add `RELOOP_API_KEY` as an encrypted
   secret. Use a separate landing sending key scoped to `myassetsflow.com`.
   Keep the app's Auth, invitation and deletion keys separate. Do not put
   this key in GitHub build variables or browser code.
3. The default sender is `AssetFlow <contact@myassetsflow.com>`. Set the
   optional Pages variable `RELOOP_FROM` only for a different verified sender
   with a matching key. The recipient stays fixed.
4. Configure the [contact protections](#contact-protections) below before
   promoting this version.
5. Run `bash scripts/package-site.sh` to check the form and package the
   site. After deployment, confirm one controlled enquiry reaches the inbox
   and the link addresses the visitor. A successful response means API
   acceptance. Missing configuration or an unconfirmed send leaves the
   visitor the existing prefilled email fallback.

### Contact protections

The public form uses the same quota for all topics, locales, host aliases and
Pages instances. The landing domain's inbound MX records stay with Cloudflare
Email Routing. Keep Reloop receiving off for this domain.

1. Configure a Cloudflare rate limiting rule for the contact endpoint on the
   landing zone. Block an IP for 10 seconds after 5 requests in 10 seconds.
   Match `/api/contact` and `/api/contact/` and exclude the configuration route.
   The edge rule absorbs bursts. The shared counter enforces the send limits.
2. Create a dedicated managed Turnstile widget for the landing hostnames.
   Store its public key as `TURNSTILE_SITE_KEY`, its secret as an encrypted
   `TURNSTILE_SECRET`, and `TURNSTILE_HOSTNAMES` as
   `myassetsflow.com,www.myassetsflow.com` in the production Pages settings.
   The browser loads only the public key from `GET /api/contact-config`.
   The function checks Siteverify success, the exact request hostname in this
   allowlist and the `contact` action. A preview must have separate bindings
   and credentials if mail is enabled there.
3. From a reviewed checkout deploy the private SQLite-backed Durable Object
   with `wrangler deploy --config quota-worker/wrangler.jsonc` in the landing
   account. This Worker has no public route and needs no mail key. In Pages
   production bindings, bind `CONTACT_QUOTA` to the `ContactQuota` class in
   `assetflow-landing-contact-quota`. Preserve the class, namespace and
   `landing-contact` object name across releases. Replacing them resets limits.
4. Inventory older production and preview deployment URLs, including
   `*.pages.dev` aliases. Any accessible build with the previous handler and
   a valid sending credential can bypass the shared counter. Restrict access
   to those deployments and verify the restriction before cutover. Staging
   a fresh landing-only key leaves the old key usable until revoked. Get
   explicit approval for any access policy or credential changes.
5. Deploy the Pages function and frontend together after setting the bindings.
   A Pages redeployment activates binding changes. The workflow deploys Pages
   only. Deploy compatible changes to the counter before a dependent Pages change.
   If using a fresh key, revoke the old key after verifying delivery. Keep
   deployment access restricted until old credentials are unusable.

The object serializes verified reservations. It allows three per IP in a
rolling 15 minutes, 20 total in 24 hours and 300 in 31 days. Replays of the
same Turnstile proof are rejected. The short window stores a random salt,
salted IP tags and proof digests. The longer windows store only timestamps.
Alarms prune expired data when idle. Each attempt reserves capacity before
the outbound request, including retries and ambiguous failures. The email
idempotency key is reused on unchanged retries.

Verify the configuration endpoint exposes only the site key. An otherwise
valid request without a token must fail before contacting Reloop. Exercise
concurrency only against local emulated services. For a live check, use a
single authorized synthetic enquiry and confirm forwarding as well as API
acceptance. On a quota rejection, missing verification or service outage,
confirm that the prefilled direct email link remains available.

To pause delivery, remove the landing mail key from production bindings and
redeploy with the protected handler. Keep the forwarding rule active. Retain
the counter and its history across rollback. Do not serve the unprotected
handler with a live key.

## Verify before moving DNS

Confirm the Actions deployment succeeds and open the project's `pages.dev` URL.
Check logo/CSS loading, all six languages including Arabic RTL, both pricing
periods, and links to `myassetsflow.app`, privacy, and terms. A packaged artifact
or a created project alone does not establish a working hosted deployment.

## Custom domain migration

The domain can remain registered with GoDaddy. For the apex `myassetsflow.com`,
Cloudflare Pages requires a Cloudflare DNS zone and Cloudflare nameservers.
Before changing nameservers, inventory and copy existing DNS records, including
MX, SPF, DKIM, DMARC, verification records, and other subdomains. Keep current
GitHub Pages website records while moving DNS authority, then confirm DNS works.
Handle DNSSEC according to the providers' nameserver migration instructions.

After the Pages URL passes verification, add `myassetsflow.com` in the project's
**Custom domains** screen and replace the conflicting GitHub Pages website
records with the Pages records Cloudflare provides. Also attach `www` if used,
and select one canonical hostname with a redirect from the other. Verify HTTPS,
language switching, pricing, and app links on the custom domain before retiring
GitHub Pages.

If keeping authoritative DNS at GoDaddy, use a subdomain such as
`www.myassetsflow.com`: associate it in Pages first, then set its GoDaddy CNAME
to the project's `pages.dev` hostname. This does not migrate the apex.

Keep a record of the former GitHub Pages DNS configuration for rollback. Before
the domain cutover, update the shared solution architecture, development visual
guide, and canonical diagram source in the separate app repository to record
the landing hosting/DNS change; the application `myassetsflow.app` edge stays
independent.

## References

- [Direct Upload CI and API-token permissions](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)
- [Direct Upload project setup](https://developers.cloudflare.com/pages/get-started/direct-upload/)
- [Custom domains and apex nameserver requirements](https://developers.cloudflare.com/pages/configuration/custom-domains/)
