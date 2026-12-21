import path from "node:path";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import {
  APP_PAGE_HEADER_SOURCE,
  PAGE_CACHE_CONTROL,
} from "./lib/http-cache-policy";
import {
  getEnvRemoteImageDomains,
  getRemotePatterns,
  imageOriginsForBundle,
} from "./lib/remote-image-domains";

const withNextIntl = createNextIntlPlugin({
  requestConfig: "./lib/i18n/request.ts",
  experimental: {
    // The locale files are compiled at build time: every message becomes a
    // small structure the browser formats without ICU's parser, which was
    // ~23 KB of every page's JavaScript, and no message is parsed at runtime.
    // Every message must therefore be valid ICU — a literal `{`, `}` or `<`
    // is quoted, as in '{{1}}' — or the build fails (`pnpm check:i18n` says
    // which). And `t.raw()` returns the compiled form, not the text.
    messages: {
      path: "./locales",
      format: "json",
      locales: "infer",
      precompile: true,
    },
  },
});

/**
 * Sent with every response.
 *
 * - Framing: only this origin may frame the app. The dashboard and the till
 *   could be framed by any site, which could then lay invisible buttons over
 *   them (clickjacking).
 * - `nosniff`: a response is only ever used as the type it was sent as.
 * - Referrer: a cross-site request carries the origin, never the path —
 *   receipt and reset links carry tokens in theirs.
 * - HSTS in production only: browsers ignore it over plain HTTP, and on an
 *   https://localhost dev server it would pin localhost to HTTPS for a year.
 *   No `includeSubDomains`: the buyer's other subdomains are not ours to bind.
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
    : []),
];

/**
 * A size set in megabytes in the environment, in bytes. Unset, empty,
 * negative or not a number, `fallback`.
 */
function envMegabytes(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  const mb = raw ? Number(raw) : Number.NaN;
  return Math.round((Number.isFinite(mb) && mb >= 0 ? mb : fallback) * 1024 * 1024);
}

const nextConfig: NextConfig = {
  // Pages rendered on demand and `unstable_cache` data are kept in memory,
  // never written to disk — Next's own cache keeps every URL it renders in
  // `.next` for good. See cache-handler.cjs. Resolved from the working
  // directory, which is the project for `next build` and `next start` (and
  // /app in the image).
  cacheHandler: path.join(process.cwd(), "cache-handler.cjs"),
  // Memory for those pages and data: PAGE_CACHE_MEMORY_MB, unset 50 (Next's
  // own default). 0 caches nothing.
  cacheMaxMemorySize: envMegabytes("PAGE_CACHE_MEMORY_MB", 50),
  // No React Compiler: measured on main-app (2026-09-28) it spent about a
  // third of the build's CPU in Babel workers that BUILD_MAX_CPUS does not
  // limit, for no interaction that responded noticeably faster. A build that
  // still passes on a small server is worth more.

  // 16.3 upserts a managed AGENTS.md/CLAUDE.md block at the project root
  // whenever `next dev` detects a coding agent. This source ships to buyers,
  // so nothing may write files into the tree on its own.
  agentRules: false,
  skipTrailingSlashRedirect: true,
  // A second dev server in the same checkout (tooling, screenshot runs,
  // E2E against a scratch port) needs its own dist dir — Next refuses two
  // servers sharing one .next. Unset, this is exactly the default.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The storage hosts added to `images.remotePatterns` below (a custom CDN
  // domain in STORAGE_PUBLIC_URL, a MinIO endpoint), inlined into the server
  // and browser bundles alike so AppImage sends them through the optimizer
  // instead of serving the full-size original (lib/remote-image-domains.ts).
  env: {
    POSIFY_IMAGE_ORIGINS: imageOriginsForBundle(getEnvRemoteImageDomains()),
  },
  // Skip the tsc pass inside `next build`. On a large codebase the type check
  // needs more heap than Node's default ~4GB cap, which is what made buyer
  // builds die with "JavaScript heap out of memory" even on big machines —
  // and it is the slowest build phase after compilation. Types are still
  // enforced, just not here: run `pnpm typecheck` before shipping (CI does).
  // Turbopack still fails the build on real syntax/resolution errors.
  typescript: {
    ignoreBuildErrors: true,
  },
  experimental: {
    // 16.3 turned the build-time Turbopack cache on by default. Builds here
    // are cold by choice: writing the cache made the first build the
    // heaviest, and the CI image never restores `.next/cache`, so it would be
    // written and never read. The dev cache stays on.
    turbopackFileSystemCacheForBuild: false,
    // Server-side source maps for the production build. Off by default: they
    // were measured at more than half of `.next/server` and ~40 % of
    // Turbopack's compile time, and `next start` never reads them. Set
    // BUILD_SOURCE_MAPS=true in the build environment when you want them.
    turbopackSourceMaps: process.env.BUILD_SOURCE_MAPS === "true",
    // Cap the build's parallelism on memory-constrained servers. Static
    // generation spawns one Node worker per CPU by default; on a busy host
    // each worker's memory stacks on top of everything already running. Set
    // BUILD_MAX_CPUS (e.g. 2) in the deploy environment to trade build speed
    // for a bounded footprint. Unset, Next keeps its default.
    ...(process.env.BUILD_MAX_CPUS
      ? { cpus: Math.max(1, Number(process.env.BUILD_MAX_CPUS) || 1) }
      : {}),
    // Next's client-side Router Cache defaults to reusing a prefetched static
    // route for 300s. 30s is the floor Next accepts here (0 is rejected by
    // config validation); dynamic routes are never reused.
    staleTimes: {
      dynamic: 0,
      static: 30,
    },
    // How long the image optimizer waits for storage to send an original
    // before it logs "upstream image response timed out" and the image
    // breaks. Next's 7s is too short for a public r2.dev URL, which
    // Cloudflare rate-limits: measured 2.6–8s for a 1.6 KB file
    // (2026-10-31), longer when a page asks for many at once. Only the first
    // request per image pays this; the optimized copy is cached.
    // IMAGE_FETCH_TIMEOUT_S, unset 20.
    imgOptTimeoutInSeconds:
      Number(process.env.IMAGE_FETCH_TIMEOUT_S) > 0
        ? Number(process.env.IMAGE_FETCH_TIMEOUT_S)
        : 20,
  },
  outputFileTracingIncludes: {
    // The install wizard's "sample data" imports the demo snapshot from
    // `scripts/seed-data/` at runtime. Traced rather than bundled: it is
    // JSON read once by a route a business runs exactly once.
    "/api/install/complete": ["./scripts/seed-data/**/*.json"],
  },
  async headers() {
    return [
      // First, so a rule below that sets one of the same keys for its own
      // paths replaces it there.
      { source: "/:path*", headers: SECURITY_HEADERS },
      // Stop browsers reusing dashboard documents without asking — see
      // lib/http-cache-policy.ts for why Next's default header let them.
      // Overriding Cache-Control here is the supported escape hatch:
      // `sendRenderResult` only applies Next's own value when the response
      // does not already carry one.
      {
        source: APP_PAGE_HEADER_SOURCE,
        headers: [{ key: "Cache-Control", value: PAGE_CACHE_CONTROL }],
      },
      {
        // `APP_PAGE_HEADER_SOURCE` cannot match the bare root.
        source: "/",
        headers: [{ key: "Cache-Control", value: PAGE_CACHE_CONTROL }],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, max-age=0",
          },
        ],
      },
      {
        // Chrome asks for the manifest again on every client-side navigation
        // and a route handler carries no ETag, so `no-cache` meant a full
        // download each time. Its contents change only when an admin edits
        // the business's branding; an hour of browser staleness is harmless.
        source: "/manifest.webmanifest",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=3600",
          },
        ],
      },
    ];
  },
  images: {
    // The storage hosts uploaded media is served from (lib/remote-image-
    // domains.ts): the provider patterns plus the custom domain or endpoint
    // named in STORAGE_PUBLIC_URL / STORAGE_ENDPOINT.
    remotePatterns: getRemotePatterns(getEnvRemoteImageDomains()),
    // Storage never redirects an image. The optimizer checks only the first
    // URL against remotePatterns: a bucket answering 3xx could send it to any
    // public host it cares to name.
    maximumRedirects: 0,
    // Storage keys embed a timestamp and random suffix and are never reused,
    // so a stored image can never change under a URL: there is no reason to
    // re-optimize for a year. Persist .next/cache across deploys (a volume)
    // to get the full benefit.
    minimumCacheTTL: 31536000,
    // Those files are capped at IMAGE_CACHE_DISK_MB (unset 1024), the least
    // recently used going first. Next's own cap is half the free disk, and
    // the hosts above include whole provider domains (any r2.dev bucket).
    // 0 keeps none: every request encodes the image again.
    maximumDiskCacheSize: envMegabytes("IMAGE_CACHE_DISK_MB", 1024),
  },
};

export default withNextIntl(nextConfig);
