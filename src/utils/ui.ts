import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import colors from "picocolors";
import { targetLabel, type SyncResult } from "../core/sync.js";
import { colorizeDiff, generateUnifiedDiff, toPosixPath } from "./fs.js";

export function readVersion(): string {
  const pkg: unknown = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  if (typeof pkg !== "object" || !pkg || !("version" in pkg) || typeof pkg.version !== "string") {
    throw new Error("Missing CLI version.");
  }
  return pkg.version;
}

export const tty = Boolean(process.stdout.isTTY && process.env.TERM !== "dumb");
export const pc = colors.createColors(tty && process.env.NO_COLOR === undefined);

export function card(title: string, summary: string, version = readVersion(), interactive = tty): string {
  if (!interactive) return [title, summary].filter(Boolean).join("  ");
  const label = " dot-agents v" + version + " ";
  const line = [title, summary].filter(Boolean).join("  \u00b7  ");
  const width = Math.max(label.length + 4, line.length + 4);
  const bar = "\u2500";
  const border = pc.cyan("\u2502");
  if (width > (process.stdout.columns || 100)) return pc.bold(title) + "  " + summary;
  return [
    pc.cyan("\u256d" + bar) + pc.bold(label) + pc.cyan(bar.repeat(width - label.length - 3) + "\u256e"),
    border + " " + pc.bold(title) + (summary ? pc.dim("  \u00b7  ") + summary : "") +
      " ".repeat(width - line.length - 3) + border,
    pc.cyan("\u2570" + bar.repeat(width - 2) + "\u256f"),
  ].join("\n");
}

export function tree(result: SyncResult): string {
  const groups = new Map<string, SyncResult["files"]>();
  for (const item of result.files) {
    const target = targetLabel(item.file.target);
    const files = groups.get(target) ?? [];
    files.push(item);
    groups.set(target, files);
  }
  const lines: string[] = [];
  const fork = (last: boolean) => pc.dim(last ? "\u2570\u2500 " : "\u251c\u2500 ");
  let index = 0;
  for (const [label, items] of groups) {
    const last = ++index === groups.size;
    const indent = last ? "   " : pc.dim("\u2502  ");
    lines.push(fork(last) + pc.bold(label));
    items.forEach((item, i) => {
      const action = item.action === "unchanged" ? pc.dim("synced") : pc.green(item.action);
      const path = stripVTControlCharacters(item.file.displayPath);
      lines.push(indent + fork(i === items.length - 1) + action + "  " + path);
      if (item.backupPath) {
        const backup = toPosixPath(relative(result.plan.context.root, item.backupPath));
        lines.push(indent + pc.dim("   backup  " + stripVTControlCharacters(backup)));
      }
    });
  }
  return lines.join("\n");
}

export function printDiff(item: SyncResult["files"][number]): void {
  const patch = generateUnifiedDiff(item.file.displayPath, item.previousContent ?? "", item.file.content);
  const text = stripVTControlCharacters(patch).replace(/\n$/, "");
  console.log(tty && process.env.NO_COLOR === undefined ? colorizeDiff(text) : text);
}

export function diffJson(result: SyncResult) {
  const files = result.files.filter(({ action }) => action !== "unchanged").map(({ file, action, previousContent }) => {
    // Config files can include credentials or unrelated home settings. Never expose a raw plan.
    const redacted = file.kind !== "markdown" && file.kind !== "mdc";
    return {
      target: file.target, path: file.displayPath, action, redacted,
      diff: redacted ? null : generateUnifiedDiff(file.displayPath, previousContent ?? "", file.content),
    };
  });
  return { profile: result.plan.context.profile ?? null, changed: files.length, files };
}

export function printSyncResult(result: SyncResult, title = "Sync"): void {
  const { config, ruleCount, skillCount, context } = result.plan;
  const servers = config.mcp.enabled === false ? 0 : Object.values(config.mcp.servers).filter((s) => s.enabled).length;
  const label = result.dryRun ? "Dry run" : title;
  const count = (value: number, label: string) => `${value} ${label}${value === 1 ? "" : "s"}`;
  const counts = [
    count(config.project.targets.length, "agent"), count(ruleCount, "rule"), count(skillCount, "skill"), servers + " MCP",
  ].join("  ");
  console.log(card(label, counts));
  if (title === "Initialized") console.log(pc.green("+") + " Created .agents/config.toml");
  if (context.profile) console.log("Profile: " + pc.cyan(context.profile));
  if (result.dryRun) {
    for (const file of result.files) if (file.action !== "unchanged") printDiff(file);
    console.log(`${result.changed} file(s) would change. No files were written.`);
    return;
  }
  if (result.changed || tty) console.log(tree(result));
  console.log(pc.green("ok") + (result.changed
    ? ` Synced ${count(result.changed, "file")}, ${count(result.backups.length, "backup")}.`
    : ` Everything is already in sync (${count(result.files.length, "file")} checked).`));
}
