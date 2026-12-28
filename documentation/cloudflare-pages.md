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
   secret. Use a separate landing key restricted to `contact@myassetsflow.com`.
   Keep the app's Auth, invitation and deletion keys separate. Do not put
   this key in GitHub build variables or browser code.
3. The default sender is `AssetFlow <contact@myassetsflow.com>`. Set the
   optional Pages variable `RELOOP_FROM` only for a different verified sender
   with a matching key. The recipient stays fixed.
4. Run `bash scripts/package-site.sh` to check the form and package the
   site. After deployment, confirm one controlled enquiry reaches the inbox
   and the link addresses the visitor. A successful response means API
   acceptance. Missing configuration or an unconfirmed send leaves the
   visitor the existing prefilled email fallback.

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
