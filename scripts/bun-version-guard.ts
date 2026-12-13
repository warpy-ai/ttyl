// Preloaded by `bun test` in app/ and channel/ (their bunfig.toml). An older
// bun than the one in .bun-version fails dozens of tests that pass in CI
// (Happy DOM registered twice, missing jest timer APIs, state leaking between
// files), and the failures look like real ones. Stop before any test runs.
// Set TTYL_SKIP_BUN_CHECK=1 to run anyway.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pinned = readFileSync(join(import.meta.dir, "..", ".bun-version"), "utf8").trim();

if (!process.env.TTYL_SKIP_BUN_CHECK && Bun.semver.order(Bun.version, pinned) < 0) {
  console.error(
    `\nbun ${Bun.version} is older than the ${pinned} in .bun-version; its test results don't match CI.\n` +
      `Running: ${process.execPath}\n` +
      `Upgrade (bun upgrade) or put a ${pinned} bun first on PATH. TTYL_SKIP_BUN_CHECK=1 runs anyway.\n`,
  );
  process.exit(1);
}
