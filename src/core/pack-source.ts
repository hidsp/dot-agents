import { posix } from "node:path";
import { z } from "zod";
import { sha256 } from "../utils/fs.js";
import { ConfigError } from "./config.js";

const MAX_FILES = 64;
const MAX_BYTES = 5 * 1024 * 1024;
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const headResponse = z.object({
  sha: commit,
  commit: z.object({ tree: z.object({ sha: commit }) }),
});
const treeResponse = z.object({
  truncated: z.literal(false),
  tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string() })),
});

interface RemoteFile {
  path: string;
  content: string;
}

export interface Download {
  source: string;
  revision: string;
  sha256: string;
  files: RemoteFile[];
}

export function parseSource(value: string) {
  if (value.startsWith("github:")) {
    const [owner, repo, ...path] = value.slice(7).split("/");
    if (owner && repo && /^[a-z0-9-]+$/i.test(owner) && /^[a-z0-9_.-]+$/i.test(repo) &&
        !/^\.+$/.test(repo) && path.every((part) => /^[a-z0-9_.-]+$/i.test(part) && !/^\.+$/.test(part))) {
      const repository = (owner + "/" + repo).toLowerCase();
      return { source: "github:" + [repository, ...path].join("/"), repository, path: path.join("/") };
    }
    throw new ConfigError("Expected github:owner/repo or github:owner/repo/subpath.");
  }

  if (/^https:\/\/[^\s?#\\]+$/i.test(value) && URL.canParse(value)) {
    const url = new URL(value);
    if (!url.username && !url.password && !url.pathname.endsWith("/")) {
      return { source: url.href, repository: null, path: url.pathname.slice(1) };
    }
  }
  throw new ConfigError("Expected a GitHub shorthand or a direct HTTPS file URL without credentials, query, or fragment.");
}

// Keep both metadata and downloads bounded, including chunked responses.
async function downloadText(url: string, limit: number): Promise<{ text: string; size: number }> {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new ConfigError(`Pack download failed (HTTP ${response.status}).`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text = "";
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ConfigError("Pack download exceeds the 5 MiB limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    if (text.includes("\0") || /^\s*<(?:!doctype html|html\b)/i.test(text)) {
      throw new ConfigError("Expected a text pack, received binary data or HTML.");
    }
    return { text, size };
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError("Pack download failed. Check the URL, connectivity, and UTF-8 encoding.");
  }
}

async function github<T>(url: string, schema: z.ZodType<T>): Promise<T> {
  const { text } = await downloadText(url, MAX_BYTES);
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new ConfigError("Invalid or truncated GitHub response. Try a direct HTTPS URL.");
  }
}

function selectPaths(paths: string[], subpath: string): string[] {
  if (subpath && paths.includes(subpath)) return [subpath];
  const prefix = subpath ? subpath + "/" : "";
  const candidates = paths.filter((path) => path.startsWith(prefix));
  const root = candidates.some((path) => path.startsWith(prefix + ".agents/"))
    ? prefix + ".agents/" : prefix;
  const collection = /(^|\/)(rules|skills)(\/|$)/i.test(subpath);
  const selected = candidates.filter((path) => {
    if (!path.startsWith(root)) return false;
    const relative = path.slice(root.length);
    return /^(?:rules|skills)\/[^/]+\.md$/i.test(relative) ||
      /^skills\/[^/]+\/SKILL\.md$/i.test(relative) ||
      /^(?:\.?mcp\.json|config\.toml|RULES\.md|SKILL\.md)$/i.test(relative) ||
      (collection && /^(?:[^/]+\.md|[^/]+\/SKILL\.md)$/i.test(relative));
  }).sort();
  if (selected.length) return selected;
  // A standalone agent instructions file is also a valid single-rule pack.
  const standalone = ["AGENTS.md", "CLAUDE.md"].map((file) => root + file)
    .find((file) => candidates.includes(file));
  return standalone ? [standalone] : [];
}

export async function downloadPack(source: string, pinned?: string): Promise<Download> {
  const { repository, path } = parseSource(source);
  if (!repository) {
    const { text } = await downloadText(source, MAX_BYTES);
    const hash = sha256(text);
    return { source, revision: "sha256:" + hash, sha256: hash, files: [{ path, content: text }] };
  }

  const api = "https://api.github.com/repos/" + repository;
  const revision = pinned ? commit.parse(pinned) : "HEAD";
  const head = await github(api + "/commits/" + revision, headResponse);
  const tree = await github(api + "/git/trees/" + head.commit.tree.sha + "?recursive=1", treeResponse);
  const paths = selectPaths(tree.tree
    .filter((entry) => entry.type === "blob" && /^100(?:644|755)$/.test(entry.mode))
    .map((entry) => entry.path), path);
  if (!paths.length) throw new ConfigError("No matching pack files found. Check the GitHub subpath.");
  if (paths.length > MAX_FILES) throw new ConfigError("Pack exceeds 64 files. Select a smaller subpath.");

  const files: RemoteFile[] = [];
  let remaining = MAX_BYTES;
  for (const file of paths) {
    const encoded = file.split("/").map(encodeURIComponent).join("/");
    const url = `https://raw.githubusercontent.com/${repository}/${head.sha}/${encoded}`;
    const { text, size } = await downloadText(url, remaining);
    remaining -= size;
    files.push({ path: file, content: text });
  }
  const digests = files.map((item) => [item.path, sha256(item.content)]);
  return { source, revision: head.sha, sha256: sha256(JSON.stringify(digests)), files };
}

export function vendorPath(path: string): string {
  const file = posix.basename(path);
  const skill = /(^|\/)skills\//i.test(path) || /(^|\.)skill\.md$/i.test(file);
  const base = /^skill\.md$/i.test(file) && path.includes("/")
    ? posix.basename(posix.dirname(path))
    : file.replace(/(?:\.skill)?\.(md|mdc|txt)$/i, "");
  const name = base.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
  if (!name || name.length > 120) throw new ConfigError("Invalid vendor filename.");
  return (skill ? "skills" : "rules") + "/vendor-" + name + ".md";
}
