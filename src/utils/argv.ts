const ADD_MCP_BOUNDARY_OPTIONS = new Set([
  "--command",
  "--env",
  "--force",
  "--json",
  "--dir",
  "--home",
  "--args-json",
  "--help",
  "-h",
]);

function isAddMcpBoundary(token: string): boolean {
  return (
    ADD_MCP_BOUNDARY_OPTIONS.has(token) ||
    token.startsWith("--args=") ||
    token.startsWith("--command=") ||
    token.startsWith("--env=") ||
    token.startsWith("--dir=") ||
    token.startsWith("--home=")
  );
}

const ADD_MCP_VALUE_OPTIONS = new Set([
  "--command",
  "--env",
  "--dir",
  "--home",
  "--args-json",
]);

/**
 * Commander treats values that start with "-" as options, which breaks the
 * common "npx -y <package>" pattern in "--args <args...>". This rewrites the
 * "--args" segment of "add mcp" into a JSON-encoded hidden option so flags
 * such as "-y" are passed through untouched.
 */
export function normalizeAddMcpArgv(argv: readonly string[]): string[] {
  const addIndex = argv.findIndex((token, index) =>
    (token === "add" && argv[index + 1] === "mcp") || (token === "mcp" && argv[index + 1] === "add"));
  if (addIndex === -1) {
    return [...argv];
  }

  const result: string[] = argv.slice(0, addIndex + 2);
  let index = addIndex + 2;

  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined) {
      break;
    }

    if (token === "--args" || token.startsWith("--args=")) {
      const collected: string[] = [];
      if (token.startsWith("--args=")) {
        collected.push(token.slice("--args=".length));
      }
      index += 1;
      while (index < argv.length) {
        const next = argv[index];
        if (next === undefined || isAddMcpBoundary(next)) {
          break;
        }
        collected.push(next);
        index += 1;
      }
      if (collected.length === 0) {
        result.push("--args");
      } else {
        result.push("--args-json", JSON.stringify(collected));
      }
      continue;
    }

    if (ADD_MCP_VALUE_OPTIONS.has(token)) {
      result.push(token);
      index += 1;
      const value = argv[index];
      if (value !== undefined) {
        result.push(value);
        index += 1;
      }
      continue;
    }

    result.push(token);
    index += 1;
  }

  return result;
}
