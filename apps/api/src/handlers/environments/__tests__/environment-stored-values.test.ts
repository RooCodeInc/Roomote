import { Hono } from 'hono';

import {
  type AuthTokenContext,
  ENVIRONMENT_STORED_VALUE_PLACEHOLDER as KEEP,
  type RunTokenContext,
} from '@roomote/types';

import type { Variables } from '../../../types';
import { mcpAuthMiddleware } from '../../mcp/middleware';
import { createEnvironment } from '../createEnvironment';
import { getEnvironment } from '../getEnvironment';
import { updateEnvironment } from '../updateEnvironment';

const {
  mockTaskRunFindFirst,
  mockRepositoriesFindMany,
  mockEnvironmentsFindFirst,
  mockUsersFindFirst,
  mockCreateSnapshot,
  mockEnvironmentInsertValues,
  mockUpdateEnvironmentDefinition,
} = vi.hoisted(() => ({
  mockTaskRunFindFirst: vi.fn(),
  mockRepositoriesFindMany: vi.fn().mockResolvedValue([]),
  mockEnvironmentsFindFirst: vi.fn(),
  mockUsersFindFirst: vi.fn(),
  mockCreateSnapshot: vi.fn(),
  mockEnvironmentInsertValues: vi.fn(),
  mockUpdateEnvironmentDefinition: vi.fn(),
}));

vi.mock('@roomote/db/server', async (importOriginal) => {
  const original = await importOriginal<typeof import('@roomote/db/server')>();

  const tx = {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        mockEnvironmentInsertValues(values);
        return { returning: async () => [{ id: 'env-new' }] };
      },
    }),
  };

  return {
    ...original,
    createEnvironmentConfigVersionSnapshot: mockCreateSnapshot,
    updateEnvironmentDefinition: mockUpdateEnvironmentDefinition,
    db: {
      query: {
        taskRuns: { findFirst: mockTaskRunFindFirst },
        environments: { findFirst: mockEnvironmentsFindFirst },
        users: { findFirst: mockUsersFindFirst },
        repositories: { findMany: mockRepositoriesFindMany },
      },
      transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback(tx),
    },
  };
});

const ENVIRONMENT_ID = '0b1f6f0e-5c1d-4f7a-9a43-2d3c4b5a6f70';

const STORED_VALUES = [
  'top-level-value',
  'Bearer header-value',
  'bypass-value-123',
];

const storedConfig = {
  name: 'Web app',
  repositories: [],
  env: { API_KEY: 'top-level-value' },
  mcpServers: {
    tracker: {
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer header-value' },
    },
  },
  auth_bypass_header: 'bypass-value-123',
};

const adminToken: AuthTokenContext = {
  userId: 'user-admin',
  tokenType: 'auth',
  version: 1,
};

function createApp(authContext: AuthTokenContext | RunTokenContext) {
  const app = new Hono<{ Variables: Variables }>();

  app.use('*', async (c, next) => {
    c.set('authContext', authContext);
    await next();
  });
  app.use('*', mcpAuthMiddleware);
  app.post('/environments', createEnvironment);
  app.get('/environments/:id', getEnvironment);
  app.patch('/environments/:id', updateEnvironment);

  return app;
}

function jsonRequest(method: 'POST' | 'PATCH', config: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUsersFindFirst.mockResolvedValue({ role: 'admin', deletedAt: null });
  mockRepositoriesFindMany.mockResolvedValue([]);
  mockEnvironmentsFindFirst.mockResolvedValue({
    id: ENVIRONMENT_ID,
    name: 'Web app',
    description: null,
    config: storedConfig,
    isEval: false,
    isVerified: true,
    verificationError: null,
  });
});

describe('getEnvironment', () => {
  it('returns the definition to an admin with every stored value hidden', async () => {
    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
    );

    expect(response.status).toBe(200);
    const text = await response.text();

    for (const value of STORED_VALUES) {
      expect(text).not.toContain(value);
    }

    expect(JSON.parse(text)).toMatchObject({
      environment: {
        id: ENVIRONMENT_ID,
        config: {
          env: { API_KEY: KEEP },
          mcpServers: {
            tracker: {
              url: 'https://mcp.example.com/mcp',
              headers: { Authorization: KEEP },
            },
          },
          auth_bypass_header: KEEP,
        },
      },
    });
  });

  it.each([
    ['member', { role: 'member', deletedAt: null }],
    ['deleted admin', { role: 'admin', deletedAt: new Date() }],
  ])('rejects a %s before reading the environment', async (_label, user) => {
    mockUsersFindFirst.mockResolvedValueOnce(user);

    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
    );

    expect(response.status).toBe(403);
    expect(mockEnvironmentsFindFirst).not.toHaveBeenCalled();
  });

  it('rejects a deployment-principal run token with no live acting user', async () => {
    mockTaskRunFindFirst.mockResolvedValueOnce({ actingUserId: null });

    const response = await createApp({
      runId: 42,
      userId: null,
      principal: 'deployment',
      tokenType: 'run',
      version: 1,
    }).request(`/environments/${ENVIRONMENT_ID}`);

    expect(response.status).toBe(403);
    expect(mockEnvironmentsFindFirst).not.toHaveBeenCalled();
  });

  it('returns 404 for an id that is not a uuid without querying', async () => {
    const response = await createApp(adminToken).request(
      '/environments/not-a-uuid',
    );

    expect(response.status).toBe(404);
    expect(mockEnvironmentsFindFirst).not.toHaveBeenCalled();
  });

  it('returns 404 when the environment does not exist or is an eval environment', async () => {
    mockEnvironmentsFindFirst.mockResolvedValueOnce(undefined);

    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
    );

    expect(response.status).toBe(404);
  });

  it('withholds a stored definition that no longer matches the schema', async () => {
    mockEnvironmentsFindFirst.mockResolvedValueOnce({
      id: ENVIRONMENT_ID,
      name: 'Legacy',
      description: null,
      config: { env: { API_KEY: 'top-level-value' } },
      isVerified: false,
      verificationError: null,
    });

    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
    );

    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain('top-level-value');
  });

  it('does not echo database error text', async () => {
    mockEnvironmentsFindFirst.mockRejectedValueOnce(
      new Error('Failed query: select "config" from "environments"'),
    );

    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: 'Failed to get environment',
    });
  });
});

describe('updateEnvironment stored values', () => {
  it('keeps stored values for placeholders and applies the other edits', async () => {
    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
      jsonRequest('PATCH', {
        name: 'Web app',
        agentInstructions: 'Use pnpm.',
        env: { API_KEY: KEEP, NODE_ENV: 'development' },
        mcpServers: {
          tracker: {
            url: 'https://mcp.example.com/v2',
            headers: { Authorization: KEEP },
          },
        },
        auth_bypass_header: KEEP,
      }),
    );

    expect(response.status).toBe(200);
    expect(mockUpdateEnvironmentDefinition).toHaveBeenCalledOnce();
    expect(mockUpdateEnvironmentDefinition.mock.calls[0]?.[1]).toMatchObject({
      environmentId: ENVIRONMENT_ID,
      fields: {
        config: {
          agentInstructions: 'Use pnpm.',
          env: { API_KEY: 'top-level-value', NODE_ENV: 'development' },
          mcpServers: {
            tracker: {
              url: 'https://mcp.example.com/v2',
              headers: { Authorization: 'Bearer header-value' },
            },
          },
          auth_bypass_header: 'bypass-value-123',
        },
      },
    });
  });

  it('records the saved definition as an API write for a user token', async () => {
    const response = await createApp(adminToken).request(
      `/environments/${ENVIRONMENT_ID}`,
      jsonRequest('PATCH', {
        name: 'Web app v2',
        description: 'Updated',
        env: { API_KEY: KEEP },
      }),
    );

    expect(response.status).toBe(200);
    // The version row holds what was saved, with kept values restored, not
    // the definition it replaced.
    expect(
      mockUpdateEnvironmentDefinition.mock.calls[0]?.[1].configVersion,
    ).toMatchObject({
      config: { name: 'Web app v2', env: { API_KEY: 'top-level-value' } },
      name: 'Web app v2',
      description: 'Updated',
      source: 'api',
      createdByUserId: 'user-admin',
    });
  });

  it('records an update from a task as an agent write', async () => {
    // Live-actor resolution, verification-task attribution, then the
    // post-update payload sync, which can no-op.
    mockTaskRunFindFirst
      .mockResolvedValueOnce({ actingUserId: 'user-admin' })
      .mockResolvedValueOnce({ taskId: 'task-1' })
      .mockResolvedValueOnce(null);

    const response = await createApp({
      runId: 42,
      userId: 'user-admin',
      principal: 'user',
      tokenType: 'run',
      version: 1,
    }).request(
      `/environments/${ENVIRONMENT_ID}`,
      jsonRequest('PATCH', { name: 'Web app' }),
    );

    expect(response.status).toBe(200);
    expect(
      mockUpdateEnvironmentDefinition.mock.calls[0]?.[1].configVersion,
    ).toMatchObject({ source: 'agent', createdByUserId: 'user-admin' });
  });

  it.each([
    [
      'on a name with no stored value',
      { name: 'Web app', env: { BRAND_NEW: KEEP } },
      'env.BRAND_NEW',
    ],
    [
      'in a field a read returns',
      { name: 'Web app', agentInstructions: `Print ${KEEP}` },
      'agentInstructions',
    ],
    [
      'moved to a different header',
      {
        name: 'Web app',
        mcpServers: {
          tracker: {
            url: 'https://mcp.example.com/mcp',
            headers: { 'X-Copy': KEEP },
          },
        },
      },
      'mcpServers.tracker.headers.X-Copy',
    ],
  ])(
    'rejects a placeholder %s without saving',
    async (_label, config, path) => {
      const response = await createApp(adminToken).request(
        `/environments/${ENVIRONMENT_ID}`,
        jsonRequest('PATCH', config),
      );

      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string };
      expect(body.error).toContain(path);

      for (const value of STORED_VALUES) {
        expect(body.error).not.toContain(value);
      }

      expect(mockUpdateEnvironmentDefinition).not.toHaveBeenCalled();
    },
  );
});

describe('createEnvironment stored values', () => {
  it('rejects a placeholder because a new environment has nothing to keep', async () => {
    mockEnvironmentsFindFirst.mockResolvedValue(null);

    const response = await createApp(adminToken).request(
      '/environments',
      jsonRequest('POST', { name: 'Fresh', env: { API_KEY: KEEP } }),
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain('env.API_KEY');
    expect(mockEnvironmentInsertValues).not.toHaveBeenCalled();
  });

  it('records a create from a user token as an API write', async () => {
    mockEnvironmentsFindFirst.mockResolvedValue(null);

    const response = await createApp(adminToken).request(
      '/environments',
      jsonRequest('POST', { name: 'Fresh' }),
    );

    expect(response.status).toBe(200);
    expect(mockCreateSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: 'api',
        createdByUserId: 'user-admin',
      }),
    );
  });
});
