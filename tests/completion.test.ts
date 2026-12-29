import { expect, it, vi } from "vitest";
import { buildProgram } from "../src/program.js";

it.each([
  ["bash", "complete -F _dot_agents"],
  ["zsh", "compdef _dot_agents"],
  ["fish", "complete -c $cmd"],
  ["powershell", "Register-ArgumentCompleter -Native"],
])("prints a standalone %s completion script", async (shell, registration) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await buildProgram().parseAsync(["completion", shell], { from: "user" });
  expect(log).toHaveBeenCalledTimes(1);
  const script: unknown = log.mock.calls[0]?.[0];
  for (const word of [registration, "dot-agents-cli", "init", "sync", "status", "doctor", "add",
    "mcp", "remove", "test", "--timeout", "--presets", "brave-search", "install", "update", "--frozen", "diff", "profile", "list", "create", "--profile", "--help", "--dry-run", "--fix", "--preset", "--target", "--json", "antigravity", "aider", "roo", "continue", "zed", "amazonq", "minimal team full"]) {
    expect(script).toContain(word);
  }
  expect(script).not.toContain("\x1b");
});

it("rejects unsupported shells without emitting a script", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(buildProgram().parseAsync(["completion", "unknown"], { from: "user" })).rejects.toThrow("Expected shell");
  expect(log).not.toHaveBeenCalled();
});
