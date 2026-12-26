# Security Policy

## Supported Versions

Security fixes are provided for the latest released version. Older versions are not supported.

## Reporting a Vulnerability

Please report suspected vulnerabilities privately through GitHub's [private vulnerability reporting](https://github.com/hidsp/dot-agents/security/advisories/new) feature. Do not open a public issue or disclose vulnerability details publicly before a fix is available.

## What to include

- The CLI version, Node.js version, operating system, and affected command or Action.
- A minimal reproduction using synthetic rules and placeholder credentials.
- The expected behavior, observed impact, and potential mitigations.

Remove tokens, private instructions, local paths, MCP environment values, and backup contents before sharing logs. Revoke exposed credentials immediately.

## Coordinated disclosure

Maintainers will triage reports privately, work with reporters to reproduce the issue, and coordinate a fix and advisory before public disclosure. Please keep reproduction details private until that process is complete.

## Using dot-agents safely

Review imported rules and MCP commands before trusting a workspace. Inspect generated files and backups before committing. Use read-only permissions for CI drift checks and avoid passing credentials to workflows running untrusted changes.
