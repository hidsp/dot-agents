import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { findExecutable } from "./doctor.js";
import { ENV_PLACEHOLDER_PATTERN, type McpServer } from "./schema.js";

// Only these fixed diagnostics may cross the CLI boundary. Responses, stderr,
// URLs, expanded arguments and proxy errors can all contain secrets.
export class ProbeError extends Error {}

export interface RpcMessage {
  jsonrpc: "2.0";
  id?: number;
  method: string;
  params: Record<string, unknown>;
}

export interface ProbeTransport {
  send(message: RpcMessage, protocol?: string): Promise<unknown>;
  close(): void | Promise<void>;
}

const maxSize = 4 * 1024 * 1024;
const envelope = z.object({
  jsonrpc: z.literal("2.0"), id: z.number().optional(), method: z.string().optional(),
  result: z.unknown().optional(), error: z.unknown().optional(),
});

function reply(text: string, request: RpcMessage) {
  let parsed;
  try {
    parsed = envelope.parse(JSON.parse(text));
  } catch {
    throw new ProbeError("Malformed JSON-RPC response.");
  }
  if (parsed.id === undefined && parsed.method?.startsWith("notifications/")) return undefined;
  if (parsed.id !== request.id) throw new ProbeError("Unexpected JSON-RPC response ID.");
  if (parsed.error !== undefined) throw new ProbeError(`Server rejected ${request.method}.`);
  if (parsed.result === undefined) throw new ProbeError("Missing JSON-RPC result.");
  return parsed.result;
}

function expand(value: string) {
  return value.replace(ENV_PLACEHOLDER_PATTERN, (_, key: string) => process.env[key] ?? "");
}

function expandMap(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, expand(value)]));
}

export async function stdioTransport(
  server: McpServer, root: string, signal: AbortSignal,
): Promise<ProbeTransport> {
  const cwd = resolve(root, expand(server.cwd ?? "."));
  const env = expandMap(server.env);
  // Match MCP's restricted environment convention. Forward other variables only by explicit mapping.
  for (const key of ["PATH", "HOME", "USER", "SHELL", "LANG", "TMPDIR", "TEMP", "TMP",
    "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "USERPROFILE", "PATHEXT", "ComSpec"]) {
    const value = process.env[key];
    if (value !== undefined && !value.startsWith("()") && !Object.hasOwn(env, key)) env[key] = value;
  }
  const command = expand(server.command ?? "");
  let binary = await findExecutable(command, { cwd, pathValue: env.PATH ?? "", pathExt: env.PATHEXT });
  if (!binary) {
    const label = /^[\w.-]+$/.test(server.command ?? "") ? ` "${command}"` : "";
    throw new ProbeError(`Executable${label} not found or not executable. Check PATH and cwd.`);
  }
  const args = server.args.map(expand);
  if (process.platform === "win32" && command === "npx" && binary.toLowerCase().endsWith(".cmd")) {
    args.unshift(join(dirname(binary), "node_modules", "npm", "bin", "npx-cli.js"));
    binary = process.execPath;
  }
  signal.throwIfAborted();
  const grouped = process.platform !== "win32";
  const child = spawn(binary, args, {
    cwd, env, shell: false, windowsHide: true, detached: grouped, stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
  const output = child.stdout.setEncoding("utf8")[Symbol.asyncIterator]();
  child.on("error", () => child.stdout.destroy());
  child.stdin.on("error", () => child.stdout.destroy());
  let buffer = "";
  return {
    async send(message) {
      child.stdin.write(JSON.stringify(message) + "\n");
      if (message.id === undefined) return;
      let received = 0;
      while (true) {
        signal.throwIfAborted();
        const newline = buffer.indexOf("\n");
        if (newline < 0) {
          const chunk = await output.next();
          if (chunk.done) throw new ProbeError("Server exited before completing the handshake.");
          const text = String(chunk.value);
          received += text.length;
          if (received > maxSize) throw new ProbeError("Response exceeds the size limit.");
          buffer += text;
          continue;
        }
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const result = reply(line, message);
        if (result !== undefined) return result;
      }
    },
    async close() {
      child.stdin.destroy();
      child.stdout.destroy();
      // Package launchers may leave a grandchild holding the pipes open.
      try {
        if (grouped && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // The process group already exited.
      }
      // Waiting for the close event also releases the process cwd on Windows.
      await exited;
    },
  };
}

async function httpResult(response: Response, request: RpcMessage) {
  const reader = response.body?.getReader();
  if (!reader) throw new ProbeError("Missing HTTP response body.");
  const events = response.headers.get("content-type")?.includes("text/event-stream");
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      size += value?.length ?? 0;
      if (size > maxSize) throw new ProbeError("Response exceeds the size limit.");
      buffer += decoder.decode(value, { stream: !done });
      if (events) {
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = done ? "" : blocks.pop() ?? "";
        for (const block of blocks) {
          const data = block.split(/\r?\n/).filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).trimStart()).join("\n");
          if (!data) continue;
          const result = reply(data, request);
          if (result !== undefined) return result;
        }
      }
      if (done) break;
    }
    if (events) throw new ProbeError("HTTP event stream closed without a reply.");
    return reply(buffer, request);
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function httpTransport(server: McpServer, signal: AbortSignal): ProbeTransport {
  const url = new URL(expand(server.url ?? ""));
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new ProbeError("Use HTTP(S) and pass credentials in headers.");
  }
  const headers = new Headers(expandMap(server.headers));
  headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json, text/event-stream");
  return {
    async send(message, protocol) {
      if (protocol) headers.set("MCP-Protocol-Version", protocol);
      const response = await fetch(url, {
        method: "POST", headers: new Headers(headers), body: JSON.stringify(message), signal, redirect: "error",
      });
      if (!response.ok || message.id === undefined) {
        void response.body?.cancel().catch(() => {});
        if (!response.ok) throw new ProbeError(`HTTP ${response.status} during ${message.method}.`);
        return;
      }
      const session = response.headers.get("Mcp-Session-Id");
      if (message.method === "initialize" && session) headers.set("Mcp-Session-Id", session);
      return httpResult(response, message);
    },
    async close() {
      if (headers.has("Mcp-Session-Id") && !signal.aborted) {
        // Session termination is best effort. Never wait beyond the probe deadline.
        try {
          const response = await fetch(url, {
            method: "DELETE", headers, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(250)]),
          });
          await response.body?.cancel();
        } catch {
          // A server can reject DELETE even when tool discovery succeeded.
        }
      }
    },
  };
}
