/**
 * mcp/servers/jira.ts
 * MCP server: Jira REST API → MCP adapter.
 *
 * Auth: API key (email + token) via Basic auth.
 * Environment: JIRA_BASE_URL, JIRA_API_EMAIL, JIRA_API_KEY
 *
 * Exposes:
 *   list_resources  — list all Jira projects
 *   read_resource   — fetch an issue by key (jira://issues/PROJ-123)
 *   call_tool       — search_issues (JQL) | create_issue | add_comment
 *
 * Dangerous actions: delete_issue requires confirm:true and still returns a warning.
 */

import 'dotenv/config';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { createLogger } from '../../lib/logger.js';
import { textResult, errorResult, requireConfirmation } from '../shared/types.js';

const log = createLogger('mcp:jira');

// ─── Config ───────────────────────────────────────────────────────────────────

interface JiraConfig {
  baseUrl: string;
  email: string;
  apiKey: string;
  authHeader: string;
}

function getConfig(): JiraConfig {
  const baseUrl = process.env['JIRA_BASE_URL'];
  const email = process.env['JIRA_API_EMAIL'];
  const apiKey = process.env['JIRA_API_KEY'];
  if (!baseUrl || !email || !apiKey) {
    throw new Error('JIRA_BASE_URL, JIRA_API_EMAIL, and JIRA_API_KEY environment variables are required');
  }
  const authHeader = 'Basic ' + Buffer.from(`${email}:${apiKey}`).toString('base64');
  return { baseUrl: baseUrl.replace(/\/$/, ''), email, apiKey, authHeader };
}

// ─── HTTP helper ──────────────────────────────────────────────────────────────

async function jiraFetch<T>(
  path: string,
  config: JiraConfig,
  options: RequestInit = {}
): Promise<T> {
  const url = `${config.baseUrl}/rest/api/3${path}`;
  log.debug('Jira API request', { url, method: options.method ?? 'GET' });

  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: config.authHeader,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(options.headers as Record<string, string> ?? {}),
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Jira API error ${response.status}: ${body}`);
  }

  if (response.status === 204) return {} as T;
  return response.json() as Promise<T>;
}

// ─── Response types (partial) ─────────────────────────────────────────────────

interface JiraProject {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
}

interface JiraProjectsResponse {
  values: JiraProject[];
  total: number;
}

interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary: string;
    description: unknown;
    status: { name: string };
    assignee: { displayName: string } | null;
    reporter: { displayName: string } | null;
    priority: { name: string } | null;
    issuetype: { name: string };
    created: string;
    updated: string;
    labels: string[];
  };
}

interface JiraSearchResponse {
  issues: JiraIssue[];
  total: number;
  startAt: number;
  maxResults: number;
}

// ─── Tool Schemas ──────────────────────────────────────────────────────────────

const SearchIssuesSchema = z.object({
  jql: z.string().min(1).describe('JQL query (e.g. "project = MYPROJ AND status = Open")'),
  maxResults: z.number().int().min(1).max(100).optional().default(20),
  fields: z.array(z.string()).optional().describe('Specific fields to return'),
});

const CreateIssueSchema = z.object({
  projectKey: z.string().min(1).describe('Project key (e.g. MYPROJ)'),
  summary: z.string().min(1).describe('Issue summary/title'),
  issueType: z.string().optional().default('Task').describe('Issue type (Task, Bug, Story, etc.)'),
  description: z.string().optional().describe('Issue description in plain text'),
  labels: z.array(z.string()).optional().describe('Labels to apply'),
  assigneeAccountId: z.string().optional().describe('Assignee account ID'),
  confirm: z.boolean().optional().describe('Must be true to create a new issue'),
  reason: z.string().optional().describe('Reason for creating this issue'),
});

const AddCommentSchema = z.object({
  issueKey: z.string().min(1).describe('Issue key (e.g. MYPROJ-123)'),
  body: z.string().min(1).describe('Comment text'),
});

// ─── Server Factory ────────────────────────────────────────────────────────────

export function createJiraServer(): Server {
  const server = new Server(
    { name: 'archon-jira', version: '1.0.0' },
    { capabilities: { resources: {}, tools: {} } }
  );

  // ── list_resources: enumerate projects ────────────────────────────────────

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const config = getConfig();
    const data = await jiraFetch<JiraProjectsResponse>(
      '/project/search?maxResults=100&orderBy=name',
      config
    );

    const resources = data.values.map((proj) => ({
      uri: `jira://projects/${proj.key}`,
      name: `[${proj.key}] ${proj.name}`,
      description: `Jira project: ${proj.name} (${proj.projectTypeKey})`,
      mimeType: 'application/json',
    }));

    log.info('list_resources', { projectCount: resources.length });
    return { resources };
  });

  // ── read_resource: fetch issue ────────────────────────────────────────────

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const uri = req.params.uri;
    const issueMatch = /^jira:\/\/issues\/([A-Z][A-Z0-9]+-\d+)$/.exec(uri);
    const projectMatch = /^jira:\/\/projects\/([A-Z][A-Z0-9]+)$/.exec(uri);

    if (issueMatch) {
      const issueKey = issueMatch[1] ?? '';
      const config = getConfig();
      try {
        const issue = await jiraFetch<JiraIssue>(`/issue/${issueKey}`, config);
        const text = JSON.stringify(
          {
            key: issue.key,
            summary: issue.fields.summary,
            status: issue.fields.status.name,
            type: issue.fields.issuetype.name,
            priority: issue.fields.priority?.name ?? null,
            assignee: issue.fields.assignee?.displayName ?? null,
            reporter: issue.fields.reporter?.displayName ?? null,
            labels: issue.fields.labels,
            created: issue.fields.created,
            updated: issue.fields.updated,
          },
          null,
          2
        );
        log.info('read_resource/issue', { issueKey });
        return { contents: [{ uri, mimeType: 'application/json', text }] };
      } catch (err) {
        return { contents: [{ uri, mimeType: 'text/plain', text: String(err) }] };
      }
    }

    if (projectMatch) {
      const projectKey = projectMatch[1] ?? '';
      const config = getConfig();
      try {
        const data = await jiraFetch<JiraProject>(`/project/${projectKey}`, config);
        return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] };
      } catch (err) {
        return { contents: [{ uri, mimeType: 'text/plain', text: String(err) }] };
      }
    }

    return { contents: [errorResult(`Unsupported Jira URI: ${uri}`)] };
  });

  // ── list_tools ────────────────────────────────────────────────────────────

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: 'search_issues',
        description: 'Search Jira issues using JQL (Jira Query Language)',
        inputSchema: {
          type: 'object',
          properties: {
            jql: { type: 'string', description: 'JQL query string' },
            maxResults: { type: 'number', description: 'Max results (1-100, default 20)' },
            fields: { type: 'array', items: { type: 'string' }, description: 'Fields to include' },
          },
          required: ['jql'],
        },
      },
      {
        name: 'create_issue',
        description: 'Create a new Jira issue. Requires confirm: true.',
        inputSchema: {
          type: 'object',
          properties: {
            projectKey: { type: 'string' },
            summary: { type: 'string' },
            issueType: { type: 'string', default: 'Task' },
            description: { type: 'string' },
            labels: { type: 'array', items: { type: 'string' } },
            confirm: { type: 'boolean', description: 'Must be true' },
            reason: { type: 'string', description: 'Why this issue is being created' },
          },
          required: ['projectKey', 'summary', 'confirm', 'reason'],
        },
      },
      {
        name: 'add_comment',
        description: 'Add a comment to a Jira issue',
        inputSchema: {
          type: 'object',
          properties: {
            issueKey: { type: 'string', description: 'e.g. MYPROJ-123' },
            body: { type: 'string', description: 'Comment text' },
          },
          required: ['issueKey', 'body'],
        },
      },
    ],
  }));

  // ── call_tool ─────────────────────────────────────────────────────────────

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const { name, arguments: rawArgs } = req.params;
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const config = getConfig();

    try {
      if (name === 'search_issues') {
        const parsed = SearchIssuesSchema.parse(args);
        const fieldsParam = parsed.fields?.join(',') ?? 'summary,status,assignee,priority,issuetype,labels,created,updated';

        const data = await jiraFetch<JiraSearchResponse>(
          `/search?jql=${encodeURIComponent(parsed.jql)}&maxResults=${parsed.maxResults}&fields=${fieldsParam}`,
          config
        );

        const simplified = data.issues.map((issue) => ({
          key: issue.key,
          summary: issue.fields.summary,
          status: issue.fields.status.name,
          type: issue.fields.issuetype.name,
          assignee: issue.fields.assignee?.displayName ?? null,
          priority: issue.fields.priority?.name ?? null,
          labels: issue.fields.labels,
        }));

        log.info('call_tool/search_issues', { jql: parsed.jql, resultCount: data.total });
        return textResult(JSON.stringify({ total: data.total, issues: simplified }, null, 2));

      } else if (name === 'create_issue') {
        requireConfirmation(args, 'create_issue');
        const parsed = CreateIssueSchema.parse(args);

        const body = {
          fields: {
            project: { key: parsed.projectKey },
            summary: parsed.summary,
            issuetype: { name: parsed.issueType },
            ...(parsed.description ? {
              description: {
                type: 'doc',
                version: 1,
                content: [{ type: 'paragraph', content: [{ type: 'text', text: parsed.description }] }],
              },
            } : {}),
            ...(parsed.labels ? { labels: parsed.labels } : {}),
            ...(parsed.assigneeAccountId ? { assignee: { id: parsed.assigneeAccountId } } : {}),
          },
        };

        const created = await jiraFetch<{ id: string; key: string; self: string }>(
          '/issue',
          config,
          { method: 'POST', body: JSON.stringify(body) }
        );

        log.info('call_tool/create_issue', { key: created.key, reason: parsed.reason });
        return textResult(JSON.stringify(created, null, 2));

      } else if (name === 'add_comment') {
        const parsed = AddCommentSchema.parse(args);
        const body = {
          body: {
            type: 'doc',
            version: 1,
            content: [{ type: 'paragraph', content: [{ type: 'text', text: parsed.body }] }],
          },
        };

        await jiraFetch(
          `/issue/${parsed.issueKey}/comment`,
          config,
          { method: 'POST', body: JSON.stringify(body) }
        );

        log.info('call_tool/add_comment', { issueKey: parsed.issueKey });
        return textResult(`Comment added to ${parsed.issueKey}`);

      } else if (name === 'delete_issue') {
        requireConfirmation(args, 'delete_issue');
        log.warn('call_tool/delete_issue requested with confirm:true — still blocked for safety', {});
        return errorResult(
          'delete_issue is blocked even with confirmation. Use the Jira web UI for destructive operations.'
        );
      }

      return errorResult(`Unknown tool: ${name}`);
    } catch (err) {
      log.error('call_tool error', { tool: name, error: String(err) });
      return errorResult(String(err));
    }
  });

  return server;
}

// ─── Standalone entry point ───────────────────────────────────────────────────

if (process.argv[1]?.endsWith('jira.ts') || process.argv[1]?.endsWith('jira.js')) {
  const server = createJiraServer();
  const transport = new StdioServerTransport();
  server.connect(transport).then(() => {
    log.info('Jira MCP server started (stdio transport)');
  }).catch((err: unknown) => {
    log.error('Failed to start Jira MCP server', { error: String(err) });
    process.exit(1);
  });
}
