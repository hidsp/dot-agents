import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testMcpServers } from "../src/index.js";
import { createWorkspace, writeAgentsConfig, type TestWorkspace } from "./helpers.js";

let ws: TestWorkspace;
beforeEach(async () => {
  ws = await createWorkspace();
  vi.stubEnv("PROBE_TOKEN", "private-value");
  await writeAgentsConfig(ws.root, [
    "[mcp.servers.remote]", 'transport = "http"', 'url = "https://example.org/mcp"',
    'headers = { Authorization = "Bearer ${PROBE_TOKEN}" }',
  ].join("\n"));
});
afterEach(async () => { await ws.cleanup(); });

const init = () => Response.json({
  jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
}, { headers: { "Mcp-Session-Id": "private-session" } });

it.each(["json", "events"])("probes Streamable HTTP with %s replies and a negotiated session", async mode => {
  const reply = JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "echo" }] } });
  const result = mode === "events" ? new Response(
    ': keep-alive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\nevent: message\r\ndata: ' + reply + "\r\n\r\n",
    { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  ) : new Response(reply, { headers: { "Content-Type": "application/json" } });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(init())
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  const report = await testMcpServers(ws);
  expect(report).toMatchObject({ healthy: true, servers: [
    { name: "remote", protocolVersion: "2025-06-18", toolCount: 1, transport: "http" },
  ] });
  expect(JSON.stringify(report)).not.toContain("private-");
  const calls = fetch.mock.calls;
  expect(calls.map(([, options]) => options?.method)).toEqual(["POST", "POST", "POST", "DELETE"]);
  const messages = calls.slice(0, 3).map(([, options]) => JSON.parse(String(options?.body)) as {
    id?: number; method: string;
  });
  expect(messages.map(item => item.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
  expect(messages[1]).not.toHaveProperty("id");
  for (const [index, [url, options]] of calls.entries()) {
    expect(String(url)).toBe("https://example.org/mcp");
    expect(options?.redirect).toBe("error");
    const headers = new Headers(options?.headers);
    expect(headers.get("authorization")).toBe("Bearer private-value");
    expect(headers.get("mcp-session-id")).toBe(index ? "private-session" : null);
    expect(headers.get("mcp-protocol-version")).toBe(index ? "2025-06-18" : null);
  }
});

it("does not connect when a header variable is missing", async () => {
  vi.stubEnv("PROBE_TOKEN", undefined);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect((await testMcpServers(ws)).servers[0]?.error).toContain("PROBE_TOKEN");
  expect(fetch).not.toHaveBeenCalled();
});

it("aborts stalled HTTP requests on the same total deadline", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetch);
  const report = await testMcpServers(ws, { timeoutMs: 40 });
  expect(report.servers[0]?.error).toContain("Timed out");
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});

it.each([
  [new Response("private-value", { status: 401 }), "HTTP 401"],
  [Response.json({ id: 99, jsonrpc: "2.0", result: {} }), "response ID"],
  [Response.json({ id: 1, jsonrpc: "2.0", result: { protocolVersion: "private-value" } }), "protocol version"],
  [new Response("private-value"), "Malformed"],
] as const)("handles an invalid HTTP response without leaking its contents", async (response, reason) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const result = await testMcpServers(ws);
  expect(result.healthy).toBe(false);
  expect(result.servers[0]?.error).toContain(reason);
  expect(JSON.stringify(result)).not.toContain("private-value");
});
