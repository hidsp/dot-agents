# Release and ecosystem compatibility

The latest published CLI archive is [1.4.2](https://github.com/hidsp/dot-agents/releases/tag/v1.4.2) and the companion is [MCP 0.2.2](https://github.com/hidsp/dot-agents-mcp/releases/tag/v0.2.2). The main branch may contain unreleased patches; use a release tag in production.

## Publish checklist

1. Update package.json and package-lock.json, changelog, and versioned Action references.
2. Verify CI, including Node 20/22/24 on Linux, Windows and macOS.
3. Tag the tested commit, then review the generated draft release and its SHA-256 digest.
4. Configure an npm publishing credential in the repository's Actions secrets (`NPM_TOKEN`) before the publish job; never put the token in source or logs. If publication is pending, GitHub release archives remain usable. Rerun the publish job after configuring access.
5. Check npm and GitHub Releases separately before updating downstream pins.

Archived MCP presets remain available for compatibility: review their maintenance status, grant minimal permissions, and prefer maintained alternatives for new deployments.
