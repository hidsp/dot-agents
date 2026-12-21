#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";

const targets = ["dist/cli.js", "dist/index.js"];

for (const file of targets) {
  const content = await readFile(file, "utf8");
  if (content.startsWith("#!")) {
    continue;
  }
  await writeFile(file, `#!/usr/bin/env node\n${content}`, "utf8");
  console.log(`added shebang to ${file}`);
}
