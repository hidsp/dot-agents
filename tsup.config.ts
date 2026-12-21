import { defineConfig } from "tsup";

// esbuild's long-lived service process cannot start in some restricted
// environments (sandboxed CI, Windows policy agents). When "npm run build"
// detects that, it falls back to "npm run build:tsc", which emits the same
// entry points with tsc instead.
export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    index: "src/index.ts",
  },
  format: ["esm"],
  target: "node20",
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: false,
  splitting: false,
  shims: false,
});
