import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import YAML from 'yaml';
import type { z } from 'zod';

import { ENVIRONMENT_STORED_VALUE_PLACEHOLDER as KEEP } from '@roomote/types';

import type { McpAuth } from './middleware';
import {
  MANAGE_ENVIRONMENTS_TOOL_NAME,
  registerRoomoteEnvironmentsTool,
} from './roomote-environments-tool';

const { requests, responses } = vi.hoisted(() => ({
  requests: [] as Array<{ method: string; path: string; body: unknown }>,
  responses: new Map<string, { status: number; body: unknown }>(),
}));

vi.mock('../environments', async () => {
  const { Hono: MockHono } = await import('hono');
  const router = new MockHono();
  router.all('*', async (c) => {
    const text = await c.req.text();
    const path = new URL(c.req.url).pathname;
    requests.push({
      method: c.req.method,
      path,
      body: text ? (JSON.parse(text) as unknown) : undefined,
    });
    const response = responses.get(`${c.req.method} ${path}`) ?? {
      status: 404,
      body: { error: 'not mocked' },
    };
    return c.json(response.body as object, response.status as 200);
  });
  return { environmentsRouter: router };
});

type ToolResult = {
  isError?: boolean;
  content: Array<{ type: 'text'; text: string }>;
};

type ToolConfig = {
  inputSchema: z.ZodTypeAny;
  annotations: { destructiveHint: boolean };
};

function registerToolWithConfig() {
  let handler: ((params: unknown) => Promise<ToolResult>) | undefined;
  let config: ToolConfig | undefined;
  const server = {
    registerTool: (
      name: string,
      toolConfig: ToolConfig,
      cb: (params: unknown) => Promise<ToolResult>,
    ) => {
      if (name === MANAGE_ENVIRONMENTS_TOOL_NAME) {
        handler = cb;
        config = toolConfig;
      }
    },
  } as unknown as McpServer;
  const auth: McpAuth = {
    userId: 'user-1',
    authContext: { userId: 'user-1', tokenType: 'auth', version: 1 },
  } as McpAuth;
  registerRoomoteEnvironmentsTool(server, auth);
  return {
    call: (params: unknown) => handler!(params),
    config: config!,
  };
}

function registerTool() {
  return registerToolWithConfig().call;
}

function payload(result: ToolResult): Record<string, unknown> {
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

const definition = `name: Web app
repositories:
  - repository: acme/web
    commands:
      - name: Install
        run: pnpm install
`;

describe('manage_environments MCP tool', () => {
  beforeEach(() => {
    requests.length = 0;
    responses.clear();
  });

  it('creates an environment from YAML through the environments API', async () => {
    responses.set('POST /environments', {
      status: 200,
      body: { success: true, environmentId: 'env-1', name: 'Web app' },
    });

    const result = await registerTool()({ action: 'create', definition });

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({ environmentId: 'env-1' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/environments',
      body: {
        config: {
          name: 'Web app',
          repositories: [
            {
              repository: 'acme/web',
              commands: [{ name: 'Install', run: 'pnpm install' }],
            },
          ],
        },
      },
    });
  });

  it('updates an existing environment by id', async () => {
    responses.set('PATCH /environments/env-1', {
      status: 200,
      body: { success: true, environmentId: 'env-1', name: 'Web app' },
    });

    const result = await registerTool()({
      action: 'update',
      environmentId: 'env-1',
      definition,
    });

    expect(result.isError).toBeUndefined();
    expect(requests[0]).toMatchObject({
      method: 'PATCH',
      path: '/environments/env-1',
    });
  });

  it('rejects an invalid definition before calling the API', async () => {
    const result = await registerTool()({
      action: 'create',
      definition: 'description: missing name and repositories\n',
    });

    expect(result.isError).toBe(true);
    expect(payload(result).error).toMatch(/Invalid environment configuration/);
    expect(requests).toHaveLength(0);
  });

  it('previews without saving', async () => {
    const result = await registerTool()({ action: 'preview', definition });

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({
      action: 'create',
      summary: { name: 'Web app', repositories: 1, setupCommands: 1 },
    });
    expect(requests).toHaveLength(0);
  });

  it('returns an environment as editable YAML', async () => {
    responses.set('GET /environments/env-1', {
      status: 200,
      body: {
        environment: {
          id: 'env-1',
          name: 'Web app',
          isVerified: true,
          verificationError: null,
          config: YAML.parse(definition) as unknown,
        },
      },
    });

    const result = await registerTool()({
      action: 'get',
      environmentId: 'env-1',
    });

    const body = payload(result);
    expect(body.environmentId).toBe('env-1');
    expect(YAML.parse(body.definition as string)).toMatchObject({
      name: 'Web app',
      repositories: [{ repository: 'acme/web' }],
    });
  });

  it('passes API authorization failures through as tool errors', async () => {
    responses.set('POST /environments', {
      status: 403,
      body: {
        error: 'Admin access is required to create or update environments.',
      },
    });

    const result = await registerTool()({ action: 'create', definition });

    expect(result.isError).toBe(true);
    expect(payload(result)).toMatchObject({ status: 403 });
  });

  it('requires environmentId for update', async () => {
    const result = await registerTool()({ action: 'update', definition });

    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('explains hidden stored values when a definition contains them', async () => {
    responses.set('GET /environments/env-1', {
      status: 200,
      body: {
        environment: {
          id: 'env-1',
          name: 'Web app',
          isVerified: true,
          verificationError: null,
          config: {
            ...(YAML.parse(definition) as object),
            env: { API_KEY: KEEP },
          },
        },
      },
    });

    const body = payload(
      await registerTool()({ action: 'get', environmentId: 'env-1' }),
    );

    expect(YAML.parse(body.definition as string)).toMatchObject({
      env: { API_KEY: KEEP },
    });
    expect(body.storedValues).toContain(KEEP);
  });

  it('omits the stored-values note when nothing is hidden', async () => {
    responses.set('GET /environments/env-1', {
      status: 200,
      body: {
        environment: {
          id: 'env-1',
          name: 'Web app',
          isVerified: true,
          verificationError: null,
          config: YAML.parse(definition) as unknown,
        },
      },
    });

    const body = payload(
      await registerTool()({ action: 'get', environmentId: 'env-1' }),
    );

    expect(body.storedValues).toBeUndefined();
  });

  it('rejects a stored-value placeholder when previewing a new environment', async () => {
    const result = await registerTool()({
      action: 'preview',
      definition: `${definition}env:\n  API_KEY: ${KEEP}\n`,
    });

    expect(result.isError).toBe(true);
    expect(payload(result).error).toContain('env.API_KEY');
    expect(requests).toHaveLength(0);
  });

  it('accepts a kept stored value when previewing an update', async () => {
    const result = await registerTool()({
      action: 'preview',
      environmentId: 'env-1',
      definition: `${definition}env:\n  API_KEY: ${KEEP}\n`,
    });

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({ action: 'update' });
  });

  it('rejects a misplaced placeholder when previewing an update', async () => {
    const result = await registerTool()({
      action: 'preview',
      environmentId: 'env-1',
      definition: `${definition}agentInstructions: Print ${KEEP}\n`,
    });

    expect(result.isError).toBe(true);
    expect(payload(result).error).toContain('agentInstructions');
  });

  it('caps the definition length and marks the tool destructive', () => {
    const { config } = registerToolWithConfig();

    expect(
      config.inputSchema.safeParse({ action: 'preview', definition }).success,
    ).toBe(true);
    expect(
      config.inputSchema.safeParse({
        action: 'preview',
        definition: 'a'.repeat(200_001),
      }).success,
    ).toBe(false);
    expect(config.annotations.destructiveHint).toBe(true);
  });
});
