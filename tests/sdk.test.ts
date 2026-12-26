import { expect, it } from "vitest";
import {
  addMcpServer, ConfigError, loadConfig, runDoctor, runInit, runSync, validateConfig,
  type DoctorReport, type DotAgentsConfig, type McpServerConfig, type SyncResult,
} from "../src/index.js";
import { createWorkspace } from "./helpers.js";

it("validates unknown objects, supplies defaults and rejects invalid input", () => {
  const config: DotAgentsConfig = validateConfig({ project: { targets: ["copilot"] } });
  expect(config.sync.backup).toBe(true);
  expect(() => validateConfig({ project: { targets: ["unknown"] } })).toThrow(ConfigError);
  expect(() => validateConfig({ extra: true })).toThrow(ConfigError);
});

it("supports a typed SDK workflow from initialization to diagnostics", async ({ onTestFinished }) => {
  const workspace = await createWorkspace();
  onTestFinished(workspace.cleanup);
  await runInit({ ...workspace, yes: true });
  await addMcpServer({ root: workspace.root, name: "example", command: "node" });
  const config: DotAgentsConfig = validateConfig((await loadConfig(workspace.root)).config);
  const server: McpServerConfig | undefined = config.mcp.servers.example;
  expect(server?.transport).toBe("stdio");
  const result: SyncResult = await runSync(workspace);
  expect(result.changed).toBeGreaterThan(0);
  const report: DoctorReport = await runDoctor(workspace);
  expect(report.issues).toEqual([]);
});
