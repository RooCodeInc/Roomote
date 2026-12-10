---
'@roomote/web': minor
---

Roomote MCP now includes a `manage_environments` tool, so admins can list, read, validate, create, and update environments from Claude Code, Codex, Cursor, or any connected MCP client using the same environment definition YAML as the Settings editor. Reads never return stored values such as environment variables or MCP server headers, and updates keep them in place.
