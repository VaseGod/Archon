/**
 * mcp/shared/types.ts
 * Shared types and utilities for all MCP server implementations.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { LogLevel } from '../../lib/logger.js';

// ─── Structured log re-export ─────────────────────────────────────────────────
export type { LogLevel };

// ─── Dangerous-action confirmation ───────────────────────────────────────────

export interface ConfirmationPayload {
  confirm: boolean;
  reason: string;
  dry_run?: boolean;
}

export class DangerousActionBlockedError extends Error {
  readonly code = 'DANGEROUS_ACTION_BLOCKED';

  constructor(action: string) {
    super(
      `Action "${action}" is a dangerous operation. ` +
      'Provide { confirm: true, reason: "<explanation>" } in arguments to proceed.'
    );
    this.name = 'DangerousActionBlockedError';
  }
}

export function requireConfirmation(args: Record<string, unknown>, actionName: string): void {
  if (args['confirm'] !== true) {
    throw new DangerousActionBlockedError(actionName);
  }
}

// ─── Token budget validation ──────────────────────────────────────────────────

export const TOKEN_BUDGETS: Record<string, number> = {
  'postgres/read_resource': 4096,
  'postgres/call_tool/query': 2048,
  'confluence/read_resource': 8192,
  'confluence/call_tool/search': 2048,
  'jira/read_resource': 4096,
  'jira/call_tool/search_issues': 4096,
  'jira/call_tool/create_issue': 1024,
};

// ─── Audit log entry ──────────────────────────────────────────────────────────

export interface AuditEntry {
  ts: string;
  server: string;
  tool: string;
  args: Record<string, unknown>;
  result: 'ok' | 'blocked' | 'error';
  durationMs: number;
}

// ─── Common resource type ─────────────────────────────────────────────────────

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

// Re-export the SDK's canonical result type so all servers use it directly
export type { CallToolResult };

export function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

export function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}
