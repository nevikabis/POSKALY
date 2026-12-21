import { configDefaults, defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname),
      // The `server-only` guard has no runtime behaviour; stub it so
      // server modules (e.g. settings sanitization) are unit-testable.
      "server-only": path.resolve(__dirname, "tests/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    // Node 25 and later carry a `localStorage` of their own, empty without
    // `--localstorage-file`; it shadows jsdom's in the browser-like suites.
    // Off in the workers, as on Node 24, so jsdom's storage is the one seen.
    execArgv: ["--no-experimental-webstorage"],
    server: {
      deps: {
        // next-intl's middleware imports `next/server`, which Node cannot
        // resolve from inside a pnpm-isolated package directory. Inlining it
        // hands the import to Vite, which honours the `exports` map.
        inline: ["next-intl"],
      },
    },
    // `exclude` replaces vitest's defaults rather than extending them, so the
    // defaults have to be spread back in: without them the runner walks into
    // `node_modules` and collects our dependencies' own suites.
    exclude: [
      ...configDefaults.exclude,
      // Linked worktrees carry a full checkout plus its build output, so their
      // tests would otherwise be collected a second time — against a duplicate
      // React install, which fails in ways that look like real breakage here.
      "**/.worktrees/**",
      "**/.rig/**",
    ],
  },
});
