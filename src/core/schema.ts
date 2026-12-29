import { z } from "zod";

// Existing configs with no explicit targets must keep their original outputs.
const LEGACY_TARGETS = ["claude", "codex", "cursor"] as const;
export const MCP_TARGETS = [...LEGACY_TARGETS, "antigravity", "roo", "continue"] as const;
export type McpTarget = (typeof MCP_TARGETS)[number];
export const RULE_TARGETS = [
  "windsurf", "cline", "copilot", "antigravity", "aider", "roo", "continue", "zed", "amazonq",
] as const;
export type RuleTarget = (typeof RULE_TARGETS)[number];
export const TARGETS = [...LEGACY_TARGETS, ...RULE_TARGETS] as const;
export type TargetName = (typeof TARGETS)[number];

export const TargetSchema = z.enum(TARGETS);

export const MCP_TRANSPORTS = ["stdio", "http", "sse"] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

export const MCP_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const ENV_PLACEHOLDER_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export const ManifestFileSchema = z
  .object({
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    target: TargetSchema,
    scope: z.enum(["project", "home"]),
  })
  .strict();

export const ManifestSchema = z
  .object({
    version: z.literal(1),
    files: z.record(z.string(), ManifestFileSchema).default({}),
    aiderReadAdded: z.boolean().optional(),
    codex: z
      .object({
        managedServers: z.array(z.string()).default([]),
      })
      .strict()
      .optional(),
  })
  .strict();

export type Manifest = z.infer<typeof ManifestSchema>;

const EnvRecordSchema = z.record(
  z.string().regex(ENV_NAME_PATTERN, "Environment variable names must match [A-Za-z_][A-Za-z0-9_]*"),
  z.string(),
);

const HeaderRecordSchema = z.record(z.string().min(1), z.string());

// A profile patch has no defaults. Apply defaults only after merging with the base server.
const serverFields = z.strictObject({
  transport: z.enum(MCP_TRANSPORTS),
  command: z.string().min(1).optional(),
  args: z.array(z.string()),
  env: EnvRecordSchema,
  cwd: z.string().min(1).optional(),
  url: z.string().url().optional(),
  headers: HeaderRecordSchema,
  description: z.string().min(1).optional(),
  enabled: z.boolean(),
  targets: z.array(z.enum(MCP_TARGETS)).min(1).optional(),
});

export const McpServerSchema = serverFields.extend({
  transport: serverFields.shape.transport.default("stdio"),
  args: serverFields.shape.args.default([]),
  env: EnvRecordSchema.default({}),
  headers: HeaderRecordSchema.default({}),
  enabled: z.boolean().default(true),
})
  .superRefine((server, ctx) => {
    if (server.transport === "stdio") {
      if (server.command === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["command"],
          message: "stdio MCP servers require a command",
        });
      }
      if (server.url !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["url"],
          message: "stdio MCP servers cannot define a url",
        });
      }
      if (Object.keys(server.headers).length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["headers"],
          message: "stdio MCP servers cannot define headers",
        });
      }
      return;
    }

    if (server.url === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: `${server.transport} MCP servers require a url`,
      });
    }
    if (server.command !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["command"],
        message: `${server.transport} MCP servers cannot define a command`,
      });
    }
    if (server.args.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["args"],
        message: `${server.transport} MCP servers cannot define args`,
      });
    }
    if (Object.keys(server.env).length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["env"],
        message: `${server.transport} MCP servers cannot define env`,
      });
    }
    if (server.cwd !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["cwd"],
        message: `${server.transport} MCP servers cannot define cwd`,
      });
    }
  });

export type McpServer = z.infer<typeof McpServerSchema>;

const TargetsSchema = z
  .array(TargetSchema)
  .min(1, "Select at least one target")
  .refine((targets) => new Set(targets).size === targets.length, "Targets must be unique");

export const ProfileNameSchema = z.string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Use 1-64 letters, digits, underscores or dashes, starting with a letter or digit")
  .refine((name) => !(name in Object.prototype) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name),
    "Reserved profile name");

const serverName = z.string().regex(MCP_NAME_PATTERN, "Invalid MCP server name");

export const ProfileSchema = z.strictObject({
  targets: TargetsSchema.optional(),
  mcp: z.strictObject({
    enabled: z.boolean().optional(),
    servers: z.record(serverName, serverFields.partial()).optional(),
  }).optional(),
});

export type Profile = z.infer<typeof ProfileSchema>;

export const ConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    profiles: z.record(ProfileNameSchema, ProfileSchema).optional(),
    project: z
      .object({
        name: z.string().trim().min(1).optional(),
        targets: TargetsSchema.default([...LEGACY_TARGETS]),
      })
      .strict()
      .default(() => ({ targets: [...LEGACY_TARGETS] })),
    rules: z
      .object({
        files: z.array(z.string().min(1)).default([]),
      })
      .strict()
      .default(() => ({ files: [] })),
    skills: z
      .object({
        enabled: z.boolean().default(true),
      })
      .strict()
      .default({ enabled: true }),
    sync: z
      .object({
        header: z.boolean().default(true),
        backup: z.boolean().default(true),
      })
      .strict()
      .default({ header: true, backup: true }),
    mcp: z
      .object({
        enabled: z.boolean().optional(),
        servers: z.record(serverName, McpServerSchema).default({}),
      })
      .strict()
      .default(() => ({ servers: {} })),
  })
  .strict();

export type AgentsConfig = z.infer<typeof ConfigSchema>;

export interface DefaultConfigOptions {
  name?: string;
  targets?: readonly TargetName[];
}

export function createDefaultConfig(options: DefaultConfigOptions = {}): AgentsConfig {
  const project: Record<string, unknown> = {};
  if (options.name !== undefined) {
    project.name = options.name;
  }
  if (options.targets !== undefined) {
    project.targets = [...options.targets];
  }
  return ConfigSchema.parse({ project });
}

export function extractEnvReferences(value: string): string[] {
  const names = new Set<string>();
  for (const match of value.matchAll(ENV_PLACEHOLDER_PATTERN)) {
    const name = match[1];
    if (name !== undefined) {
      names.add(name);
    }
  }
  return [...names];
}

export function collectServerEnvReferences(server: McpServer): string[] {
  const values: string[] = [];
  if (server.command !== undefined) {
    values.push(server.command);
  }
  values.push(...server.args);
  values.push(...Object.values(server.env));
  if (server.cwd !== undefined) {
    values.push(server.cwd);
  }
  if (server.url !== undefined) {
    values.push(server.url);
  }
  values.push(...Object.values(server.headers));

  const names = new Set<string>();
  for (const value of values) {
    for (const name of extractEnvReferences(value)) {
      names.add(name);
    }
  }
  return [...names].sort();
}
