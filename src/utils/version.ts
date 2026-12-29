import { readFileSync } from "node:fs";

export function readVersion(): string {
  const pkg: unknown = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  if (typeof pkg !== "object" || !pkg || !("version" in pkg) || typeof pkg.version !== "string") {
    throw new Error("Missing CLI version.");
  }
  return pkg.version;
}
