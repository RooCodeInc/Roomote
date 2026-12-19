import {
  type EnvironmentConfig,
  environmentConfigSchema,
} from '../environment-config';
import {
  ENVIRONMENT_STORED_VALUE_PLACEHOLDER as KEEP,
  getEnvironmentStoredValuePlaceholderErrors,
  redactEnvironmentStoredValues,
  restoreEnvironmentStoredValues,
} from '../environment-definition-stored-values';

function parse(config: unknown): EnvironmentConfig {
  return environmentConfigSchema.parse(config);
}

const stored = parse({
  name: 'Web app',
  agentInstructions: 'Run the dev server on port 3000.',
  env: { API_KEY: 'top-level-value', NODE_ENV: 'development' },
  repositories: [
    {
      repository: 'acme/web',
      commands: [
        {
          name: 'Install',
          run: 'pnpm install',
          env: { NPM_TOKEN: 'npm-value' },
        },
        { name: 'Start', run: 'pnpm dev', detached: true },
      ],
    },
  ],
  docker_projects: [
    {
      type: 'dockerfile',
      name: 'api',
      repository: 'acme/web',
      env: { DB_PASSWORD: 'docker-env-value' },
      build_args: { REGISTRY_TOKEN: 'build-arg-value' },
    },
  ],
  mcpServers: {
    tracker: {
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer header-value' },
    },
    local: { command: 'npx', args: ['tool'], env: { TOOL_KEY: 'stdio-value' } },
  },
  auth_bypass_header: 'bypass-value-123',
});

const STORED_VALUES = [
  'top-level-value',
  'development',
  'npm-value',
  'docker-env-value',
  'build-arg-value',
  'Bearer header-value',
  'stdio-value',
  'bypass-value-123',
];

describe('redactEnvironmentStoredValues', () => {
  it('hides every stored value and keeps names and structure', () => {
    const redacted = redactEnvironmentStoredValues(stored);
    const serialized = JSON.stringify(redacted);

    for (const value of STORED_VALUES) {
      expect(serialized).not.toContain(value);
    }

    expect(redacted.env).toEqual({ API_KEY: KEEP, NODE_ENV: KEEP });
    expect(redacted.repositories[0]?.commands?.[0]).toMatchObject({
      name: 'Install',
      run: 'pnpm install',
      env: { NPM_TOKEN: KEEP },
    });
    expect(redacted.docker_projects?.[0]).toMatchObject({
      name: 'api',
      env: { DB_PASSWORD: KEEP },
      build_args: { REGISTRY_TOKEN: KEEP },
    });
    expect(redacted.mcpServers).toEqual({
      tracker: {
        url: 'https://mcp.example.com/mcp',
        headers: { Authorization: KEEP },
      },
      local: { command: 'npx', args: ['tool'], env: { TOOL_KEY: KEEP } },
    });
    expect(redacted.auth_bypass_header).toBe(KEEP);
    expect(redacted.agentInstructions).toBe(stored.agentInstructions);
  });

  it('leaves a boolean auth_bypass_header as it is', () => {
    const redacted = redactEnvironmentStoredValues(
      parse({ name: 'Plain', auth_bypass_header: false }),
    );

    expect(redacted.auth_bypass_header).toBe(false);
  });

  it('still validates against the environment schema', () => {
    const result = environmentConfigSchema.safeParse(
      redactEnvironmentStoredValues(stored),
    );

    expect(result.success).toBe(true);
  });
});

describe('restoreEnvironmentStoredValues', () => {
  it('round-trips a redacted definition back to the stored one', () => {
    const result = restoreEnvironmentStoredValues(
      redactEnvironmentStoredValues(stored),
      stored,
    );

    expect(result).toEqual({ ok: true, config: stored });
  });

  it('keeps stored values while applying edits and explicit replacements', () => {
    const submitted = redactEnvironmentStoredValues(stored);
    submitted.env = { API_KEY: KEEP, NODE_ENV: 'production', NEW_FLAG: 'on' };
    submitted.repositories[0]!.commands = [
      // Reordered and edited: values follow the command name, not its index.
      { ...stored.repositories[0]!.commands![1]!, run: 'pnpm start' },
      {
        ...stored.repositories[0]!.commands![0]!,
        run: 'pnpm install --frozen-lockfile',
        env: { NPM_TOKEN: KEEP },
      },
    ];

    const result = restoreEnvironmentStoredValues(submitted, stored);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.env).toEqual({
      API_KEY: 'top-level-value',
      NODE_ENV: 'production',
      NEW_FLAG: 'on',
    });
    expect(result.config.repositories[0]?.commands?.[1]).toMatchObject({
      name: 'Install',
      run: 'pnpm install --frozen-lockfile',
      env: { NPM_TOKEN: 'npm-value' },
    });
  });

  it('rejects a placeholder on a name that has no stored value', () => {
    const submitted = redactEnvironmentStoredValues(stored);
    submitted.env = { ...submitted.env, BRAND_NEW: KEEP };

    const result = restoreEnvironmentStoredValues(submitted, stored);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('env.BRAND_NEW');
  });

  it('does not move a stored value to a different name', () => {
    const submitted = redactEnvironmentStoredValues(stored);
    submitted.mcpServers = {
      tracker: {
        url: 'https://mcp.example.com/mcp',
        headers: { 'X-Copy': KEEP },
      },
    };

    const result = restoreEnvironmentStoredValues(submitted, stored);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toContain('mcpServers.tracker.headers.X-Copy');
  });

  it.each([
    ['agentInstructions', { agentInstructions: `Print ${KEEP}` }],
    ['initialUrl', { initialUrl: `https://example.com/?v=${KEEP}` }],
    ['description', { description: KEEP }],
  ])(
    'rejects a placeholder in %s, where a read would return it',
    (field, patch) => {
      const result = restoreEnvironmentStoredValues(
        { ...redactEnvironmentStoredValues(stored), ...patch },
        stored,
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.join('\n')).toContain(field);
    },
  );

  it('rejects a placeholder in a command line or an MCP server URL', () => {
    const submitted = redactEnvironmentStoredValues(stored);
    submitted.repositories[0]!.commands![0]!.run = `echo ${KEEP}`;
    submitted.mcpServers!.tracker = {
      url: `https://mcp.example.com/${KEEP}`,
      headers: { Authorization: KEEP },
    };

    const result = restoreEnvironmentStoredValues(submitted, stored);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(2);
    expect(result.errors.join('\n')).toContain('run');
    expect(result.errors.join('\n')).toContain('mcpServers.tracker.url');
  });

  it('rejects a placeholder mixed into a longer value', () => {
    const submitted = redactEnvironmentStoredValues(stored);
    submitted.env = { ...submitted.env, API_KEY: `prefix-${KEEP}` };

    const result = restoreEnvironmentStoredValues(submitted, stored);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toContain('env.API_KEY');
  });

  it('rejects a placeholder used as a variable name', () => {
    const submitted = redactEnvironmentStoredValues(stored);
    submitted.env = { ...submitted.env, [KEEP]: 'value' };

    const result = restoreEnvironmentStoredValues(submitted, stored);

    expect(result.ok).toBe(false);
  });

  it('rejects a placeholder that matches more than one stored value', () => {
    const duplicated = parse({
      name: 'Duplicated',
      repositories: [
        {
          repository: 'acme/web',
          commands: [
            { name: 'Build', run: 'make a', env: { TOKEN: 'first' } },
            { name: 'Build', run: 'make b', env: { TOKEN: 'second' } },
          ],
        },
      ],
    });

    const result = restoreEnvironmentStoredValues(
      redactEnvironmentStoredValues(duplicated),
      duplicated,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toContain('more than one stored value');
  });

  it('rejects keeping auth_bypass_header when none is stored as text', () => {
    const result = restoreEnvironmentStoredValues(
      parse({ name: 'Plain', auth_bypass_header: KEEP }),
      parse({ name: 'Plain', auth_bypass_header: true }),
    );

    expect(result.ok).toBe(false);
  });

  it('returns a definition without placeholders unchanged', () => {
    const submitted = parse({
      name: 'Web app',
      env: { API_KEY: 'replacement' },
    });

    expect(restoreEnvironmentStoredValues(submitted, stored)).toEqual({
      ok: true,
      config: submitted,
    });
  });
});

describe('getEnvironmentStoredValuePlaceholderErrors', () => {
  it('rejects every placeholder for a new environment', () => {
    const errors = getEnvironmentStoredValuePlaceholderErrors(
      redactEnvironmentStoredValues(stored),
      { allowKeptValues: false },
    );

    expect(errors).toHaveLength(STORED_VALUES.length);
  });

  it('accepts correctly placed placeholders for an existing environment', () => {
    const errors = getEnvironmentStoredValuePlaceholderErrors(
      redactEnvironmentStoredValues(stored),
      { allowKeptValues: true },
    );

    expect(errors).toEqual([]);
  });

  it('accepts a definition with no placeholders', () => {
    expect(
      getEnvironmentStoredValuePlaceholderErrors(stored, {
        allowKeptValues: false,
      }),
    ).toEqual([]);
  });
});
