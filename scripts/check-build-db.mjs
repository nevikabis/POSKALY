#!/usr/bin/env node
/**
 * Proves that `pnpm build` never connects to the database.
 *
 *   pnpm check:build-db
 *
 * Runs `next build` with DATABASE_URL pointed at a local listener that only
 * counts connection attempts, then the same chunk repair `pnpm build` does
 * (scripts/check-dynamic-chunks.mjs). One attempt fails the check: a page
 * that reads the database at build time would make `next build` depend on a
 * reachable, migrated database — on a buyer's server, in CI, in the Docker
 * image — and prerender one business's data into the build. Every page under
 * the dashboard reads the request (the session), so nothing is prerendered.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { repairDynamicChunks } from "./check-dynamic-chunks.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The database address the build sees: it leads to the counter. */
function sentinelEnv(port) {
  return {
    DATABASE_URL: `postgresql://build-sentinel:build-sentinel@127.0.0.1:${port}/build_sentinel`,
  };
}

async function buildCountingDatabaseConnections() {
  let connections = 0;
  const sentinel = net.createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise((resolve) => sentinel.listen(0, "127.0.0.1", resolve));
  const { port } = sentinel.address();
  const nextBin = createRequire(path.join(ROOT, "package.json")).resolve("next/dist/bin/next");
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [nextBin, "build"], {
        cwd: ROOT,
        stdio: "inherit",
        env: { ...process.env, ...sentinelEnv(port) },
      });
      child.on("error", reject);
      child.on("exit", resolve);
    });
    if (code !== 0) throw new Error(`next build exited with ${code}`);
    repairDynamicChunks(process.env.NEXT_DIST_DIR || ".next");
    // A connection attempted by the last worker lands a moment after exit.
    await new Promise((resolve) => setTimeout(resolve, 500));
    return connections;
  } finally {
    sentinel.close();
  }
}

const connections = await buildCountingDatabaseConnections();
if (connections > 0) {
  console.error(
    `check:build-db — the build opened ${connections} connection(s) to the database (DATABASE_URL). A build must read nothing from the database: find the page or route that connects at build time and make it read the request (or move the read into the request).`,
  );
  process.exit(1);
}
console.log("check:build-db — the build opened no database connection.");
