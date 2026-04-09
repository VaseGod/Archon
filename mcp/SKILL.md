---
name: archon-mcp-servers
version: 1.0.0
description: MCP skill definition for Archon's enterprise data source servers
---

# Context Injection

When using these tools, always inject the following context at the start of each tool call:
- Current user intent (from task classifier output)
- Relevant task class: {{ task_class }}
- Token budget remaining: {{ token_budget_remaining }}
- Session ID: {{ session_id }}

# Tool Allowlist

The following tools are PERMITTED for use by agents:

## postgres
- `postgres/list_resources` — List available database tables and schemas
- `postgres/read_resource` — Read rows from a table (SELECT only)
- `postgres/call_tool/query` — Execute a parameterized SELECT query
- `postgres/call_tool/describe_table` — Get column types and constraints

## confluence
- `confluence/list_resources` — List accessible Confluence spaces
- `confluence/read_resource` — Read a Confluence page by ID or title
- `confluence/call_tool/search` — Full-text search across spaces
- `confluence/call_tool/get_children` — List child pages

## jira
- `jira/list_resources` — List accessible Jira projects
- `jira/read_resource` — Read a Jira issue by key (e.g. PROJ-123)
- `jira/call_tool/search_issues` — JQL search for issues
- `jira/call_tool/create_issue` — Create a new issue (requires confirm: true)
- `jira/call_tool/add_comment` — Add a comment to an issue

# Tool Denylist

The following actions are FORBIDDEN without explicit human approval:

- `postgres/call_tool/execute` — Raw SQL execution (no arbitrary DML/DDL)
- Any tool call with `DROP`, `TRUNCATE`, `DELETE`, `ALTER TABLE` in payload
- `jira/call_tool/delete_issue` — Requires `confirm: true` AND human-in-the-loop flag
- `confluence/call_tool/delete_page` — Permanently destructive, always denied
- Any tool that modifies ACLs, permissions, or authentication settings

# Token Budget

| Tool | Max tokens per call |
|------|---------------------|
| `postgres/read_resource` | 4,096 |
| `postgres/call_tool/query` | 2,048 |
| `confluence/read_resource` | 8,192 |
| `confluence/call_tool/search` | 2,048 |
| `jira/read_resource` | 4,096 |
| `jira/call_tool/search_issues` | 4,096 |
| `jira/call_tool/create_issue` | 1,024 |

# Dangerous-Action Guardrails

## Confirmation Protocol

Any tool call classified as "dangerous" (mutation, deletion, creation) MUST include:

```json
{
  "confirm": true,
  "reason": "<human-readable explanation>",
  "dry_run": false
}
```

If `confirm` is missing or `false`, the server will return:
```json
{
  "error": "DANGEROUS_ACTION_BLOCKED",
  "message": "This action requires explicit confirmation. Set confirm: true with a reason."
}
```

## Immutable Guardrails (cannot be overridden by agent)

1. No DELETE operations on any resource without confirm flag
2. No schema modifications in Postgres
3. No bulk operations affecting >100 rows without explicit pagination
4. All write operations are logged to `/logs/mcp-audit.jsonl`
5. Rate limit: max 60 tool calls per minute per agent session
