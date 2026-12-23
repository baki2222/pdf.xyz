# Deployment

pdf.xyz runs on its own infrastructure and serves from the **pdf.xyz** domain.
This guide covers the pipeline, the environment policy, and the day-to-day
merge → production workflow.

> **This document described Vercel until 2026-08-28.** The site moved to
> self-hosting on 2026-08-24 and the guide did not move with it — the failure
> mode the rest of this repository spends its guards on: prose that was true
> when written. If a step below does not match what you observe, trust the
> observation and fix the step.

> The app is a standard Next.js App Router project. Nothing here requires
> secrets today — every live tool runs in the browser.

---

## 1. The pipeline

Both tiers ship from one workflow. Merging to `main` runs
[`publish.yml`](../.github/workflows/publish.yml), which:

1. builds the `web` and `worker` targets from the single [`Dockerfile`](../Dockerfile);
2. **smokes both before pushing** — the worker's no-config honesty contract, and
   the web image must actually SERVE, with the storage origin present in its CSP
   and `public/` inside the image;
3. pushes `ghcr.io/baki2222/pdfxyz-web` and `…-worker` (`latest` + the commit sha);
4. tells Coolify to deploy both, then **holds until the public wire serves the
   identities of the images it just built** — the web image's `.next/BUILD_ID`
   manifest and the worker heartbeat's source fingerprint. A deploy that does not
   reach the wire in 25 minutes fails the run, and the log says which part of the
   worker's restart it was in: the old worker still answering (the host is pulling
   the image), no worker answering (it has stopped, and the new one is starting), or the new one
   still proving what it can do. The hold waits up to 15 minutes for the last;
   the release is live by then, so a late or negative proof is a warning, but a
   new worker that has stopped answering, or the old one back in its place, fails
   the run (`scripts/deploy-hold.mjs`).

That last step exists because between the Vercel exit and 2026-08-25 nothing
connected the registry to the servers: merging stopped meaning shipping, and
nothing anywhere was red.

**Hosts.** The web app and Coolify itself run on `162.35.173.191`; the worker
runs on `13.140.139.65` as a Coolify-managed compose service. Coolify's own
dashboard is `https://coolify.pdf.xyz`.

**Two endpoints, and they are not interchangeable.** The web app is an
Application: `POST /api/v1/deploy?uuid=…` pulls `:latest` and recreates. The
worker is a compose **Service**, and that same endpoint restarts it _without
pulling_ — it answers 200 while running the old image. The worker must use
`POST /api/v1/services/{uuid}/restart?latest=true`.

## 2. Prerequisites

- Node ≥ 20 and pnpm locally (pinned via `packageManager` in `package.json`,
  so local, CI, and the images all use the same version).
- For deploys: nothing by hand. The pipeline needs `COOLIFY_TOKEN` — a
  deploy-ability token — as a repository secret, which is already set.

All **security headers and the CSP** live in [`next.config.mjs`](../next.config.mjs),
and apply identically in local `next start` and in production. The
**crawler-file cache header** does NOT behave identically, and the rest of this
section is why. Its origin half lives in the repo: a `next.config.mjs` rule for
`robots.txt`, `sitemap.xml`, `sitemap-index.xml` and the manifest, plus the two
sitemap Route Handlers (`src/app/sitemap-index.xml/route.ts`,
`src/app/sitemaps/pages.xml/route.ts`), which set the same value on their own
responses. Those cache rules used to live in `vercel.json` and silently stopped
applying at the migration — measured 2026-08-28, `/sitemap.xml` was serving
`max-age=0` with `cf-cache-status: DYNAMIC` — which is why that file is gone
and the rules are here.

**The header alone was not enough, and that is worth knowing before you
measure.** Vercel's edge honoured `s-maxage` on any response; Cloudflare only
caches what its own rules consider eligible, and `.xml`/`.webmanifest` are not
eligible by default. So the origin header was correct and `cf-cache-status`
still read `DYNAMIC`. A **Cache Rule** on the zone —
`http.request.uri.path in {"/sitemap.xml" "/manifest.webmanifest"
"/robots.txt" "/sitemap-index.xml"}` → _Eligible for cache_, Edge TTL
deliberately UNSET so the origin's `s-maxage` still governs — is what turned
it into `HIT`.

**The same Cloudflare rule also decides what BROWSERS get, and today it
overrides the origin.** The origin sends `max-age=0`. Measured 2026-09-27,
every path in that Cache Rule was served
`public, max-age=14400, s-maxage=86400, stale-while-revalidate=604800` — a
four-hour browser TTL — while `/sitemaps/pages.xml`, which is not in the rule
and served `DYNAMIC`, came through with the origin's `max-age=0` unchanged.
So: the EDGE duration (`s-maxage`) is set in this repo; edge ELIGIBILITY and,
at present, the BROWSER duration are set in Cloudflare.

**OWNER ACTIONS (Cloudflare dashboard, Caching → Cache Rules → "crawler files:
edge-cacheable"):**

1. **Add `/sitemaps/pages.xml`** — the sitemap-index child Google actually
   reads. It is still `DYNAMIC` (measured 2026-09-27, twice), so every crawler
   fetch of it reaches the one-vCPU origin. The rule then has FIVE paths.
2. **Set the rule's Browser TTL to "Respect origin"** — on this rule only, not
   the zone-wide Browser Cache TTL, which would change browser caching for
   every asset on the zone. After that the origin's `max-age=0` is what
   browsers get, and the duration is once again changed in this repo only.

Verify both at the wire:
`curl -sI https://pdf.xyz/<file> | grep -iE 'cf-cache-status|cache-control'`
twice per path — expect `MISS` then `HIT`, and `max-age=0`. Until (2) is done,
`max-age=14400` on the four older paths is the expected, known reading, not a
regression.

**ADDING A CRAWLER FILE IS TWO EDITS, AND ONLY ONE OF THEM IS IN THIS REPO.**
Measured 2026-09-20, the day `/sitemap-index.xml` shipped: the `next.config.mjs`
rule had been extended, `cdn-cache-rules.test.ts` was green on it — and the new
file still served `cf-cache-status: DYNAMIC` while its three siblings served
`HIT`, because the **Cloudflare** half is a dashboard rule no test in this
repository can see. Every crawler fetch went to the one-vCPU origin. The fix
was adding the path to that rule by hand (Caching → Cache Rules → "crawler
files: edge-cacheable"), after which the file went `MISS` then `HIT`. It
happened again one file later: `/sitemaps/pages.xml` shipped 2026-09-27 and is
owner action (1) above.

So when you add a crawler file — a metadata route, or a Route Handler in a
folder named `*.xml`/`*.txt`/`*.webmanifest` — add the same path to the zone's
Cache Rule in the same sitting, and verify at the wire as above.
`cdn-cache-rules.test.ts` derives the crawler set from `src/app` and proves the
ORIGIN header for each; a green run there proves nothing about the edge or the
browser. (Watch the dashboard's chip editor: clicking near a chip's × deletes
it. Re-read the expression preview before saving and count the paths against
that test's derived set.)

## 3. Environment variables

**Policy: never commit secrets, and never read `.env*` files into the client.**

- `.env`, `.env.local`, and `.env*.local` are git-ignored (see `.gitignore`).
- **Nothing is required to build or serve.** The whole app builds and runs with
  no environment at all; every server-side tool then reports itself honestly as
  not configured. That is the intended zero-config state, not a degraded one.
- **A deployment that actually processes documents needs the worker environment
  on _both_ services.** Scope every variable to **Production only** — a Preview
  deployment sharing production storage and queue would write real user objects
  and real jobs from a pull request. See [`RUNBOOK.md`](RUNBOOK.md) §2 for the
  by-service table, including the two variable groups whose names suggest they
  are worker-only but are needed on the web as well
  (`PDFXYZ_WORKER_HEARTBEAT`, `PDFXYZ_LIFECYCLE_*`).
- **Secure-worker storage (optional, Phase 14):** object storage can be wired
  independently of the queue/processor by setting server-only S3-compatible
  variables in the deployment's environment. This enables real signed
  upload/download URL minting.
- **Secure-worker queue (optional, Phase 15):** the job queue can be wired
  independently of storage/processor by setting server-only Redis/Upstash REST
  variables. This enables real queue-backed job creation, status, cancel/expire,
  and idempotency. **A configured queue accepts jobs, but nothing runs them until
  the Phase 16 worker daemon (`pnpm worker:daemon`) is deployed and running against
  it** — a created job stays `queued`, and the status endpoint says so. Never claim
  remote processing is live on this basis alone.
- **When remaining secure workers / AI land:** add their keys in
  **Coolify → the application → Environment Variables** for the web tier, and
  `/opt/pdfxyz/.env.production` on the worker host for the worker tier (read at
  container CREATE, so recreate rather than restart). Server-only secrets must
  **not** be prefixed `NEXT_PUBLIC_` (that prefix exposes a value to the
  browser). Keep worker/AI credentials server-side only.
- **OCR (and every secure-worker tool) is disabled by default.** `/tools/ocr-pdf`
  reads `GET /api/worker/status` and honestly reports OCR unavailable in the browser;
  no scan is uploaded and no text is fabricated. Phase 23 ships a **real, optional** OCR
  backend (OCRmyPDF/Tesseract) that runs on the **out-of-band worker daemon** — never
  the web app — and is **off by default**: enable it on the worker with `PDFXYZ_OCR=on`
  and install an engine (see [`docs/OCR_BACKEND.md`](../docs/OCR_BACKEND.md)). Its
  config is **worker-side only — never `NEXT_PUBLIC_`**, names not values. See
  [`docs/WORKER_ARCHITECTURE.md`](../docs/WORKER_ARCHITECTURE.md).

### Optional: S3/R2-compatible secure-worker storage

Set these only in server-side environments. Do **not** use `NEXT_PUBLIC_`.
`PDFXYZ_STORAGE_PROVIDER=s3` is the explicit selector; without it the app falls
back to the safe disabled/remote-unimplemented storage provider.

| Variable                         | Required | Notes                                                                                           |
| -------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `PDFXYZ_STORAGE_PROVIDER`        | Yes      | Set to `s3` to enable this provider.                                                            |
| `PDFXYZ_S3_ENDPOINT`             | Yes      | S3-compatible origin only, e.g. AWS/R2/MinIO endpoint; no path/query/credentials.               |
| `PDFXYZ_S3_REGION`               | Yes      | Region string; R2 commonly uses `auto`.                                                         |
| `PDFXYZ_S3_BUCKET`               | Yes      | Private bucket name. Public listing must be disabled.                                           |
| `PDFXYZ_S3_ACCESS_KEY_ID`        | Yes      | Server-side key id; appears inside presigned URLs by S3 design but is never reported in status. |
| `PDFXYZ_S3_SECRET_ACCESS_KEY`    | Yes      | Server-side signing secret; never logged, serialized, or returned.                              |
| `PDFXYZ_S3_SESSION_TOKEN`        | Optional | Temporary credential token if used.                                                             |
| `PDFXYZ_S3_FORCE_PATH_STYLE`     | Optional | `true` for MinIO/some local-compatible deployments.                                             |
| `PDFXYZ_S3_KEY_PREFIX`           | Optional | Sanitized tenant/prefix segment; no traversal or spaces.                                        |
| `PDFXYZ_S3_UPLOAD_TTL_SECONDS`   | Optional | Default 900; must be 1–604800.                                                                  |
| `PDFXYZ_S3_DOWNLOAD_TTL_SECONDS` | Optional | Default 900; must be 1–604800.                                                                  |

Storage readiness is presence-only in `/api/worker/status`: it can say S3 storage
is ready, but never names bucket, endpoint, region, prefix, variable names, or
credential values. Queue and processor readiness remain separate; do not enable
remote processing claims until a real broker and worker service are deployed.

### Optional: Redis/Upstash-compatible secure-worker queue

Set these only in server-side environments. Do **not** use `NEXT_PUBLIC_`.
`PDFXYZ_QUEUE_PROVIDER=redis` (or `upstash-redis`) is the explicit selector;
without it the app falls back to the safe disabled/remote-unimplemented queue
provider. Works with Upstash Redis REST and any compatible HTTP Redis gateway that
supports Redis script execution (`EVAL`) for the Phase 21 atomic transition layer.
If the broker/gateway cannot execute those scripts, worker-owned transitions fail as
typed `unavailable` instead of silently falling back to unsafe read→write behavior.

| Variable                       | Required | Notes                                                                                                         |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------- |
| `PDFXYZ_QUEUE_PROVIDER`        | Yes      | Set to `redis` (or `upstash-redis`) to enable this provider.                                                  |
| `PDFXYZ_REDIS_REST_URL`        | Yes      | REST endpoint origin only, e.g. `https://<db>.upstash.io`; no path/query/credentials.                         |
| `PDFXYZ_REDIS_REST_TOKEN`      | Yes      | Server-side REST bearer token; sent only as an `Authorization` header, never logged, serialized, or returned. |
| `PDFXYZ_QUEUE_KEY_PREFIX`      | Optional | Sanitized key namespace (default `pdfxyz`); no traversal or spaces.                                           |
| `PDFXYZ_QUEUE_LEASE_SECONDS`   | Optional | Lease-duration ceiling; default 300, must be 5–3600.                                                          |
| `PDFXYZ_QUEUE_MAX_ATTEMPTS`    | Optional | Dead-letter cap on delivery attempts; default 5, must be 1–20.                                                |
| `PDFXYZ_QUEUE_JOB_TTL_SECONDS` | Optional | Retention TTL applied to every broker key; default 86400, must be 300–604800.                                 |

#### Sealing job passwords (Protect / Unlock)

A Protect or Unlock job carries the user's PDF password in its options, and the
queue stores options in the job's spec until the job finishes, is cancelled or
expires (or the TTL above lapses, if no worker ever claims it). Unsealed, that
is plaintext in the broker. `src/lib/workers/queue/sealed-options.ts` seals
every password field to a worker-only X25519 key before the spec is written:

| Variable                      | Where  | Notes                                                                    |
| ----------------------------- | ------ | ------------------------------------------------------------------------ |
| `PDFXYZ_JOB_SEAL_PRIVATE_KEY` | Worker | base64url raw 32-byte X25519 private key. Opens sealed options on claim. |
| `PDFXYZ_JOB_SEAL_PUBLIC_KEY`  | Web    | base64url raw 32-byte X25519 public key. Seals options before storing.   |

Generate a pair with
`node -e "const k=require('crypto').generateKeyPairSync('x25519');console.log('PRIVATE',k.privateKey.export({format:'jwk'}).d);console.log('PUBLIC',k.publicKey.export({format:'jwk'}).x)"`.
**Order matters:** set the private key on the worker and rebuild/redeploy the
worker image FIRST (it opens sealed and plaintext options alike), then set the
public key on the web tier. The other order fails every Protect/Unlock job
closed (the job fails; the password is not stored in the clear). A malformed
public key refuses password jobs rather than storing them unsealed. Verify with
`pnpm worker:prove-tools`: its protect → unlock chain only passes when the
worker could open what the web tier sealed.

Queue readiness is presence-only in `/api/worker/status`: it can say the queue is
ready and configured, but never names the endpoint, token, prefix, variable names,
or key names. **Enabling the queue does not enable processing** — with no worker
daemon running, `POST /api/jobs` (when storage is also ready) records a `queued`
job and returns `202`, and it stays queued. Deploy the Phase 16 worker daemon
(`pnpm worker:daemon`, see its checklist below) to drain the queue before
advertising that jobs complete.

### Optional: public-API abuse guard (off by default)

The in-app abuse guard (`src/lib/ratelimit`, Phase 33) is **disabled unless you
select a provider**. With nothing set every request is allowed and the guard
reports `enforced: false` — identical to pre-Phase-33 behavior. Set these only in
server-side environments; do **not** use `NEXT_PUBLIC_`.

| Variable                             | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PDFXYZ_RATE_LIMIT_PROVIDER`         | Selects the backend. Unset/`disabled` ⇒ no enforcement. `local-memory` ⇒ the per-process in-memory limiter (**not distributed** — see caveat; on a serverless platform each instance counts alone, so budgets are effectively N× and rarely trip — the ops posture honestly reports it as enforcing _per process_, never as a distributed guarantee). A remote name (`redis`/`upstash`/`remote`/…) ⇒ the shipped **distributed** provider (Phase 34) when a valid store is configured below — the guard **builds its own provider from the environment in whichever bundle serves the request** (measured 2026-08-09: on Vercel the boot hook's registration is a dead write, because `instrumentation.ts` and each route are separate bundles; the boot registration still works on single-process deployments) and reports `provider: "remote"`, `enforced: true`. With a remote name selected but **no** valid store, it resolves to `remote-unimplemented` and **skips honestly** (never fakes distributed enforcement). |
| `PDFXYZ_RATE_LIMIT_REDIS_REST_URL`   | Bare `https` origin of the distributed limiter store (Redis/Upstash-REST). **Web-tier** credential — deliberately distinct from the worker-only `PDFXYZ_REDIS_REST_URL`, so the public web pod never carries a worker secret. May point at the same managed instance as the queue.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PDFXYZ_RATE_LIMIT_REDIS_REST_TOKEN` | Bearer token for that store. Read only to build the auth header; never logged, returned, or surfaced. Server-only; never `NEXT_PUBLIC_`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `PDFXYZ_RATE_LIMIT_KEY_PREFIX`       | Optional key namespace (default `pdfxyz`); limiter keys live under `{prefix}:ratelimit:…`, never colliding with queue keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PDFXYZ_RATE_LIMIT_FAIL_MODE`        | How the guard degrades when the store errors: `open` (default) ⇒ allow, unenforced (a store outage never takes the API down); `closed` ⇒ deliberate `429` (shed load rather than serve unthrottled).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PDFXYZ_RATE_LIMIT_TRUST_PROXY`      | Truthy ⇒ attribute requests to a client via the header named by `PDFXYZ_RATE_LIMIT_CLIENT_IP_HEADER` (salted-hashed, never retained). Off by default; off ⇒ one shared bucket (a coarse global throttle).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PDFXYZ_RATE_LIMIT_CLIENT_IP_HEADER` | The ONE header the client address is read from (e.g. `cf-connecting-ip`). No default, no fallback list; unset ⇒ shared bucket (`remote-configured-shared`). Set it only after the origin is locked to the edge that writes it — see docs/RATE_LIMITING.md.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Notes specific to this feature:

- **Distributed enforcement runs on the WEB tier.** The guard is called by the public
  API route handlers, so the store credentials go on the **web** deployment (a small
  web-tier secret + the `PDFXYZ_RATE_LIMIT_*` vars above), NOT the worker. They are
  separate variable names from the queue's worker-only `PDFXYZ_REDIS_REST_*` precisely
  so the public web pod never inherits a worker secret (a load-bearing invariant — see
  `deployment-blueprint.test.ts`). You may set the same _values_ under these web-safe
  _names_ to reuse one managed instance. The committed k8s/compose examples ship with
  rate limiting **off**; the k8s README shows the exact web-tier secret + env snippet to
  turn it on.
- **⚠️ `local-memory` is not production distributed enforcement.** Its counters
  live in one process's heap, so behind N instances the effective budget is up to
  N× and a restart resets windows. It is a dev/test limiter and a coarse
  single-instance backstop — enable the distributed `redis`/`upstash` provider (or a
  real edge/WAF rule) before a high-traffic launch and keep the in-app guard as
  defense-in-depth.
- **Enabling the guard cannot break local-first tools.** The client-only tools
  never call the API, and the guard fails open (by default) on any internal error.
- **On deny it returns `429 rate_limited` + `Retry-After`**, with a content-free
  body that never names the caller. See [`SECURITY.md`](SECURITY.md),
  [`OBSERVABILITY.md`](OBSERVABILITY.md), and [`WORKER_ARCHITECTURE.md` §6](WORKER_ARCHITECTURE.md).

### Optional: client telemetry toggles (off by default)

Client error + Web-Vitals telemetry is **inert unless you point it at an ingest
endpoint**. With nothing set, no beacon is sent, the Web-Vitals listener is not
even mounted, and the CSP is unchanged. These are the only knobs:

| Variable                            | Effect                                                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_TELEMETRY_ENDPOINT`    | Where redacted reports are POSTed. Unset ⇒ telemetry disabled. Accepts a same-origin path (`/api/telemetry`) or an absolute `http(s)` URL; anything else is ignored and telemetry stays off. |
| `NEXT_PUBLIC_TELEMETRY_SAMPLE_RATE` | Optional `0`–`1` sampling rate (default `1`). `0` disables sending.                                                                                                                          |

Notes specific to this feature:

- **`NEXT_PUBLIC_` is correct here.** The browser must read the endpoint to send
  a beacon, so it is public by nature and is **not a secret** — unlike the
  server-only worker/AI credentials above. Never put a secret behind this prefix.
- **Payloads are redacted at the source.** Reports carry a coarse error name,
  a scrubbed message/stack, the current page URL reduced to origin+path, and a
  deep-scrubbed context — **never** file names, file contents, hand-off tokens,
  or a URL query string. See [`docs/SECURITY.md`](SECURITY.md).
- **CSP is handled for you.** If the endpoint is cross-origin, `next.config.mjs`
  adds exactly that origin to `connect-src` at build time; a same-origin path is
  already covered by `connect-src 'self'`. No manual CSP edit is needed.
- **These vars are build-time inlined.** Set them **before** the build — for
  this deployment that means a repository VARIABLE that `publish.yml` passes as
  a build arg, the way `NEXT_PUBLIC_STORAGE_CONNECT_SRC` is. Setting one in the
  running container does nothing: the value was baked when the image was built,
  and the only way to change it is a rebuild.
- We ship **no** ingest endpoint. Bring your own (a serverless route, a
  collector, or a third-party sink). Absent one, leave these unset.

## 4. Custom domain (pdf.xyz)

1. In **Coolify → the application → Domains**, list the hostnames it serves.
2. In **Cloudflare DNS**, point them at the web host:
   - apex `pdf.xyz`: `A` → `162.35.173.191`, **Proxied**;
   - `www`: `CNAME` → `pdf.xyz`, **Proxied**.
     Proxied is deliberate: it hides the origin IP and gives a valid edge
     certificate immediately. SSL/TLS mode is **Full** — the origin presents a
     self-signed certificate, which Full accepts and Full (strict) would not.

   **`www` redirects to the apex, permanently, from the app.** Because `www` is
   a proxied CNAME, requests for it reach the app with `Host: www.pdf.xyz`, and
   until 2026-09-27 the app served the whole site there with `200` (measured:
   `https://www.pdf.xyz/tools/merge-pdf` → `200 OK`, `x-nextjs-cache: HIT`) —
   every URL on two hosts, consolidated only by the canonical tag.
   `next.config.mjs` `redirects()` now answers every path on `www.pdf.xyz`
   with **308** to the same path and query on `https://pdf.xyz`
   (`src/deploy/www-redirect.test.ts` derives the host from `siteConfig.url`
   and runs the rule through Next's own route matcher). That is a claim about
   the image, not the wire: after the deploy, confirm
   `curl -sI https://www.pdf.xyz/tools/merge-pdf` answers `308` with
   `location: https://pdf.xyz/tools/merge-pdf`. It is not yet watched
   hourly: the assertion belongs in `check-public-surface.mjs` (with
   `redirect: "manual"`), added only once production serves it — the
   `/sitemaps/pages.xml` precedent in that file, so the watch cannot alarm
   during the deploy window.

   **http → https is a temporary redirect, and it is NOT fixed in this
   repo.** Measured 2026-09-27: a GET of `http://pdf.xyz/tools/merge-pdf` →
   `302 Found`, `Location: https://pdf.xyz/tools/merge-pdf`; `http://www.pdf.xyz/…`
   → `302` to `https://www.pdf.xyz/…` (so, with the `www` redirect above
   deployed, http+www takes two hops to the apex). **The status depends on the
   method:** `curl -sI` sends HEAD, and the same URLs answer HEAD with
   `307 Temporary Redirect` (re-measured 2026-09-27). Re-verify with
   `curl -s -o /dev/null -w '%{http_code}' <url>` (a GET, which is what a
   crawler sends), or expect `307` from `-I`.
   Nothing in this repository issues it. Both responses carried
   `cf-cache-status: DYNAMIC` and a 5-byte body reading `Found`, which points
   at the origin proxy (Coolify's Traefik HTTP→HTTPS redirect) rather than a
   Cloudflare edge redirect — but either way it is fixed outside the repo.
   **Owner action:** in Cloudflare, SSL/TLS → Edge Certificates → turn on
   **Always Use HTTPS** (documented as a `301` at the edge, before the request
   reaches Coolify), and optionally a Redirect Rule `http://www.pdf.xyz/*` →
   `https://pdf.xyz/${1}`, 301, preserve query string, so http+www is one hop.
   Then re-request both `http://` URLs with a GET and with HEAD, and confirm
   both statuses are `301`/`308` — read them, do not assume them from the
   setting's name.

3. `beta.pdf.xyz` also resolves here and is marked **noindex** per-domain in
   Coolify. That pairing is watched hourly by
   [`check-public-surface.mjs`](../scripts/check-public-surface.mjs) in both
   directions: beta must stay hidden, the apex must stay indexable.
4. Confirm `siteConfig.url` in `../src/lib/site.ts` is `https://pdf.xyz` — it is the
   `metadataBase` for canonical/OG URLs, robots, and the sitemap.

**HSTS note:** the app sends `Strict-Transport-Security` with `preload` in
production. This is correct for a dedicated HTTPS domain, but it commits the
apex + subdomains to HTTPS. Only submit to the [HSTS preload list](https://hstspreload.org/)
once you are certain every current and future subdomain will always serve
HTTPS.

## 5. Preview → production workflow

- **Pull requests** run CI only; there is no preview deployment.
  CI (`../.github/workflows/ci.yml`) runs typecheck, lint, unit tests, the worker
  no-config honesty smoke, build, and the Playwright smoke suite on every PR. A
  second workflow (`../.github/workflows/container.yml`) builds both the `web` and
  `worker` image targets and runs the worker no-config smoke **inside** the built
  worker image.
- **`main`** is the production branch — merges deploy to `pdf.xyz`.
- Branch model: feature work happens on `phase-*` branches (e.g.
  `phase-4-production-hardening`). Open a PR into `main`; **do not** deploy
  straight to production from a feature branch.
- **Rollback:** every publish also pushes an image tagged with its commit sha,
  so a revert is either `git revert` + merge — which re-runs the whole pipeline,
  wire hold included — or, faster, pointing the Coolify resource at the previous
  sha tag and redeploying. Prefer the revert: it leaves `main` and the running
  image agreeing with each other.

## 6. Post-deploy checklist

Run against the live/preview URL:

```bash
# Security headers
curl -sI https://pdf.xyz | grep -iE 'content-security-policy|x-frame-options|strict-transport|referrer-policy|permissions-policy|x-content-type'

# Crawl + share surfaces
curl -s https://pdf.xyz/robots.txt
curl -s https://pdf.xyz/sitemap.xml | head
curl -sI https://pdf.xyz/opengraph-image | grep -i content-type
```

- [ ] Security headers + CSP present (no CSP console errors on tool pages).
- [ ] `robots.txt` points at the sitemap; `sitemap.xml` lists tool pages.
- [ ] OG image renders (paste a tool URL into a link-preview debugger).
- [ ] Core in-browser tools work (merge two PDFs end-to-end).
- [ ] Lighthouse: performance, SEO, and accessibility are green.
- [ ] `GET /api/worker/operations` returns a content-free web-vantage operations snapshot:
      no provider values, bounded subsystem health, and a single `recommendedAction`.
      With `PDFXYZ_WORKER_HEARTBEAT` disabled, `daemonObserved:false` is neutral; with it
      enabled and Redis configured, `daemonObserved:true` requires a fresh heartbeat.
      Use worker-side daemon logs for actual processing details.

## Phase 32 deployment blueprints and scheduler examples

Phase 32 adds copy-and-adapt deployment templates under [`docs/examples/deployment`](examples/deployment):

- Docker Compose full-topology blueprint: public `web`, private `worker`, optional local Redis-REST broker shim, optional ClamAV scanner, and placeholder-only env file.
- systemd examples: `pdfxyz-worker-daemon.service` for the long-running worker plus `pdfxyz-ops-check.service`/`.timer` for scheduled health evaluation.
- Kubernetes examples: namespace, ConfigMap, placeholder Secret, web Deployment/Service, worker Deployment, and `worker:ops-check` CronJob.
- GitHub Actions fixture gate: runs `worker:ops-check --file` against committed content-free fixtures without real credentials.

Validate templates locally with:

```bash
pnpm deploy:examples:check
pnpm test src/deploy/deployment-blueprint.test.ts src/deploy/scheduler-templates.test.ts
```

Honesty boundary: these examples were statically validated here; they were not applied to a real Docker daemon, Kubernetes cluster, cloud bucket, broker, DNS/TLS, or pager. Replace placeholders and provision secrets/infrastructure out-of-band before using them.

## Phase 12 worker provider checklist

Production worker rollout now requires concrete providers for object storage and queueing behind the typed contracts in `src/lib/workers/storage/` and `src/lib/workers/queue/`. Configure private encrypted storage, lifecycle deletion, signed upload/download URL TTLs, a broker-backed queue, idempotency storage, and an authenticated delete-now path before enabling remote processing. Until those adapters exist, remote-configured mode must continue returning typed not-implemented/not-configured responses rather than minting dummy URLs or jobs.

## Phase 14 S3-compatible storage checklist

Phase 14 ships a real S3/R2/MinIO-compatible object-storage provider behind the
Phase 12 storage contract. It can mint signed upload/download URLs and execute
server-side delete-now when `PDFXYZ_STORAGE_PROVIDER=s3` plus the required
server-side S3 variables are valid. Before using it for production traffic:

- Create a private, encrypted bucket with public listing/access disabled.
- Configure lifecycle deletion for input and artifact prefixes as a backstop; the
  app's TTLs are not a substitute for bucket lifecycle rules. As of **Phase 41** the
  storage-backed download route additionally enforces the artifact retention window
  **at retrieval time**: the worker signs the window as content-free object metadata
  (`x-amz-meta-artifact-lifecycle`, no new env config — it reuses the existing
  artifact TTL) and the app denies a logically-expired object `410 Gone` **before**
  streaming a byte, even in the gap between its deadline and the bucket rule reaping
  it. This is app-level access denial, **not** a deletion guarantee and **not** a
  substitute for the bucket lifecycle rule — configure the bucket rule anyway (it is
  the actual deletion backstop; watch `worker_artifact_expiry_total{state="expired"}`
  for drift, i.e. the bucket still serving objects past their window). Legacy objects
  written before Phase 41 carry no lifecycle metadata (`state="unknown"`) and are
  served honestly, relying on the bucket rule alone until they age out.
- Add a bucket **CORS policy** for the direct-transfer paths: the browser still
  uploads bytes **directly** against a signed `PUT`, so allow the app's exact
  origin(s) for `PUT` (uploads), permit the `content-type` request header, and
  expose `ETag`; a valid signature is otherwise blocked by the browser. As of
  **Phase 39, artifact _downloads_ are proxied through the app** — the opaque route
  `GET /api/artifacts/:artifactId` reads the object server-side and streams it, so
  the browser never touches a signed download URL and bucket CORS for `GET` is not
  required for the app's own downloads (still allow `GET`/`DELETE` for any
  out-of-band tooling and delete-now). Downloads therefore flow through the app
  server by design (no signed link ever reaches the client); size app egress
  accordingly.
- Keep upload TTLs short (default: 15 minutes) and verify clocks are in sync for
  SigV4 signing. The server-side download GET is signed for a short internal window
  (~5 min) and never leaves the server; artifact `expiresAt` is the retention window.
- Use a narrow IAM/R2 token that can only put/get/delete under the configured
  prefix.
- Confirm `/api/worker/status` reports storage ready without exposing bucket,
  endpoint, region, key id, prefix, variable names, or secret values.
- Remember this is **storage only**: jobs still require a real queue adapter and a
  separate sandboxed worker process before remote processing can be enabled.

## Phase 15 Redis/Upstash queue checklist

Phase 15 ships a real Redis/Upstash-compatible **queue** provider behind the Phase
12 queue contract. It records real `queued` jobs and serves status/cancel/expire/
idempotency (plus the worker-claim surface) when `PDFXYZ_QUEUE_PROVIDER=redis` plus
the required REST variables are valid. Before using it for production traffic:

- Provision a private Redis/Upstash database with REST enabled; use a token scoped
  to that database only. Prefer a per-environment database (or a distinct
  `PDFXYZ_QUEUE_KEY_PREFIX`) so preview and production never share job state.
- Enable in-transit encryption (Upstash REST is HTTPS) and encryption at rest.
- Leave `PDFXYZ_QUEUE_JOB_TTL_SECONDS` unset. Every key already auto-expires at
  the default, comfortably past the retention window, and it is the backstop that
  keeps no job state around forever. The job record holds the file's name, and
  `/privacy`, the FAQ and the homepage state its lifetime from that default
  (`RETENTION_WINDOWS.jobRecord`), because a static page cannot read this
  variable. Changing it makes all three false until the copy changes with it
  (`src/app/job-record-window.test.tsx` fails on a doc that advises otherwise).
- Tune `PDFXYZ_QUEUE_LEASE_SECONDS` (lease ceiling) above the worst-case job slice
  and `PDFXYZ_QUEUE_MAX_ATTEMPTS` so only genuinely transient failures retry before
  a job is dead-lettered.
- Confirm `/api/worker/status` reports the queue ready/configured without exposing
  the endpoint, token, prefix, variable names, or key names.
- **This is the queue only.** With no worker daemon deployed, a created job stays
  `queued` forever (until its TTL) and nothing is processed. Do **not** tell users
  jobs complete until the Phase 13 executor is deployed as a separate worker (next
  section) draining this queue. Enable storage _and_ queue together, then the
  worker, before advertising end-to-end processing.

## Phase 13 worker executor checklist

Phase 13 adds the **execution foundation** — a processor registry and an executor
loop (`src/lib/workers/processor/` + `src/lib/workers/executor/`) — but ships **no
long-running worker in the app runtime**. Importing the executor starts nothing;
it must be _driven_. Before enabling remote processing:

- **Run the executor out-of-band.** Deploy a **separate, sandboxed worker
  process** (not a Vercel serverless function on the request path) that constructs
  `createWorkerExecutor({ queue, storage, registry })` against the real broker +
  bucket adapters and calls `drain()` on an interval or on queue notifications.
  The Next.js app must never spawn it.
- **Implement the adapters, not the loop.** The loop is done; wire real
  `ClaimableQueue`, `ExecutorStorage`, and processor runners behind the existing
  contracts. The native `deep`-compression and **OCR (OCRmyPDF/Tesseract, Phase 23)**
  runners already ship — both use fixed argv arrays and fixed temp paths (no
  user-supplied paths, no shell string interpolation); the Phase 24 worker image
  already ships the OCR engines + English data, so enabling OCR in production is just
  `PDFXYZ_OCR=on` ([`OCR_BACKEND.md`](../docs/OCR_BACKEND.md)).
- **Tune lease & retries.** Set `leaseMs` above the worst-case job duration and
  heartbeat long jobs, so a slow job is not redelivered under a healthy worker;
  set `maxAttempts` so only genuinely transient (`retryable`) failures retry.
- **Scan for real.** The executor's `scanning` phase runs the Phase 22 malware-scan
  gate: point `PDFXYZ_MALWARE_SCANNER` at an **optional ClamAV/clamd** endpoint and an
  infected or unscannable input is blocked before processing; unconfigured, it is an
  honest no-op (nothing scanned, and nothing is ever _reported_ as scanned). Deploy
  clamd (e.g. as a sidecar) to scan for real, and arm `PDFXYZ_WORKER_REQUIRE_SCAN`
  where scanning is mandatory.
- **OCR for real.** OCR is a real, optional backend (Phase 23), off by default. The
  Phase 24 worker image already ships the engines — OCRmyPDF (preferred, for
  PDF→searchable PDF + text) and Tesseract (images) — plus English
  (`tesseract-ocr-eng`) language data, so enabling OCR in production is just
  `PDFXYZ_OCR=on` on top of the usual queue/storage; add more `tesseract-ocr-<lang>`
  packs to the image only if you advertise more languages. `PDFXYZ_OCR=on` is
  **necessary but not sufficient** — confirm with `pnpm worker:daemon --dry-run-status`
  (the `ocr_health` line reports `enabled`/`ready`/`engine`), and arm
  `PDFXYZ_WORKER_REQUIRE_OCR` where OCR is mandatory, so the daemon refuses to start
  (exit `4`) without a ready engine. With nothing configured, `ocr-pdf` fails honestly
  as `not_implemented` — never a fabricated result. **Real end-to-end user-document OCR
  recognition validation stays out-of-band** — the image smoke proves the engine is
  installed and reports ready, not that any document OCRs correctly. See
  [`docs/OCR_BACKEND.md`](../docs/OCR_BACKEND.md).
- **OCR job status now carries safe metadata (Phase 26).** Once OCR is enabled, a
  completed `ocr-pdf` job's status (`GET /api/jobs/:id`) includes `results.ocr` —
  structural, content-free metadata (engine family from the closed set
  `ocrmypdf`/`tesseract`/`unknown`, validated languages, output kind, page count,
  sidecar character count). As of Phase 27 those produced-kind flags and page/character
  counts are derived from the artifacts **actually produced** — the searchable-PDF page
  count is measured from the produced PDF's bytes, never the input — so a missing or
  invalid output fabricates nothing. It never carries recognized text, a filename, object key,
  signed URL, or path; it is written only on a genuinely completed job and dropped when
  the outputs are deleted. Nothing new to configure — it rides the existing job record;
  the recognized text itself remains download-only in the artifact. If you proxy or log
  job-status responses, note `results.ocr` is safe to retain (it is a _description_ of
  the output, never the output).
- **Keep it presence-only.** `/api/worker/status` exposes
  `providers.processor.executor` (mode/ready/detail) — confirm no broker name,
  worker URL, key, or variable ever appears there. `remote-configured` must keep
  reporting `executor.mode: "not-implemented"` until the worker is live.

## Phase 16 worker daemon checklist

Phase 16 ships the **out-of-band worker daemon runner** that Phase 13's checklist
called for — `scripts/worker-daemon.ts`, run with `pnpm worker:daemon`. It is the
one process that actually drains the queue; the Next.js app never becomes it.

- **Run it as a separate process.** In sandboxed worker infrastructure (a container,
  VM, or worker dyno — _not_ a Vercel serverless function on the request path), give
  the process the same server-only S3/R2 **and** Redis/Upstash variables the web app
  uses, then run one of:

  ```bash
  pnpm worker:daemon --drain          # process the current backlog once and exit
  pnpm worker:daemon --once           # smoke-test a single job
  pnpm worker:daemon                  # long-running: drain, then poll (default --loop)
  pnpm worker:daemon --dry-run-status # report readiness only; claims nothing
  ```

  Tuning: `--max-ticks=<n>` caps total ticks, `--idle-sleep-ms=<ms>` sets the poll
  interval when idle (default 1000; it grows to 15000 after a quiet half minute only on a
  broker that charges for each request), `--lease-ms=<ms>` requests the per-claim lease.
  The Redis queue grants no more than `PDFXYZ_QUEUE_LEASE_SECONDS`, and the daemon
  logs a `lease_clamped` event when that shortens the request (`--help` has the bounds).

- **Smoke-test before advertising processing.** `pnpm worker:daemon --dry-run-status`
  exits `0` only when the queue _and_ storage are both configured (drainable) and
  `2` otherwise — wire it into a health check. It claims no job and processes nothing.
- **It refuses to fake work.** With no drainable queue + storage the daemon exits `2`
  (not configured); a processor with no runner (OCR, or `deep` compression with no
  native engine) fails the job honestly (`not_implemented`) — it never fabricates a
  completion. **Lossless compression needs no extra dependency** (a pure-JS
  repack), only a worker that can start the process it reads a PDF in; where none can
  start, every Compress job fails as `not_implemented`; **deep image compression completes only when a native engine is
  installed on the worker host** (see the next bullet).
- **Install a native engine for deep compression (Phase 17).** The daemon's
  compression processor auto-detects **Ghostscript (`gs`), qpdf, or mutool** on the
  worker's `PATH` and runs the first it finds — so the worker **container image** must
  ship one for `deep` jobs to complete (e.g. `apt-get install -y ghostscript` in the
  worker Dockerfile). Lossless needs no engine. Native compression can be tuned or hard-
  disabled with the `PDFXYZ_NATIVE_COMPRESSION` / `PDFXYZ_COMPRESSION_*` server-side
  variables (presence/shape only; never `NEXT_PUBLIC_`); see the compression-engine
  config (`src/lib/workers/compression/native-config.ts`).
- **Verify the deep engine with the health signal.** Alongside `readiness`, the daemon
  emits a content-free `compression_health` line — `{ lossless, deep, engines }`.
  `lossless` is `false` only where the worker cannot start the process it reads a PDF in.
  This is **distinct from `drainable`**: a worker can be drainable yet lossless-only.
  Smoke-test the image with `pnpm worker:daemon --dry-run-status` and confirm
  `compression_health.deep` is `true` (and `engines` lists your installed engine)
  before advertising deep compression.
- **Worker output filenames are display-only metadata (Phase 18).** Upload signing
  can carry a sanitized `x-amz-meta-filename`, and job specs can carry sanitized
  `inputNames`, so worker outputs can download as useful names such as
  `invoice-compressed.pdf`. These names are never used as object keys, Redis keys,
  signed URL paths/queries, status payloads, telemetry, or daemon logs; if metadata
  is absent, the deterministic content-type fallback (`document-compressed.pdf`) is
  still used.
- **Logs are content-free.** The daemon prints structured JSON with a run mode, tick
  counters, an opaque job id/attempt, an error _code_, and the presence-only
  `compression_health` booleans/engine names only — never a filename, byte count,
  object key, URL, option value, or secret. Ship stdout to your log sink as-is.
- **Shut it down cleanly.** SIGINT/SIGTERM lets the in-flight tick finish and the
  loop exit; a second signal forces an immediate stop. The signal has to reach the
  daemon, so start it as the container image does, with node itself
  (`node --import tsx scripts/worker-daemon.ts`): `pnpm worker:daemon` is for a
  terminal, and pnpm exits on the signal without waiting for it. See
  [Stopping the worker container](#stopping-the-worker-container). Run several replicas safely —
  the broker's atomic claim (RPOP/ZREM) guarantees no two workers run the same job.
- **Still operator-owned:** lifecycle-enforced bucket deletion and native `deep`/OCR
  runners remain your responsibility. Malware scanning now ships as an **optional gate**
  (Phase 22 — configure `PDFXYZ_MALWARE_SCANNER` and run a clamd service), but the clamd
  daemon itself is operator-owned; the worker daemon changes none of those honesty
  boundaries.

## Phase 19 worker container & deployment artifacts

Phase 19 makes the split between the **web app** and the **worker daemon**
concrete infrastructure. Both tiers now ship as images from the same pipeline
(§1), but they remain separate processes on separate hosts: the web app never
runs the daemon, and the worker image never carries the site. The artifacts:

| File                                                              | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`Dockerfile`](../Dockerfile)                                     | Multi-stage build with two independent targets, `web` and `worker`.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [`.dockerignore`](../.dockerignore)                               | Keeps `node_modules`, `.next`, `.env*`, and the `.claude-*.md` prompts out of every image layer.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [`docker-compose.worker.yml`](../docker-compose.worker.yml)       | Example web + worker composition; placeholder env **names** only, no values.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [`.env.worker.example`](../.env.worker.example)                   | The worker's server-only variables with obvious placeholders; copy to a git-ignored `.env`.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `scripts/worker-smoke.sh` (`pnpm worker:smoke`)                   | No-config honesty smoke; asserts the daemon refuses to fake work and rejects bad flags.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `scripts/worker-image-smoke.sh` (`pnpm worker:image-smoke`)       | Image-level native-engine + OCR presence/readiness smoke; runs inside the built worker image.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `scripts/worker-engines.sh` (`pnpm worker:engines`)               | Node-free `command -v` engine preflight (`0` ok / `1` usage / `3` a required engine missing); honors the opt-in require-flags. Runs in or out of the image.                                                                                                                                                                                                                                                                                                                                                        |
| `scripts/worker-ocr-proof.sh` (`pnpm worker:ocr-proof`)           | Deterministic OCR **recognition** proof on a synthetic fixture (Phase 25): gs renders a sentinel raster, Tesseract OCRs it, the sidecar must contain the sentinel. `0` pass / `2` engine missing / `3` proof failed. Presence-only, content-free, self-cleaning; runs inside the built worker image.                                                                                                                                                                                                               |
| `scripts/worker-ocrmypdf-proof.sh` (`pnpm worker:ocrmypdf-proof`) | Deterministic OCRmyPDF **searchable-PDF** proof on a synthetic fixture (Phase 27): gs's `pdfimage` device builds an **image-only** PDF, `pdftotext` confirms the source has no selectable text, OCRmyPDF adds a text layer, and the same `pdftotext` confirms the **output** yields the sentinel (image-only → searchable) with the sidecar corroborating. `0` pass / `2` tool missing (gs/ocrmypdf/pdftotext) / `3` proof failed. Presence-only, content-free, self-cleaning; runs inside the built worker image. |

### Build the two images separately

The web and worker are **completely separate final images** — the web image
cannot run the daemon and ships no PDF engines; the worker image never bundles
the site (`.next`) and never serves HTTP. Build one or the other by target:

```bash
docker build --target worker -t pdfxyz-worker:local .   # Ghostscript/qpdf/mutool + Tesseract/OCRmyPDF + daemon
docker build --target web    -t pdfxyz-web:local .        # Next.js site only
```

- **Native engine dependencies.** In one apt layer the `worker` stage installs
  **Ghostscript, qpdf, and `mupdf-tools`** (`mutool`) so `deep` image compression
  can run, plus the OCR stack — **`ocrmypdf`, `tesseract-ocr`, and
  `tesseract-ocr-eng`** (English language data; the `-eng` pack is listed explicitly
  because `--no-install-recommends` would otherwise skip the language pack). Tesseract
  is the guaranteed baseline (image → searchable PDF/text); OCRmyPDF is the PDF-first
  engine that adds a text layer to a scanned PDF (it wraps Tesseract + Ghostscript).
  The same apt layer also installs **`poppler-utils`** (which provides `pdftotext`) as
  **proof-only** tooling — used solely by the Phase 27 searchable-PDF proof to confirm
  the OUTPUT is selectable, and **not** on the OCR runtime path. Lossless structural
  repack needs none of them, and the `web` stage installs no engines — nor `pdftotext` —
  by design.
- **The daemon needs no build.** Node runs `scripts/worker-daemon.ts` with `tsx` as
  its TypeScript loader (`node --import tsx scripts/worker-daemon.ts`), so
  the worker image copies `src/`, `scripts/`, `tsconfig.json`, and `node_modules`
  (which includes `tsx`) — but not the web build.
- **Provider config comes from the environment at run time**, never baked into a
  layer. Give the worker container the same server-only S3/R2 **and** Redis/Upstash
  variables from [`.env.worker.example`](../.env.worker.example) (see the tables
  above). They must **not** be `NEXT_PUBLIC_`.

### Stopping the worker container

A deploy is a `docker stop`: SIGTERM, a grace period, then SIGKILL. The image's first
process is Debian's `tini`. It passes SIGTERM to the daemon, waits for it, and ends
with its exit status. The daemon finishes the job in hand, takes no other, and exits
`0`; with nothing to do it exits at once, and a start-up proof that was running is
dropped with its browser. A worker that has not said `start` yet has claimed nothing
and ends with `143`.

- **Give it time.** Docker waits 10 seconds unless told, so the compose examples set
  `stop_grace_period: 30s` and the Kubernetes one `terminationGracePeriodSeconds: 30`.
  A job that needs longer is cut (exit `137`), and the next worker runs it again from
  the start when its lease has run out. The same happens if the stop is sent twice: the
  second signal ends the daemon at once (exit `130`).
- **Do not put anything in front of it.** Until 2026-12-23 the image started
  `pnpm worker:daemon`. pnpm exits on SIGTERM at once, so the container ended within a
  second and the running job was cut although it had 30. In Kubernetes use `args`, not
  `command`: `command` replaces the image's entrypoint.
- **`tini` also collects ended processes** whose parent is gone, mostly Chromium's
  helpers. pnpm did not, and they stayed in the process table until the next restart.
- **Neither the start nor the health check needs a network or a package manager.** pnpm
  is not in the image: Corepack fetches it from the npm registry when a proof command
  (`docker run --rm <image> pnpm worker:smoke`) asks for it, and only then.

CI stops the built image in the middle of a job on every pull request
([`scripts/worker-stop-proof.mjs`](../scripts/worker-stop-proof.mjs)).

### Starting the worker container

The daemon takes jobs as soon as its configuration is read, the guardrails have
passed and the process that reads visitors' PDFs has started: the log line
`start`. What it can do is proved after that, beside the jobs, one proof at a
time, and a running job goes first (`src/lib/workers/daemon/warm-start.ts`). On a
queue that is never empty the proofs wait 30 seconds each and 2 minutes in all,
then run beside the jobs.

- **Until 2026-12-23 every proof ran before the first job.** Each release left the
  queue waiting for them.
- **While it proves**, its heartbeat names what is not proved yet (`pending`) and
  gives no value for it. A page offers such an option only when its proof has
  answered. An open page asks again by itself and offers a button that adds the
  new options. The worker-capability row is `unknown`, and its `detail` in
  `/api/worker/operations` names what is "still proving".
- **In the log**, each proof writes `proof_started` and `proof` (`yes`, `no`,
  `again`, `threw` or `timed_out`, and its time), and the last is followed by
  `heartbeat_proofs`. `again` is a no beside a running job: it is asked once
  more at the end. One that threw or took over 5 minutes (20 for
  `translatePdfLanguages`) costs its own option only. The row is then `blocked`;
  which option it is, the `/status` page does not say: read the log or the row's
  `detail` in `/api/worker/operations`.
- **`--once`, `--drain` and an unconfigured start** still prove first.

CI starts the built image on a queue of its own on every pull request and checks
all of this, a stop in the middle of a proof included
([`scripts/worker-start-proof.ts`](../scripts/worker-start-proof.ts)).

### Health checks and smoke commands (no secrets required)

- **Container `HEALTHCHECK`** runs the daemon's file with `--dry-run-status`: exit `0`
  when the queue **and** storage are configured (drainable), `2` otherwise. It
  claims no job and processes nothing. `pnpm worker:daemon:status` is the same
  probe as a package script, for a terminal. It says that the worker is
  configured, not that it has proved everything, so it can be healthy while the
  proofs still run; until they have ended it publishes no heartbeat of its own.
- **No-config honesty smoke** — `pnpm worker:smoke` — runs the real CLI in a
  scrubbed environment and asserts the honest exit-code contract (`--help` → 0;
  `--dry-run-status` / `--once` / `--drain` → 2; bad/conflicting flags → 1). It is
  deterministic and offline, so it runs in CI without any provider wired.
- **Verify the deep engine** on the built image with
  `docker run --rm pdfxyz-worker:local pnpm worker:daemon --dry-run-status` and
  confirm the `compression_health` line reports `deep: true` with your engine in
  `engines` before advertising deep compression.

### Not exercised here / still out-of-band

- The **Docker image build is not run in this repository's local environment** (no
  reachable Docker daemon). It **is** built in CI — see the Phase 20 section below —
  and the Dockerfile structure, the web ↔ worker separation, and the "no committed
  secrets" rule are also pinned by static tests under `src/deploy/`. Build and run
  the images in real worker infrastructure before trusting them.
- Still operator-owned and **not** provided by these artifacts: real secrets and a
  provisioned S3/R2 bucket + Redis/Upstash broker, the actual worker deployment
  (orchestrator/scheduler), lifecycle-enforced bucket deletion, malware scanning,
  and the native `deep`/OCR runners themselves. None of these artifacts fake any of
  that — with nothing configured the worker honestly reports "not configured."

## Phase 19 operator runbook: lifecycle, readiness & guardrails

Phase 19 also adds operator tooling to deploy the daemon **safely** and verify its
configuration without exposing secrets. Everything below is presence/shape-only,
content-free, and offline — no command here makes a live cloud call.

### Required env groups (server-only; never `NEXT_PUBLIC_`)

| Group                   | Variables                                                                                                                                                                                                                   | Purpose                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage                 | `PDFXYZ_STORAGE_PROVIDER=s3`, `PDFXYZ_S3_ENDPOINT`, `PDFXYZ_S3_REGION`, `PDFXYZ_S3_BUCKET`, `PDFXYZ_S3_ACCESS_KEY_ID`, `PDFXYZ_S3_SECRET_ACCESS_KEY` (+ optional `…_FORCE_PATH_STYLE`, `…_KEY_PREFIX`, TTLs)                | Signed I/O + delete.                                                                                                                                                                                                                                                                                                                                           |
| Queue                   | `PDFXYZ_QUEUE_PROVIDER=redis`, `PDFXYZ_REDIS_REST_URL`, `PDFXYZ_REDIS_REST_TOKEN` (+ optional lease/attempts/TTL)                                                                                                           | Claim/complete jobs.                                                                                                                                                                                                                                                                                                                                           |
| Compression             | `PDFXYZ_NATIVE_COMPRESSION` (auto by default), optional engine pin + absolute binary overrides                                                                                                                              | Deep image compression.                                                                                                                                                                                                                                                                                                                                        |
| OCR _(optional)_        | `PDFXYZ_OCR` (`on`/`off`, **off by default**), optional `PDFXYZ_OCR_ENGINE` (`ocrmypdf`/`tesseract`), absolute binary overrides, `PDFXYZ_OCR_TIMEOUT_MS` / `_MAX_INPUT_BYTES` / `_MAX_OUTPUT_BYTES` / `_TMPDIR`             | Optional OCR backend (Phase 23). Requires an engine installed on the worker. See [`OCR_BACKEND.md`](../docs/OCR_BACKEND.md).                                                                                                                                                                                                                                   |
| Retention _(optional)_  | `PDFXYZ_RETENTION_INPUT_TTL_MINUTES`, `PDFXYZ_RETENTION_ARTIFACT_TTL_MINUTES`, `PDFXYZ_RETENTION_MULTIPART_ABORT_HOURS`, `PDFXYZ_RETENTION_NONCURRENT_VERSION_DAYS`                                                         | Tighten the lifecycle backstop (≤ 7-day ceiling).                                                                                                                                                                                                                                                                                                              |
| Lifecycle _(optional)_  | `PDFXYZ_LIFECYCLE_PROVIDER` (`aws-s3`\|`cloudflare-r2`\|`minio`\|`generic`), `PDFXYZ_LIFECYCLE_VALIDATED=true`, `PDFXYZ_LIFECYCLE_VERSIONED`                                                                                | Declare that the generated policy is applied and verified. Back the assertion with evidence via `--lifecycle-verify` (§3).                                                                                                                                                                                                                                     |
| Guardrails _(optional)_ | `PDFXYZ_WORKER_STRICT`, `PDFXYZ_WORKER_REQUIRE_DRAINABLE`, `PDFXYZ_WORKER_REQUIRE_DEEP_ENGINE`, `PDFXYZ_WORKER_REQUIRE_LIFECYCLE`, `PDFXYZ_QUEUE_REQUIRE_ATOMIC`, `PDFXYZ_WORKER_REQUIRE_SCAN`, `PDFXYZ_WORKER_REQUIRE_OCR` | Fail fast on a dangerous production state. `PDFXYZ_QUEUE_REQUIRE_ATOMIC` (also implied by strict) rejects a deployment whose queue cannot guarantee atomic, race-safe transitions (`queue_atomic_unsupported`); `PDFXYZ_WORKER_REQUIRE_SCAN` / `PDFXYZ_WORKER_REQUIRE_OCR` (opt-in, **not** implied by strict) require an active scanner / a ready OCR engine. |

Copy [`.env.worker.example`](../.env.worker.example) to a git-ignored `.env`. Values
are read only to sign/authenticate inside the worker; they are never logged,
serialized, or returned.

### 1. Dry-run health (readiness + posture, claims nothing)

```bash
pnpm worker:daemon --dry-run-status   # exit 0 drainable · 2 not configured · 4 guardrail error
```

Emits content-free JSON: `readiness` (queue/storage/drainable), `compression_health`
(`deep`/`engines`), `deployment_readiness` (`posture` + a `facet` line each for
storage, queue, engine, lifecycle, **malware-scan**, **ocr**), and a `guardrails`
summary. Use it as the pre-advertise smoke. The container `HEALTHCHECK` is the same
probe, started with node.

### 2. Evaluate deployment guardrails

```bash
pnpm worker:daemon --check                        # exit 0 clean · 4 on any error violation
PDFXYZ_WORKER_STRICT=true pnpm worker:daemon --check   # enforce production requirements
```

A _selected-but-invalid_ provider (e.g. `PDFXYZ_STORAGE_PROVIDER=s3` with a typo'd
variable) is an **error**, not a silent fallback. Run modes (`--once`/`--drain`/
`--loop`) run the same check and refuse to start (exit `4`) on an error.

### 3. Generate, apply & verify a lifecycle policy

```bash
# Print an AWS S3 policy for a versioned bucket under a key prefix (exit 0):
pnpm worker:daemon --lifecycle-policy --provider=aws-s3 --key-prefix=pdfxyz --versioned

# Extract just the document to apply:
pnpm worker:daemon --lifecycle-policy --provider=aws-s3 | jq -r 'select(.event=="lifecycle_policy").document' > lifecycle.json
aws s3api put-bucket-lifecycle-configuration --bucket <your-bucket> --lifecycle-configuration file://lifecycle.json
```

`--provider` defaults to any declared `PDFXYZ_LIFECYCLE_PROVIDER` (else `generic`).
A malformed retention override refuses generation (exit `1`) rather than emitting a
policy from silent defaults.

**Verify the applied policy (Phase 25).** After applying the rules, confirm the bucket
actually enforces the generated backstop — evidence, not just an assertion. You export
the live config out-of-band (the app never reads the bucket) and hand it to the daemon:

```bash
# Export the LIVE bucket lifecycle config (your credentials, out-of-band):
aws s3api get-bucket-lifecycle-configuration --bucket <your-bucket> > observed.json

# Verify it against the policy the app would generate. No cloud call happens here.
pnpm worker:daemon --lifecycle-verify --provider=aws-s3 --versioned --observed=observed.json
#   exit 0 verified · 2 unknown (no --observed supplied) · 4 drift or malformed document
```

The exported document is content-free (rule ids, structural prefixes, `Status`, day
counts — no bucket, endpoint, or credential), so it is safe to keep in CI. The output
reports each generated rule as `satisfied`/`stricter`/`weaker`/`disabled`/`missing`
plus a reconciliation plan; a `drift` verdict (exit `4`) means a backstop is not
actually in force. Only after verifying should you set `PDFXYZ_LIFECYCLE_PROVIDER` +
`PDFXYZ_LIFECYCLE_VALIDATED=true` so the readiness facet reports `validated`. See the
example exports and README in [`examples/lifecycle/`](examples/lifecycle/).

Two honesty caveats, both fail-safe (they never turn a real gap into `verified`):

- **Pass `--versioned` on a versioning-enabled bucket**, so the noncurrent-version and
  delete-marker backstops are checked; without it they are skipped. The daemon flags
  this with a `note` when the exported config itself contains version-cleanup rules.
- **Only pure-prefix (or whole-bucket) rules count** toward a backstop. A rule scoped
  by tag, object size, or a multi-condition `Filter.And` deletes only a subset of a
  prefix, so it is reported as `missing`/drift (never credited), and a version rule
  that _retains_ recent versions (`NewerNoncurrentVersions`) does not satisfy the
  noncurrent backstop. If your bucket relies on such a rule, confirm coverage manually.

### 4. Start the worker (one-shot / drain / loop)

```bash
pnpm worker:daemon --once     # claim + run at most one job, then exit (smoke)
pnpm worker:daemon --drain    # drain the backlog to idle, then exit (batch/cron)
pnpm worker:daemon            # long-running: drain, then poll (sleeps when idle)
```

Exit codes: `0` clean · `1` usage · `2` not configured to run · `3` queue
unreachable · `4` guardrail violation. SIGINT/SIGTERM drain the in-flight tick and
exit cleanly. For a long-running service start the file with node instead
(`node --import tsx scripts/worker-daemon.ts`), so that the stop signal reaches it.

### What is real now vs. intentionally not implemented

- **Real:** provider config validation; the drain/one-shot/loop daemon; lossless
  compression always, `deep` when a native engine is installed; an **optional
  ClamAV/clamd malware-scan gate** (streams inputs over INSTREAM; blocks infected
  before processing) — off unless a clamd endpoint is configured, else the honest
  no-op; retention→lifecycle policy generation/validation for four providers, plus
  **structural verification** of an operator-exported lifecycle config against the
  generated backstop (`--lifecycle-verify`, offline — no cloud call); active
  delete-now proven on every terminal executor path; deployment readiness/posture;
  production guardrails; content-free readiness + logs.
- **Intentionally NOT implemented (never faked):** _applying_ a lifecycle policy to a
  live bucket, and _reading_ the live bucket to verify it — the operator runs the
  provider CLI for both (apply, then export the config for `--lifecycle-verify`); the
  app never calls the cloud;
  **OCR** and the other non-compress processors; and, when no clamd endpoint is
  configured, **malware scanning** stays inactive and an unscanned upload is never
  reported as scanned. The status and readiness surfaces state each of these honestly.

### Security notes (logs / secrets / filenames / object keys)

- The daemon's entire output is content-free structured JSON: run/tick counters,
  opaque job ids, error **codes**, presence-only readiness, and typed guardrail
  codes/messages — never a filename, byte, object key, signed URL, option value,
  **environment-variable name**, or secret. Guardrail field names exist only in the
  return value for programmatic use; the CLI never prints them.
- Generated lifecycle documents contain only structural prefixes + day counts, and
  apply to a `<bucket>` placeholder — never a real bucket, endpoint, or credential.
- Filenames stay client-side/opaque end to end (Phase 18); object keys derive from
  opaque ids, never from a user-supplied name.

## Phase 20 container CI + production runbook

Phase 20 makes the container model a **first-class CI check** and adds an
operational **runbook** for a real two-service rollout, without faking any
infrastructure.

- **Container CI** — [`.github/workflows/container.yml`](../.github/workflows/container.yml)
  builds **both** the `web` and `worker` image targets on GitHub Actions and, inside
  the built worker image, runs the no-config honesty smoke (`pnpm worker:smoke`),
  asserts the readiness probe reports not-configured (exit `2`), and also runs the
  image-level native-engine + OCR proofs (`pnpm worker:image-smoke`, plus the node-free
  `pnpm worker:engines` preflight with the production require-flags armed —
  `PDFXYZ_WORKER_REQUIRE_OCR` / `PDFXYZ_WORKER_REQUIRE_DEEP_ENGINE` — which must pass
  precisely because the image ships the engines), and — after presence is established —
  the deterministic OCR **recognition** proof (`pnpm worker:ocr-proof`, Phase 25), which
  OCRs a generated sentinel raster and verifies the sentinel is recognized, and then the
  OCRmyPDF **searchable-PDF** proof (`pnpm worker:ocrmypdf-proof`, Phase 27), which turns a
  generated **image-only** PDF into a genuinely **searchable** one and verifies `pdftotext`
  extracts the sentinel from the OUTPUT but not the source (no user document, no cloud, no
  secret). It proves the
  web ↔ worker split at the image level — asserting the worker image ships
  `gs`/`qpdf`/`mutool`/`tesseract`/`ocrmypdf` (and the proof-only `pdftotext`) and the web
  image ships none. It builds
  with `push: false` — images are validated, never published — so the workflow needs
  **no** secret.
- **Docker-free gate** — the JS CI job ([`ci.yml`](../.github/workflows/ci.yml)) now
  also runs `pnpm worker:smoke`, so the daemon's honest exit-code contract (clean `0`,
  not-configured `2`, usage error `1`, fail-fast guardrail `4`) gates every PR even
  where Docker is unavailable.
- **Static invariants** — [`src/deploy/artifacts.test.ts`](../src/deploy/artifacts.test.ts)
  and [`src/deploy/ci-workflow.test.ts`](../src/deploy/ci-workflow.test.ts) pin the
  Dockerfile/compose/workflow invariants (two independent targets, worker
  `HEALTHCHECK` is the presence-only probe, both image targets built in CI, and **no
  committed secret** in any artifact or workflow).
- **Runbook** — the full production procedure (web vs worker responsibilities, env by
  service with placeholders only, build/publish/promote-by-digest, smoke, and
  rollback) is in [`RUNBOOK.md`](RUNBOOK.md).

## Phase 31 operator healthcheck (cron / uptime / supervisor wiring)

`pnpm worker:ops-check` folds the readiness/deployment/guardrail/engine/scanner/lifecycle
posture and the Phase 30 liveness heartbeat into a **single alert verdict + exit code** a
monitor keys on. It claims no job, contacts no metrics backend, and pages no one — it is
local evaluation. It reads a provider (the heartbeat broker) only through the existing
disabled-by-default seam, so with nothing configured it makes no network call.

**Sources** (pick one; default `--runtime`):

```bash
pnpm worker:ops-check                 # ON the worker host: real engine/OCR/scanner probes + heartbeat
pnpm worker:ops-check --web           # on a monitor host: config-only web-vantage snapshot + heartbeat
curl -s "$APP/api/worker/operations" | pnpm worker:ops-check --stdin   # evaluate a scraped snapshot
pnpm worker:ops-check --file=snapshot.json            # evaluate a saved snapshot ({ operations, metrics })
```

**Formats:** `--json` (default, for a monitor to parse), `--prometheus` (scrapeable
gauges: `pdfxyz_ops_check_severity` + per-subsystem, all bounded-enum labels), `--text`.

**Exit codes** (distinct from the daemon's — here `2` = unknown/no-data, `4` = critical):

| Code | Meaning                                                      |
| ---- | ------------------------------------------------------------ |
| `0`  | OK — healthy                                                 |
| `1`  | usage — bad flag / unreadable / malformed input              |
| `2`  | UNKNOWN — health could not be determined (no data)           |
| `3`  | WARNING — a recommended fix is outstanding                   |
| `4`  | CRITICAL — a worker cannot run correctly, or an SLO breached |

**Wire it** — schedule it and alert on a non-zero, non-`1` exit (`1` means the _check_
was misconfigured, not the worker):

```bash
# cron on a monitor host
*/5 * * * * cd /app && pnpm -s worker:ops-check --web; c=$?; [ "$c" -ge 2 ] && your-notifier "ops-check exit $c"

# systemd timer / supervisor: run `pnpm worker:ops-check`, treat exit >= 2 as an incident
# CI gate: pnpm worker:ops-check --file=docs/examples/observability/healthcheck/healthy.json  (asserts 0)
```

The output is content-free by construction and never echoes an ingested string, so it is
safe in any cron/monitor log. What stays operator-owned: the scheduler above, a hosted
timeseries store, and the notifier/pager. See
[`OBSERVABILITY.md`](OBSERVABILITY.md#operator-healthcheck--alert-evaluation-phase-31) and
the runnable fixtures in
[`docs/examples/observability/healthcheck/`](examples/observability/healthcheck/).

## Upload intake guardrails

Phase 35 adds a server-side intake policy in front of secure-worker upload and job routes. Leave the defaults unless you have measured production capacity: they inherit `JOB_LIMITS` and reject over-size declarations, unsupported file families, MIME/extension mismatches, hostile filenames, and too many job inputs before storage/queue work. Optional PDF envelope checks can be enabled with `PDFXYZ_UPLOAD_REQUIRE_PDF_MAGIC=true` and/or `PDFXYZ_UPLOAD_REQUIRE_PDF_EOF=true`; these checks scan only bounded leading/trailing windows and are not a substitute for worker malware scanning or PDF soundness processing.

Relevant server-only env names: `PDFXYZ_UPLOAD_MAX_FILE_BYTES`, `PDFXYZ_UPLOAD_MAX_REQUEST_BYTES`, `PDFXYZ_UPLOAD_MAX_FILES`, `PDFXYZ_UPLOAD_MAX_FILENAME_LENGTH`, `PDFXYZ_UPLOAD_REQUIRE_PDF_MAGIC`, `PDFXYZ_UPLOAD_REQUIRE_PDF_EOF`, `PDFXYZ_UPLOAD_PDF_HEADER_SCAN_BYTES`, `PDFXYZ_UPLOAD_PDF_TRAILER_SCAN_BYTES`. Never expose these as `NEXT_PUBLIC_*`.

## Worker soundness configuration

Phase 36 enables a worker-side file-soundness gate by default. Server/worker-only env names: `PDFXYZ_WORKER_SOUNDNESS`, `PDFXYZ_WORKER_SOUNDNESS_MAX_BYTES`, `PDFXYZ_WORKER_SOUNDNESS_MAX_INPUTS`, `PDFXYZ_WORKER_SOUNDNESS_REQUIRE_PDF_HEADER`, `PDFXYZ_WORKER_SOUNDNESS_REQUIRE_PDF_EOF`, `PDFXYZ_WORKER_SOUNDNESS_CHECK_CONTENT_TYPE`, `PDFXYZ_WORKER_SOUNDNESS_CHECK_SIZE`, `PDFXYZ_WORKER_SOUNDNESS_HEADER_SCAN_BYTES`, and `PDFXYZ_WORKER_SOUNDNESS_TRAILER_SCAN_BYTES`. Defaults are conservative: gate on, PDF header required for PDF-expected inputs, content-type and declared-size checks on, EOF and hard max-bytes opt-in. Keep these variables off the public client (`NEXT_PUBLIC_*`) and treat them as operational policy, not proof of sanitization.

## Worker artifact-manifest configuration

Phase 37 enables a worker-side artifact-manifest / provenance gate by default. Like soundness it runs **only inside the worker/daemon** (after a processor succeeds, before any bytes are persisted) and makes no security claim, so it needs no backend and ships on. Server/worker-only env names: `PDFXYZ_WORKER_ARTIFACT_MANIFEST` (master switch), `PDFXYZ_WORKER_ARTIFACT_MAX_COUNT`, `PDFXYZ_WORKER_ARTIFACT_MAX_BYTES` (per-output byte ceiling; `0`/unset ⇒ off), `PDFXYZ_WORKER_ARTIFACT_CHECK_CONTENT_TYPE`, and `PDFXYZ_WORKER_ARTIFACT_REQUIRE_RETENTION_CLASS`. Defaults are conservative: gate on, output-count capped, content-type and retention-class checks on, per-output byte ceiling opt-in. These are **worker-only** — deploy them with the same discipline as `PDFXYZ_WORKER_SOUNDNESS_*` and the worker-only queue/heartbeat secrets: never expose them as `NEXT_PUBLIC_*` and never let a shared `envFrom` leak them onto the public web pod (the web/worker env-separation invariant, see the rate-limit and heartbeat notes above). Setting `PDFXYZ_WORKER_ARTIFACT_MAX_BYTES` tighter than real outputs will reject legitimate jobs as `oversize_artifact`; leave it `0` unless you have measured output sizes. Treat the gate as structural provenance policy, not proof of sanitization or deletion.

## Phase 43 storage-artifact cleanup pipeline scheduling

Phase 43 adds copy-and-adapt scheduler templates for the offline storage-artifact cleanup pipeline under [`docs/examples/deployment/cleanup`](examples/deployment/cleanup). The pipeline has three offline stages, **none of which calls the cloud, needs credentials, or deletes anything**:

1. **Project** — `pnpm worker:cleanup-project` reads a raw provider export you captured out-of-band (`aws s3api list-objects-v2` / `head-object`, or a normalized dump) and emits the two content-free Phase 42 shapes, dropping every object key/bucket/URL/endpoint/id/ETag/filename/user-metadata.
2. **Verify** — `pnpm worker:cleanup-check` folds the projected **evidence** to prove whether should-be-gone artifacts are actually absent (deleted/reaped) or only retrieval-denied.
3. **Sweep** — `pnpm worker:artifact-cleanup` evaluates the projected **inventory** and reports expired/tombstoned-but-present objects as a dry-run plan.

Templates (all placeholder-only — no real bucket, key, URL, or secret):

- `cleanup/cleanup-evidence-notify.sh` — inert wrapper that projects a mounted export, runs the verifier + dry-run sweeper, and re-raises the worst actionable exit code.
- `kubernetes/cleanup-check-cronjob.yaml` — a `CronJob` that projects a ConfigMap-mounted raw export (the operator populates it out-of-band with their own credentials) and runs the verifier + sweeper, failing the Job on drift/breach.
- `scheduler/pdfxyz-cleanup-check.service` + `.timer` and `scheduler/cleanup-check.cron` — systemd + cron wiring that run the wrapper hourly.
- `github-actions/cleanup-evidence-fixture.yml` — a CI gate that projects the committed content-free fixtures and asserts each exit code, plus the end-to-end pipe into the Phase 42 tools.

Key your monitor on the **exit code** (higher = worse; `1` is a distinct "the check itself was misused"): `cleanup-project` — `0` projected / `1` usage / `2` insufficient / `4` unsafe; `cleanup-check` — `0` verified / `1` usage / `2` unknown/not-configured / `3` drift; `artifact-cleanup` — `0` ok / `1` usage / `2` unknown / `3` drift / `4` breach. Alert on `>= 3` (drift/breach) and on any projection `unsafe`; treat `2` as a soft "not enough evidence / storage not wired". The full alerting table lives in [`docs/examples/deployment/cleanup/README.md`](examples/deployment/cleanup/README.md).

Validate the templates locally with:

```bash
pnpm deploy:examples:check
# Roll up a mounted export through project → verify → dry-run sweep (exit 4 on the unsafe fixture):
PDFXYZ_CLEANUP_RAW_EXPORT=docs/examples/cleanup-project/raw-unsafe-tombstoned.json \
  sh docs/examples/deployment/cleanup/cleanup-evidence-notify.sh
```

Honesty boundary: these templates were statically validated and smoke-run against committed content-free fixtures here; they were not applied to a real Kubernetes cluster, cloud bucket, or pager. A `drift`/`breach` is a cleanup gap, not a disclosure (the Phase 41 retrieval boundary still denies the download) and not a claim about your bucket lifecycle policy's correctness (verify that with `worker:daemon --lifecycle-verify`). Producing the raw export and performing any deletion/CDN purge both remain operator-owned and out-of-band.

## Phase 45 operations evidence bundle artifacts

Phase 45 adds `pnpm worker:ops-bundle` and placeholder-only deployment examples for collecting a safe support/incident artifact. The bundle should run wherever `worker:ops-check` and the cleanup pipeline reports are already available; it does **not** need cloud credentials and must not be pointed at raw provider exports. Examples are under `docs/examples/deployment/kubernetes/ops-bundle-cronjob.yaml`, `docs/examples/deployment/scheduler/ops-bundle*`, and `docs/examples/deployment/github-actions/ops-bundle-fixture.yml`.

Typical production wiring is: schedule `worker:ops-check --runtime --json`, optionally run `worker:cleanup-pipeline --json`, then compose them with `worker:ops-bundle --operations-file=<ops-summary> --pipeline=<cleanup-summary> --output=<bundle.json>`. Key automation on the bundle exit code (`0` ok, `1` usage/miswired, `2` unknown, `3` warning, `4` critical). The output file path is operator-owned and never appears in the bundle; choose a local location with normal log-retention controls. Validate the examples with `pnpm deploy:examples:check`.

## Phase 46 release readiness gate artifacts

Phase 46 adds the local, offline, read-only **release readiness gate** for the promotion step, plus a placeholder-only deployment example. It needs no cloud credentials and does not perform the promotion.

- **`pnpm worker:release-gate`** RUNS the checks itself and is the natural fit for a single-host pre-deploy sweep; it reads only exit codes. Key automation on its verdict/exit ladder (`0` pass, `1` usage, `2` unknown, `3` warn, `4` fail). `--only`/`--skip` scope the run by bounded check id. Wire it into CI with the committed `docs/examples/deployment/github-actions/release-gate-fixture.yml`, which runs the full gate, asserts exit `0`, and — because an authored non-zero exit is a PASS (e.g. `cleanup-pipeline-breach` expects `4`) — exercises the fail-closed contract, then uploads the JSON report as a build artifact. It is a pre-deploy evidence gate, **not** live cloud validation: it reads only the committed deployment blueprints (secret-scanned by its `deploy-examples` check), never the working tree, so run your changed-file secret/NUL scan separately before you promote.

The committed CI example is `docs/examples/deployment/github-actions/release-gate-fixture.yml`; validate it with `pnpm deploy:examples:check`. As with the other tools, a `pass` verdict certifies only the evidence gathered here; real cloud state (bucket lifecycle, object deletion, queue/broker health, CDN), legal retention, data migration, and provider quotas remain operator-owned and out-of-band.

## Release archive CI artifact

## Release restore drill CI artifact

## Release publish / handoff pack CI artifact

## Release handoff acknowledgement CI artifact
