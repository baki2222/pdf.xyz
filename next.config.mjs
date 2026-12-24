import { fileURLToPath } from "node:url";
/** @type {import('next').NextConfig} */

const isDev = process.env.NODE_ENV !== "production";

/**
 * The cross-origin telemetry endpoint's origin, for `connect-src`, or "" when
 * telemetry is unset or same-origin. Presence-only: the value is inspected just
 * enough to extract an origin and is never otherwise read, logged, or exposed.
 */
function telemetryConnectSrc() {
  const raw = process.env.NEXT_PUBLIC_TELEMETRY_ENDPOINT?.trim();
  if (!raw || raw.startsWith("/")) return ""; // unset or same-origin ('self' covers it)
  try {
    const { origin, protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:" ? origin : "";
  } catch {
    return "";
  }
}

/**
 * Content-Security-Policy, tuned for a Next.js (App Router / SSG) app whose PDF
 * pipeline runs entirely in the browser via pdfjs-dist.
 *
 * Why each non-obvious source is here:
 *  - script-src 'unsafe-inline': Next injects inline bootstrap/flight scripts
 *    into statically-rendered HTML. Without per-request nonces (which don't
 *    survive full static generation) these need 'unsafe-inline'. Tightening
 *    this to a nonce-based policy is tracked in SECURITY.md.
 *  - 'wasm-unsafe-eval': pdfjs v6 decodes some images (JPEG2000/JBIG2) with
 *    WebAssembly, which requires this to instantiate.
 *  - worker-src 'self' blob:: the pdfjs worker is bundled locally (same-origin);
 *    blob: covers browsers that spin the worker up from a blob.
 *  - img-src blob: data:: rendered page thumbnails become blob/data URLs.
 *  - 'unsafe-eval' (dev only): React Fast Refresh evaluates modules in dev.
 *  - connect-src telemetry origin: when (and only when) NEXT_PUBLIC_TELEMETRY_ENDPOINT
 *    points at a cross-origin URL, that origin is allowlisted so the privacy-safe
 *    beacon isn't blocked.
 *  - connect-src storage origin: secure-worker uploads PUT directly to
 *    short-lived signed URLs, so the browser must be allowed to connect to the
 *    storage endpoint — EXACTLY the origin(s) the deployment names in
 *    NEXT_PUBLIC_STORAGE_CONNECT_SRC, and nothing this file adds on its own.
 *    Until 2026-09 it added `https://*.r2.cloudflarestorage.com` itself, and a
 *    comment here called that "narrow (R2 only)". It is every R2 account in
 *    existence: a page script that got injected could PUT stolen document data
 *    into its own bucket, and the CSP would wave it through. Name the account:
 *    `https://<account>.r2.cloudflarestorage.com` (+ `https://*.<account>…`
 *    for virtual-hosted buckets). publish.yml refuses to build without it.
 */
function storageConnectSrc() {
  const extra = process.env.NEXT_PUBLIC_STORAGE_CONNECT_SRC?.trim();
  const configured = extra
    ? extra
        .split(/[\s,]+/)
        .map((value) => value.trim())
        .filter((value) =>
          /^https:\/\/([*.a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(value),
        )
    : [];
  // Deduped: a CSP listing an origin twice is valid but reads as a mistake to
  // anyone auditing the header — which is the audience this directive exists
  // for.
  return [...new Set(configured)].join(" ");
}

function contentSecurityPolicy() {
  // Consent-gated Google Analytics (src/lib/analytics). The CSP allows these
  // origins on every response, but nothing CONTACTS them until the visitor
  // presses "Allow analytics" — the gtag script is injected only then. A CSP
  // cannot express "after consent", so the gate lives in code and this list
  // merely stops being the thing that breaks it.
  const gtagScriptOrigin = "https://www.googletagmanager.com";
  // script-src gets the gtag PATH, not the host. The whole host also serves
  // `gtm.js?id=GTM-<anyone>` — any Tag Manager container, including an
  // attacker's — which is a known CSP bypass that survives even removing
  // 'unsafe-inline'. A source ending in "/" matches that path prefix, so this
  // allows gtag/js (and gtag/destination, which gtag.js may chain-load) and
  // refuses /gtm.js. `src/deploy/csp-sources.test.ts` pins that GTAG_SRC is
  // covered and gtm.js is not.
  const gtagScriptPath = `${gtagScriptOrigin}/gtag/`;
  const gaCollectOrigins =
    "https://*.google-analytics.com https://*.analytics.google.com";

  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    "'wasm-unsafe-eval'",
    gtagScriptPath,
    isDev ? "'unsafe-eval'" : "",
  ]
    .filter(Boolean)
    .join(" ");

  // Same-origin in production, plus the narrow storage endpoint needed for direct
  // signed uploads. Dev adds the HMR websocket. A configured, cross-origin
  // telemetry endpoint (if any) contributes exactly its origin.
  const connectSrc = [
    "'self'",
    storageConnectSrc(),
    gaCollectOrigins,
    gtagScriptOrigin,
    isDev ? "ws: wss:" : "",
    telemetryConnectSrc(),
  ]
    .filter(Boolean)
    .join(" ");

  const directives = [
    `default-src 'self'`,
    `base-uri 'self'`,
    `object-src 'none'`,
    `frame-ancestors 'none'`,
    `form-action 'self'`,
    `script-src ${scriptSrc}`,
    `style-src 'self' 'unsafe-inline'`,
    // The GA origins appear here too: gtag falls back to image pings where
    // fetch/beacon is unavailable, and a fallback the CSP blocks would drop
    // consented measurements silently.
    `img-src 'self' data: blob: ${gaCollectOrigins}`,
    `font-src 'self' data:`,
    `worker-src 'self' blob:`,
    `media-src 'self' blob:`,
    `connect-src ${connectSrc}`,
    `manifest-src 'self'`,
    // Only meaningful over HTTPS; would break http://localhost in dev.
    isDev ? "" : "upgrade-insecure-requests",
  ].filter(Boolean);

  return directives.join("; ");
}

/**
 * The Permissions-Policy, one list for every page. The camera is allowed on
 * the site's own origin everywhere, because Scan to PDF captures pages with
 * a computer's webcam (audit scan-to-pdf#2) and a policy is fixed when the
 * DOCUMENT loads: a visit that reaches the scan page by an in-site link keeps
 * the policy of the page it started on. Sending camera=(self) on the scan
 * page alone blocked the webcam for every such visit (review of lane w1,
 * 2026-11-29). Only the scan code asks for the camera, and the browser still
 * asks the reader; `src/deploy/camera-permission.test.ts` holds both the
 * header and that no other code calls getUserMedia.
 */
function permissionsPolicy() {
  return [
    "accelerometer=()",
    "autoplay=()",
    "browsing-topics=()",
    "camera=(self)",
    "display-capture=()",
    "geolocation=()",
    "gyroscope=()",
    "interest-cohort=()",
    "microphone=()",
    "payment=()",
    "usb=()",
  ].join(", ");
}

/**
 * Security headers applied to every response. These harden the app without
 * touching the client-side PDF pipeline.
 */
function securityHeaders() {
  const headers = [
    { key: "Content-Security-Policy", value: contentSecurityPolicy() },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: permissionsPolicy() },
    { key: "X-DNS-Prefetch-Control", value: "on" },
    { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ];

  // HSTS only matters (and should only be sent) over HTTPS in production.
  if (!isDev) {
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains; preload",
    });
  }

  return headers;
}

/**
 * The one origin every URL lives on. `www.<apex>` is a proxied CNAME of the
 * apex (docs/DEPLOYMENT.md §4), so the app sees both hosts — and until this
 * rule it answered both with 200, the whole site served twice with only the
 * canonical tag saying which copy counts. Measured 2026-09-27:
 * `https://www.pdf.xyz/tools/merge-pdf` → `200 OK`.
 *
 * `src/deploy/www-redirect.test.ts` derives the www host from
 * `siteConfig.url` and runs this rule through Next's own route matcher, so a
 * domain change that updates one and not the other fails there, not in
 * Search Console.
 */
const CANONICAL_ORIGIN = "https://pdf.xyz";
const WWW_HOST_PATTERN = "www\\.pdf\\.xyz";

/**
 * UTIF's `require("pako")`, and only UTIF's, resolves to
 * `src/lib/pdf/utif-pako-unused.ts`, which says why: UTIF's own Deflate
 * decoder is never called. Left alone, pako moved OUT of pdf-lib's chunk
 * into one shared with UTIF — one more request wherever pdf-lib loads, and
 * one more entry in the webpack runtime every page loads.
 * `src/deploy/lazy-chunks.test.ts` ("pako stays inside …") reads the built
 * chunks for both.
 *
 * `context` is the requesting module's DIRECTORY, with no trailing
 * separator: the first version required a separator after `utif` and
 * never fired. The stub's path is resolved when webpack applies the hook,
 * not when this file loads: tests import this config where
 * `import.meta.url` is not a file URL.
 */
const UTIF_DIR = /[\\/]node_modules[\\/]utif(?:[\\/]|$)/;
const utifPakoStub = {
  apply(compiler) {
    const stub = fileURLToPath(
      new URL("./src/lib/pdf/utif-pako-unused.ts", import.meta.url),
    );
    compiler.hooks.normalModuleFactory.tap("utif-pako-stub", (factory) => {
      factory.hooks.beforeResolve.tap("utif-pako-stub", (data) => {
        if (data.request === "pako" && UTIF_DIR.test(data.context ?? ""))
          data.request = stub;
      });
    });
  },
};

/**
 * The root segment's client entries. Next builds each as its own webpack
 * entry, and every page loads all four (`_global-error` loads only the last).
 */
const ROOT_ENTRIES = new Set([
  "app/layout",
  "app/error",
  "app/not-found",
  "app/global-error",
]);

/**
 * One chunk for every module a root entry shares with any other chunk.
 *
 * SplitChunks only moves a module into a shared chunk for a chunk SET some
 * group of modules has exactly, above Next's 20,000-byte `minSize`; a module
 * imported by two of the root entries (plus some pages) therefore landed in a
 * shared chunk for a SUBSET of its chunks and stayed copied in the rest.
 * Measured on main 97e4b84e: 9-14 modules, 6.3-9.1 KB raw, downloaded twice
 * on every page (lucide's icon base, the telemetry client, `cn()`, ...).
 *
 * This group cannot make any page's first load heavier: a module enters it
 * only when a root entry already carries it, and every page loads the root
 * entries. `minChunks: 2` leaves a module only one chunk carries where it is.
 * `src/deploy/first-load-duplicates.test.ts` holds the property (no module
 * twice in any page's first load), not this group.
 */
/**
 * Every batch module in ONE async chunk (batch plan P1, 2026-11-08): the
 * generic batch view and settings batch (`runner/batch/`), Compress PDF's
 * batch (`runner/compress-batch.tsx`) and the batch model
 * (`src/lib/batch/`). Five tools load their batch with `next/dynamic`; left
 * to SplitChunks, each loader got its own chunk and the modules they share
 * split into more: nine new entries in the webpack runtime every page
 * downloads first, +118 B gzip on every page, past what OCR PDF's budget
 * row had left. Grouped, the batch costs one entry more than Compress's
 * batch alone did (measured: 155 -> 156). The rest of what the batches
 * share (`use-batch-runner.ts`, the ZIP hook, a few icons) stays out on
 * purpose: grouped too, it came back as five copies of one chunk under five
 * ids (161 entries). A tool's loader fetches the chunk only once two or
 * more PDFs arrive; `lazy-chunks.test.ts` holds the batch view off every
 * page's first load.
 */
const BATCH_MODULE =
  /[\\/]src[\\/](?:components[\\/]tools[\\/]runner[\\/](?:batch[\\/]|compress-batch\.tsx$)|lib[\\/]batch[\\/])/;

/**
 * The `import()` requests that open a batch: a runner's loader for its batch
 * module (`./batch/<tool>-batch`, `./compress-batch`), and since batch plan
 * P3 a worker panel's (`./runner/batch/worker-batch-runner`). Without the
 * panels' form their loader's chunk was not batch-born, and what it shares
 * with the browser batches split off into chunks of its own: +19 B gzip on
 * every page, past what OCR PDF's budget row had left.
 */
const BATCH_IMPORT = /^\.\/(?:runner\/)?(?:batch\/|compress-batch$)/;

/**
 * An async chunk that only a batch loader opens: every group it belongs to
 * was started by a `BATCH_IMPORT` request. Whatever it holds is fetched
 * only once two or more files arrive, on whichever page.
 */
function batchBorn(chunk) {
  if (chunk.canBeInitial()) return false;
  for (const group of chunk.groupsIterable)
    for (const origin of group.origins)
      if (!BATCH_IMPORT.test(origin.request ?? "")) return false;
  return true;
}

/**
 * The module directory of Compare PDF's lazy features: the comparison
 * (`compare-result.tsx`), its page view (`compare-viewer.tsx`), the page
 * view's documents (`compare-docs.ts`), and the Overlay
 * (`compare-overlay.tsx`, S3), whose chunk carries its own copy of
 * `render.ts`'s output path (`visual-pairs.ts` imports it statically).
 */

const COMPARE_DIR =
  /[\\/]src[\\/]components[\\/]tools[\\/]runner[\\/]compare[\\/]/;

/**
 * An async chunk that only Compare PDF's own lazy code opens: every group it
 * belongs to was started by an `import()` in a module under `COMPARE_DIR`
 * (the page view, and the viewer's open for its two documents). The
 * comparison's chunk itself is opened by the runner, outside that
 * directory, and stays as it was.
 */
function compareBorn(chunk) {
  if (chunk.canBeInitial()) return false;
  let any = false;
  for (const group of chunk.groupsIterable)
    for (const origin of group.origins) {
      any = true;
      if (!COMPARE_DIR.test(origin.module?.resource ?? "")) return false;
    }
  return any;
}

/** `chunks` as SplitChunks reads it, as a predicate. */
function chunksPredicate(chunks) {
  if (chunks === undefined || chunks === "async")
    return (chunk) => !chunk.canBeInitial();
  if (chunks === "all") return () => true;
  if (chunks === "initial") return (chunk) => chunk.canBeInitial();
  if (typeof chunks === "function") return chunks;
  throw new Error(`next.config: unknown splitChunks chunks ${String(chunks)}`);
}

/**
 * webpack's disk cache is thrown away when the installed packages change.
 *
 * It takes a package in `node_modules` to be the same while its version is, so
 * a new patch of ours (`patches/`, one version, another folder) was not seen:
 * a build of 2026-12-24 held the fontkit of the patch before, and drew Bengali
 * wrong. The lockfile carries the hash of every patch.
 */
function forgetWhenPackagesChange(config) {
  if (config.cache?.type === "filesystem")
    config.cache.buildDependencies = {
      ...config.cache.buildDependencies,
      packages: [fileURLToPath(new URL("./pnpm-lock.yaml", import.meta.url))],
    };
}

function clientWebpack(config, { isServer, dev }) {
  forgetWhenPackagesChange(config);
  if (isServer || dev) return config;
  config.plugins.push(utifPakoStub);
  // Eight hex digits of content hash in a client file name, not Next's 16.
  // Every page's webpack runtime carries one hash per async chunk (165 on
  // 2026-11-08) and every page's HTML one per script, so the extra eight
  // hex digits were bytes every visit paid for. Eight is still 32 bits per
  // name, on top of the chunk id, against at most a few hundred files.
  // Measured and guarded in `src/deploy/chunk-hash-length.test.ts`.
  if (config.output?.hashDigestLength !== 16)
    throw new Error(
      `next.config: Next's client hashDigestLength is ${config.output?.hashDigestLength}, not the 16 this override was measured against`,
    );
  config.output.hashDigestLength = 8;
  const groups = config.optimization?.splitChunks?.cacheGroups;
  if (!groups)
    throw new Error("next.config: no client splitChunks.cacheGroups to extend");
  groups.rootShared = {
    name: "root-shared",
    chunks: "all",
    minChunks: 2,
    minSize: 0,
    // Above Next's defaults (-20, -10), below its framework (40) and >160 KB
    // lib (30) groups, which keep their modules.
    priority: 20,
    enforce: true,
    test(module, { chunkGraph }) {
      for (const chunk of chunkGraph.getModuleChunksIterable(module))
        if (ROOT_ENTRIES.has(chunk.name)) return true;
      return false;
    },
  };
  groups.batch = {
    name: "batch",
    chunks: "async",
    minChunks: 1,
    minSize: 0,
    // Above rootShared (20): no batch module is in a root entry, and none
    // may be pulled into a shared chunk a first load carries.
    priority: 25,
    enforce: true,
    test: BATCH_MODULE,
  };
  // What else the batch loaders' own chunks carry (batch plan P2,
  // 2026-11-08): `use-batch-runner.ts`, the ZIP hook on a page whose runner
  // has none, `JOB_LIMITS`, the batch view's icons. Each page's runner
  // already holds a different share of them, so left to SplitChunks every
  // loader kept its own copy of what its page lacked, each a chunk, and
  // each chunk an id in the webpack runtime every page downloads first: P2's
  // four loaders made four (176 -> 180 chunks, +33..36 B gzip on every
  // page), past what OCR PDF's budget row had left. Taken only from chunks
  // a batch loader alone opens (`batchBorn`), never from another lazy
  // feature's chunk, which keeps its own copy, and never from a first load.
  // A module a root entry carries is left to `rootShared`, which every page
  // already loads: taken here first, an icon the layout also draws left
  // root-shared and came back twice in OCR PDF's first load.
  groups.batchShared = {
    name: "batch",
    chunks: batchBorn,
    minChunks: 1,
    minSize: 0,
    priority: 24,
    enforce: true,
    test(module, { chunkGraph }) {
      for (const chunk of chunkGraph.getModuleChunksIterable(module))
        if (ROOT_ENTRIES.has(chunk.name)) return false;
      return true;
    },
  };
  // Compare PDF's page view (S2, 2026-11-15) is never split: its chunk and
  // its documents' open keep their own copy of every module they share with
  // another chunk. It uses PDF Viewer's page component, text layer,
  // geometry, search and open; left to SplitChunks, those modules moved into
  // a chunk shared by both, so PDF Viewer's runner (on its first load)
  // named one more chunk (+7 B gzip) and its on-demand fetch took 5 chunks
  // and +1,218 B (review r1). With every group, Next's included, blind to
  // these chunks, each module's chunk set is what it was without them, and
  // every other chunk splits exactly as before. The copies cost only a run
  // that presses Show changes on the pages. `lazy-chunks.test.ts` ("Compare
  // PDF's page view shares no chunk ...") holds the property on the build.
  const splitChunks = config.optimization.splitChunks;
  const blind = (chunks) => {
    const base = chunksPredicate(chunks);
    return (chunk) => !compareBorn(chunk) && base(chunk);
  };
  splitChunks.chunks = blind(splitChunks.chunks);
  for (const group of Object.values(groups))
    if (group && typeof group === "object" && group.chunks !== undefined)
      group.chunks = blind(group.chunks);
  return config;
}

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Nothing renders through next/image (thumbnails are pre-rendered blobs), so
  // the optimizer endpoint is attack surface with no user: production answered
  // `GET /_next/image?url=%2Ffavicon.ico&w=64&q=75` with 200 while Next carried
  // an unauthenticated RCE in that optimizer (GHSA-2xp9-vwfh-vxw4). With
  // `unoptimized` the server 404s the route before reading a parameter —
  // `src/deploy/dependency-floors.test.ts` pins that against the installed Next.
  images: { unoptimized: true },
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  // The sheet-travel view transition (WP-12, M26) and the catalogue's
  // refilter (M23), built in only with PDFXYZ_VIEW_TRANSITIONS=1. Next 16.3
  // has no `experimental.viewTransition` any more — its bundled React canary
  // ships `<ViewTransition>` to every App Router build — so the gate is this
  // value, inlined into the client and read by `src/components/motion/vt.tsx`.
  // OFF by default until e2e/motion.spec.ts's view-transition block is green
  // in CI on a flagged build.
  env: {
    PDFXYZ_VIEW_TRANSITIONS:
      process.env.PDFXYZ_VIEW_TRANSITIONS === "1" ? "1" : "0",
  },
  webpack: clientWebpack,
  async redirects() {
    return [
      {
        // Every path, query string preserved (Next carries it over). The host
        // value is a regex Next anchors, hence the escaped dots. `permanent`
        // → 308: a temporary redirect is a weaker consolidation signal, which
        // is the whole point of this rule. Next exempts `/_next/*` from
        // redirects; nothing links to www assets once no www page is served.
        source: "/:path*",
        has: [{ type: "host", value: WWW_HOST_PATTERN }],
        destination: `${CANONICAL_ORIGIN}/:path*`,
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders() },
      {
        // The crawler files served from the app's metadata routes (plus the
        // sitemap index, whose Route Handler also sets this itself). This rule
        // lived in `vercel.json` and stopped applying the moment the site left
        // Vercel — silently, because a dropped cache header changes nothing a
        // visitor can see. Measured on production 2026-08-28, before this:
        // `/sitemap.xml` and `/manifest.webmanifest` served
        // `max-age=0, must-revalidate` with `cf-cache-status: DYNAMIC`, so
        // every crawler hit reached a one-vCPU origin that had already
        // rendered the same bytes.
        //
        // What this header does and does not decide. `s-maxage` gives the
        // edge a day and `stale-while-revalidate` means a rebuild never makes
        // a crawler wait — both honoured by Cloudflare, but ONLY for paths its
        // Cache Rule "crawler files: edge-cacheable" makes eligible
        // (docs/DEPLOYMENT.md §2). `max-age=0` is what the ORIGIN asks of
        // browsers, and it is not what browsers get: measured 2026-09-27,
        // every path in that Cache Rule was served `max-age=14400`, while
        // `/sitemaps/pages.xml` (not in the rule, `DYNAMIC`) was served its
        // origin `max-age=0` unchanged — so Cloudflare rewrites the browser
        // TTL on exactly the paths it caches. Until the owner sets that
        // rule's Browser TTL to "Respect origin" (an override scoped to these
        // paths, whether the 4h comes from the rule or the zone default),
        // browsers hold these files for four hours.
        source:
          "/(robots.txt|sitemap.xml|sitemap-index.xml|manifest.webmanifest)",
        headers: [
          {
            key: "Cache-Control",
            value:
              "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800",
          },
        ],
      },
      {
        // pdfjs's image decoders AND character maps, copied into public/ under a
        // version-stamped
        // path by scripts/copy-pdfjs-wasm.ts. The version is IN the URL, so the
        // bytes at a given URL never change and this can be immutable — a pdfjs
        // bump lands on a new path rather than poisoning a cached one. Without
        // this rule Next serves public/ as `max-age=0, must-revalidate`, and a
        // decoder would be revalidated on every document that needs it.
        source: "/pdfjs-:kind(wasm|cmaps)/:version/:file*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // The Noto faces the text tools embed, copied into public/ under a
        // version-stamped path by scripts/copy-noto-fonts.ts. Same argument as
        // above, with a much bigger number attached: the Chinese face is
        // 10.5 MB, and Next's default for public/ is
        // `max-age=0, must-revalidate` — so without this rule a user who
        // watermarks two Chinese documents pays a revalidation round-trip on
        // every one, and any cache in front of us re-fetches the whole file on
        // a stale 200. The version is in the URL, so the bytes at a given path
        // never change.
        source: "/fonts/:version/:file*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
