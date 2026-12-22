import type {
  EnvironmentConfig,
  EnvironmentMcpServerConfig,
} from './environment-config';

/**
 * Stand-in for a stored value that is not returned to API or MCP clients.
 *
 * Reads of an environment definition replace every value that can hold a
 * credential with this placeholder. A later update that sends the placeholder
 * back at the same location keeps the stored value, so a client can edit a
 * definition without ever receiving what it holds.
 *
 * Deliberately contains no `$`, no `{env:` and no braces, so neither MCP
 * substitution engine can read it as an environment variable reference.
 */
export const ENVIRONMENT_STORED_VALUE_PLACEHOLDER = '__KEEP_STORED_VALUE__';

const ALLOWED_LOCATIONS =
  'values under env, build_args, MCP server headers or env, and auth_bypass_header';

type StoredValueLocation = {
  /** Identity used to find the same value in another version of the config. */
  key: string;
  /** Human-readable location for error messages. */
  path: string;
};

type StoredValueMapper = (
  value: string,
  location: StoredValueLocation,
) => string;

function mapValues(
  values: Record<string, string> | undefined,
  identity: string[],
  path: string,
  map: StoredValueMapper,
): Record<string, string> | undefined {
  if (!values) {
    return values;
  }

  return Object.fromEntries(
    Object.entries(values).map(([name, value]): [string, string] => [
      name,
      map(value, {
        key: JSON.stringify([...identity, name]),
        path: `${path}.${name}`,
      }),
    ]),
  );
}

/**
 * Returns a copy of `config` with every value-bearing location passed through
 * `map`. This is the single definition of which locations are treated as
 * stored values, shared by redaction, restoration, and placement checks.
 *
 * List items are identified by name rather than position so a client can
 * reorder commands or projects without losing the values they hold.
 */
function mapStoredValues(
  config: EnvironmentConfig,
  map: StoredValueMapper,
): EnvironmentConfig {
  const next: EnvironmentConfig = { ...config };

  if (config.env) {
    next.env = mapValues(config.env, ['env'], 'env', map);
  }

  next.repositories = (config.repositories ?? []).map((repository) => {
    if (!repository.commands) {
      return repository;
    }

    return {
      ...repository,
      commands: repository.commands.map((command) =>
        command.env
          ? {
              ...command,
              env: mapValues(
                command.env,
                ['repositories', repository.repository, command.name, 'env'],
                `repositories.${repository.repository}.commands.${command.name}.env`,
                map,
              ),
            }
          : command,
      ),
    };
  });

  if (config.docker_projects) {
    next.docker_projects = config.docker_projects.map((project) => {
      const path = `docker_projects.${project.name}`;
      const env = mapValues(
        project.env,
        ['docker_projects', project.name, 'env'],
        `${path}.env`,
        map,
      );

      if (project.type === 'dockerfile') {
        const buildArgs = mapValues(
          project.build_args,
          ['docker_projects', project.name, 'build_args'],
          `${path}.build_args`,
          map,
        );

        return {
          ...project,
          ...(env ? { env } : {}),
          ...(buildArgs ? { build_args: buildArgs } : {}),
        };
      }

      return { ...project, ...(env ? { env } : {}) };
    });
  }

  if (config.mcpServers) {
    next.mcpServers = Object.fromEntries(
      Object.entries(config.mcpServers).map(
        ([name, server]): [string, EnvironmentMcpServerConfig] => {
          const path = `mcpServers.${name}`;

          if ('command' in server) {
            const env = mapValues(
              server.env,
              ['mcpServers', name, 'env'],
              `${path}.env`,
              map,
            );

            return [name, { ...server, ...(env ? { env } : {}) }];
          }

          const headers = mapValues(
            server.headers,
            ['mcpServers', name, 'headers'],
            `${path}.headers`,
            map,
          );

          return [name, { ...server, ...(headers ? { headers } : {}) }];
        },
      ),
    );
  }

  if (typeof config.auth_bypass_header === 'string') {
    next.auth_bypass_header = map(config.auth_bypass_header, {
      key: JSON.stringify(['auth_bypass_header']),
      path: 'auth_bypass_header',
    });
  }

  return next;
}

function collectPlaceholderPaths(
  value: unknown,
  path: string,
  found: string[],
): void {
  if (typeof value === 'string') {
    if (value.includes(ENVIRONMENT_STORED_VALUE_PLACEHOLDER)) {
      found.push(path);
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectPlaceholderPaths(item, `${path}[${index}]`, found),
    );
    return;
  }

  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;

      if (key.includes(ENVIRONMENT_STORED_VALUE_PLACEHOLDER)) {
        found.push(childPath);
      }

      collectPlaceholderPaths(child, childPath, found);
    }
  }
}

/**
 * Replace every stored value in a definition with the placeholder. Names and
 * structure are kept so a client can see what is configured and edit around
 * it.
 */
export function redactEnvironmentStoredValues(
  config: EnvironmentConfig,
): EnvironmentConfig {
  return mapStoredValues(config, () => ENVIRONMENT_STORED_VALUE_PLACEHOLDER);
}

/**
 * Validate where the placeholder appears in a submitted definition without
 * looking at any stored definition.
 *
 * With `allowKeptValues: false` (a new environment, which has nothing to
 * keep) every occurrence is an error. With `allowKeptValues: true` only a
 * placeholder outside a stored-value location, or mixed into a longer value,
 * is an error; whether each kept value actually exists is checked on save by
 * `restoreEnvironmentStoredValues`.
 */
export function getEnvironmentStoredValuePlaceholderErrors(
  config: EnvironmentConfig,
  options: { allowKeptValues: boolean },
): string[] {
  const errors: string[] = [];

  const outsideStoredValues = mapStoredValues(config, (value, location) => {
    if (value === ENVIRONMENT_STORED_VALUE_PLACEHOLDER) {
      if (!options.allowKeptValues) {
        errors.push(
          `${location.path} uses ${ENVIRONMENT_STORED_VALUE_PLACEHOLDER}, but a new environment has no stored value to keep. Set a value.`,
        );
      }
    } else if (value.includes(ENVIRONMENT_STORED_VALUE_PLACEHOLDER)) {
      errors.push(
        `${location.path} mixes ${ENVIRONMENT_STORED_VALUE_PLACEHOLDER} with other text. Use the placeholder alone to keep the stored value, or set a full value.`,
      );
    }

    return '';
  });

  const misplaced: string[] = [];
  collectPlaceholderPaths(outsideStoredValues, '', misplaced);

  for (const path of misplaced) {
    errors.push(
      `${path} contains ${ENVIRONMENT_STORED_VALUE_PLACEHOLDER}, which is only accepted as one of the ${ALLOWED_LOCATIONS}.`,
    );
  }

  return errors;
}

/**
 * Resolve the placeholders in a submitted definition against the stored one.
 *
 * A placeholder is replaced only by the stored value at the same location, so
 * it can never move a stored value somewhere a read would return it. Anything
 * that cannot be resolved exactly is reported instead of guessed.
 */
export function restoreEnvironmentStoredValues(
  submitted: EnvironmentConfig,
  stored: EnvironmentConfig,
): { ok: true; config: EnvironmentConfig } | { ok: false; errors: string[] } {
  const errors = getEnvironmentStoredValuePlaceholderErrors(submitted, {
    allowKeptValues: true,
  });

  const storedValues = new Map<string, string>();
  const ambiguous = new Set<string>();

  mapStoredValues(stored, (value, location) => {
    if (storedValues.has(location.key)) {
      ambiguous.add(location.key);
    }

    storedValues.set(location.key, value);
    return value;
  });

  const config = mapStoredValues(submitted, (value, location) => {
    if (value !== ENVIRONMENT_STORED_VALUE_PLACEHOLDER) {
      return value;
    }

    if (ambiguous.has(location.key)) {
      errors.push(
        `${location.path} matches more than one stored value. Set this value explicitly.`,
      );
      return value;
    }

    const storedValue = storedValues.get(location.key);

    if (storedValue === undefined) {
      errors.push(
        `${location.path} uses ${ENVIRONMENT_STORED_VALUE_PLACEHOLDER}, but the environment has no stored value there. Set a value.`,
      );
      return value;
    }

    return storedValue;
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
}
