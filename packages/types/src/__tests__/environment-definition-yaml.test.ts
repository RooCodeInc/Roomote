import { environmentConfigSchema } from '../environment-config';
import {
  configToYaml,
  parseEnvironmentDefinition,
} from '../environment-definition-yaml';

function roundTrip(config: unknown) {
  const parsed = environmentConfigSchema.parse(config);

  return {
    parsed,
    restored: parseEnvironmentDefinition({ definition: configToYaml(parsed) }),
  };
}

describe('configToYaml', () => {
  it('keeps command retries', () => {
    const { parsed, restored } = roundTrip({
      name: 'Web app',
      repositories: [
        {
          repository: 'acme/web',
          commands: [
            { name: 'Install', run: 'pnpm install', retries: 3 },
            { name: 'Build', run: 'pnpm build' },
          ],
        },
      ],
    });

    const yaml = configToYaml(parsed);

    expect(yaml).toContain('retries: 3');
    expect(yaml.match(/retries:/g)).toHaveLength(1);
    expect(restored.repositories[0]?.commands?.[0]?.retries).toBe(3);
    expect(restored.repositories[0]?.commands?.[1]?.retries).toBeUndefined();
  });

  // A definition is edited by serializing it, changing the text, and parsing
  // it again, in the Settings editor and through Roomote MCP. Any field the
  // serializer leaves out is silently removed by that edit.
  it('round-trips every field a definition can set', () => {
    const { parsed, restored } = roundTrip({
      name: 'Web app',
      description: 'Main web application',
      agentInstructions: 'Use pnpm.',
      tool_versions: { node: '22' },
      env: { NODE_ENV: 'development' },
      repositories: [
        {
          repository: 'acme/web',
          branch: 'main',
          tool_versions: { pnpm: '10' },
          commands: [
            {
              name: 'Install',
              run: 'pnpm install',
              env: { CI: 'true' },
              working_dir: 'apps/web',
              timeout: 900,
              retries: 2,
              continue_on_error: true,
            },
            {
              name: 'Start',
              run: 'pnpm dev',
              detached: true,
              logfile: '/tmp/web.log',
            },
          ],
        },
      ],
      docker_projects: [
        {
          type: 'dockerfile',
          name: 'api',
          repository: 'acme/web',
          env: { LOG_LEVEL: 'debug' },
          build_args: { TARGET: 'dev' },
        },
      ],
      services: ['postgres16'],
      ports: [{ name: 'WEB', port: 3000 }],
      mcpServers: {
        tracker: {
          url: 'https://mcp.example.com/mcp',
          headers: { 'X-Team': 'web' },
        },
      },
      auth_bypass_header: true,
      auth_bypass_header_name: 'x-preview-bypass',
    });

    expect(restored).toEqual(parsed);
  });
});
