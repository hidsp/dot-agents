import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

const action = z.object({
  inputs: z.object({
    profile: z.object({ required: z.literal(false), default: z.literal("") }),
    command: z.object({ default: z.literal("doctor") }),
  }),
  runs: z.object({
    using: z.literal("composite"),
    steps: z.array(z.object({ env: z.record(z.string(), z.string()), run: z.string() })),
  }),
}).parse(parse(readFileSync(new URL("../action.yml", import.meta.url), "utf8")));

it("passes the optional profile through a quoted environment variable", () => {
  expect(action.runs.steps[0]?.env).toMatchObject({
    DOT_AGENTS_COMMAND: "${{ inputs.command }}", DOT_AGENTS_PROFILE: "${{ inputs.profile }}",
  });
});

it.skipIf(process.platform === "win32").each([
  ["doctor", "", ["doctor"]],
  ["sync --dry-run", "work", ["sync", "--dry-run", "--profile", "work"]],
  ["doctor --fix", "ci", ["doctor", "--fix", "--profile", "ci"]],
  ["diff", "invalid value", ["diff", "--profile", "invalid value"]],
])("builds the argv for %s with profile '%s' offline", (command, profile, expected) => {
  // Replace npx with a local function and disable executable lookup in the step.
  const shell = 'npx() { printf "%s\\n" "$@"; }\nPATH=""\n' + action.runs.steps[0]!.run;
  const output = execFileSync("bash", ["-ec", shell], {
    encoding: "utf8", env: { DOT_AGENTS_COMMAND: command, DOT_AGENTS_PROFILE: profile },
  });
  expect(output.trimEnd().split("\n")).toEqual(["--yes", "dot-agents-cli@1.2.0", ...expected]);
});
