#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsupCli = join(repoRoot, "node_modules", "tsup", "dist", "cli-default.js");
const tscCli = join(repoRoot, "node_modules", "typescript", "bin", "tsc");

const bundled = spawnSync(process.execPath, [tsupCli], {
  cwd: repoRoot,
  encoding: "utf8",
});

if (bundled.status === 0) {
  process.stdout.write(bundled.stdout ?? "");
  process.stderr.write(bundled.stderr ?? "");
  process.exit(0);
}

const bundlerOutput = `${bundled.stdout ?? ""}\n${bundled.stderr ?? ""}`;
const serviceUnavailable = /service was stopped|failed to start esbuild|esbuild.*EPERM/i.test(
  bundlerOutput,
);

if (!serviceUnavailable) {
  process.stdout.write(bundled.stdout ?? "");
  process.stderr.write(bundled.stderr ?? "");
  process.exit(bundled.status ?? 1);
}

console.log("esbuild service is unavailable in this environment; compiling with tsc instead.");

const compiled = spawnSync(process.execPath, [tscCli, "-p", "tsconfig.build.json"], {
  cwd: repoRoot,
  stdio: "inherit",
});
if (compiled.status !== 0) {
  process.exit(compiled.status ?? 1);
}

const shebang = spawnSync(process.execPath, [join(repoRoot, "scripts", "fix-shebang.mjs")], {
  cwd: repoRoot,
  stdio: "inherit",
});
process.exit(shebang.status ?? 1);
