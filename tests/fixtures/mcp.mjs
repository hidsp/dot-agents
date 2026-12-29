import { createInterface } from "node:readline";
import process from "node:process";

const mode = process.argv[2];
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
let initialized = false;
let ready = false;
for await (const line of createInterface({ input: process.stdin })) {
  const { jsonrpc, id, method, params } = JSON.parse(line);
  if (jsonrpc !== "2.0") process.exit(1);
  if (mode === "hang") continue;
  if (mode === "exit") process.exit(1);
  if (mode === "malformed") {
    process.stdout.write("private-data\n");
    continue;
  }
  if (mode === "error") {
    send({ id, error: { code: -32603, message: "private-data" } });
    continue;
  }
  if (method === "initialize" && params.clientInfo.name === "dot-agents" && params.capabilities) {
    if (mode === "env" && (process.env.MAPPED !== "private-data" || process.argv[3] !== "prefix-private-data" ||
        process.env.MCP_FIXTURE_SECRET !== undefined)) process.exit(2);
    process.stderr.write("private-data\n");
    initialized = true;
    send({ id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" } } });
  } else if (method === "notifications/initialized" && initialized && id === undefined) {
    ready = true;
  } else if (method === "tools/list" && ready) {
    if (mode === "stall") continue;
    send({ method: "notifications/message", params: { data: "private-data" } });
    const tool = { name: "tool", inputSchema: { type: "object" } };
    if (mode === "loop" || !params.cursor) {
      send({ id, result: { tools: [tool], nextCursor: "more" } });
    } else if (params.cursor === "more") {
      send({ id, result: { tools: [{ ...tool, name: "another" }] } });
    }
  } else {
    process.exit(3);
  }
}
