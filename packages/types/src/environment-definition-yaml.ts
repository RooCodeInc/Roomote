import YAML from 'yaml';

import {
  type EnvironmentConfig,
  COMMAND_DEFAULT_TIMEOUT,
  environmentConfigSchema,
} from './environment-config';
import { getUnresolvedEnvironmentRecipeError } from './environment-recipe';

/**
 * Converts an EnvironmentConfig object to a well-formatted YAML string.
 */
export function configToYaml(config: EnvironmentConfig): string {
  // Create a clean object for YAML output, omitting undefined/empty values.
  const cleanConfig: Record<string, unknown> = {
    name: config.name,
  };

  if (config.description) {
    cleanConfig.description = config.description;
  }

  if (config.initialUrl) {
    cleanConfig.initialUrl = config.initialUrl;
  }

  if (config.agentInstructions) {
    cleanConfig.agentInstructions = config.agentInstructions;
  }

  if (config.tool_versions && Object.keys(config.tool_versions).length > 0) {
    cleanConfig.tool_versions = config.tool_versions;
  }

  if (config.repositories.length > 0) {
    cleanConfig.repositories = config.repositories.map((repo) => {
      const cleanRepo: Record<string, unknown> = {
        repository: repo.repository,
      };

      if (repo.branch) {
        cleanRepo.branch = repo.branch;
      }

      if (repo.tool_versions && Object.keys(repo.tool_versions).length > 0) {
        cleanRepo.tool_versions = repo.tool_versions;
      }

      if (repo.commands && repo.commands.length > 0) {
        cleanRepo.commands = repo.commands.map((cmd) => {
          const cleanCmd: Record<string, unknown> = {
            name: cmd.name,
            run: cmd.run,
          };

          if (cmd.env && Object.keys(cmd.env).length > 0) {
            cleanCmd.env = cmd.env;
          }

          if (cmd.working_dir) {
            cleanCmd.working_dir = cmd.working_dir;
          }

          if (cmd.cwd) {
            cleanCmd.cwd = cmd.cwd;
          }

          if (cmd.timeout && cmd.timeout !== COMMAND_DEFAULT_TIMEOUT) {
            cleanCmd.timeout = cmd.timeout;
          }

          if (cmd.retries) {
            cleanCmd.retries = cmd.retries;
          }

          if (cmd.continue_on_error) {
            cleanCmd.continue_on_error = cmd.continue_on_error;
          }

          if (cmd.detached) {
            cleanCmd.detached = cmd.detached;
          }

          if (cmd.logfile) {
            cleanCmd.logfile = cmd.logfile;
          }

          return cleanCmd;
        });
      }

      return cleanRepo;
    });
  }

  if (config.docker_projects && config.docker_projects.length > 0) {
    cleanConfig.docker_projects = config.docker_projects;
  }

  if (config.environment_recipe) {
    // The resolved portion of a recipe is system-managed: it is serialized
    // verbatim so a direct admin YAML edit invalidates verification like any
    // other runtime-affecting change.
    cleanConfig.environment_recipe = config.environment_recipe;
  }

  if (config.services && config.services.length > 0) {
    cleanConfig.services = config.services;
  }

  if (config.oidc) {
    cleanConfig.oidc = config.oidc;
  }

  if (config.ports && config.ports.length > 0) {
    cleanConfig.ports = config.ports;
  }

  if (config.skills && Object.keys(config.skills).length > 0) {
    cleanConfig.skills = config.skills;
  }

  if (config.manualSkills && config.manualSkills.length > 0) {
    cleanConfig.manualSkills = config.manualSkills;
  }

  if (config.mcpServers && Object.keys(config.mcpServers).length > 0) {
    cleanConfig.mcpServers = config.mcpServers;
  }

  if (config.env && Object.keys(config.env).length > 0) {
    cleanConfig.env = config.env;
  }

  if (config.auth_bypass_header !== undefined) {
    cleanConfig.auth_bypass_header = config.auth_bypass_header;
  }

  if (config.auth_bypass_header_name !== undefined) {
    cleanConfig.auth_bypass_header_name = config.auth_bypass_header_name;
  }

  return YAML.stringify(cleanConfig, { indent: 2, lineWidth: 0 });
}

export type EnvironmentDefinitionFormat = 'auto' | 'json' | 'yaml';

function stripCodeFence(value: string): string {
  const trimmed = value.trim();
  const codeFence = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/;
  const match = codeFence.exec(trimmed);
  return match?.[1] ?? trimmed;
}

function parseDefinitionString(
  input: string,
  format: EnvironmentDefinitionFormat,
): Record<string, unknown> {
  const raw = stripCodeFence(input);
  if (!raw.trim()) {
    throw new Error('definition string cannot be empty');
  }

  const parseJson = (): Record<string, unknown> => {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON definition must be an object');
    }
    return parsed as Record<string, unknown>;
  };

  const parseYaml = (): Record<string, unknown> => {
    const parsed = YAML.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('YAML definition must be an object');
    }
    return parsed as Record<string, unknown>;
  };

  if (format === 'json') {
    return parseJson();
  }

  if (format === 'yaml') {
    return parseYaml();
  }

  try {
    return parseJson();
  } catch {
    return parseYaml();
  }
}

function normalizeDefinition(
  definition: unknown,
  format: EnvironmentDefinitionFormat,
): Record<string, unknown> {
  if (typeof definition === 'string') {
    return parseDefinitionString(definition, format);
  }

  if (
    !definition ||
    typeof definition !== 'object' ||
    Array.isArray(definition)
  ) {
    throw new Error('definition must be an object or YAML/JSON string');
  }

  return definition as Record<string, unknown>;
}

function applyOverrides(
  config: EnvironmentConfig,
  params: { name?: string; description?: string },
): EnvironmentConfig {
  const name = params.name?.trim();
  const hasDescription = params.description !== undefined;

  if (!name && !hasDescription) {
    return config;
  }

  return {
    ...config,
    ...(name ? { name } : {}),
    ...(hasDescription ? { description: params.description } : {}),
  };
}

export function parseEnvironmentDefinition(params: {
  definition: unknown;
  format?: EnvironmentDefinitionFormat;
  name?: string;
  description?: string;
}): EnvironmentConfig {
  const normalized = normalizeDefinition(
    params.definition,
    params.format ?? 'auto',
  );
  const parsedConfig = environmentConfigSchema.safeParse(normalized);
  if (!parsedConfig.success) {
    throw new Error(
      `Invalid environment configuration: ${parsedConfig.error.issues.map((issue) => issue.message).join(', ')}`,
    );
  }
  const unresolvedRecipeError = getUnresolvedEnvironmentRecipeError(
    parsedConfig.data,
  );
  if (unresolvedRecipeError) {
    throw new Error(unresolvedRecipeError);
  }
  return applyOverrides(parsedConfig.data, params);
}

export function buildEnvironmentDefinitionSummary(config: EnvironmentConfig): {
  summary: {
    name: string;
    repositories: number;
    setupCommands: number;
    dockerProjects: number;
    environmentRecipe: string | null;
    maximumConfiguredSetupMinutes: number;
  };
} {
  const setupCommands = config.repositories.flatMap(
    (repository) => repository.commands ?? [],
  );
  const configuredSeconds =
    setupCommands.reduce((total, command) => total + command.timeout, 0) +
    (config.docker_projects ?? []).reduce(
      (total, project) => total + (project.startup_timeout_seconds ?? 600),
      0,
    ) +
    (config.environment_recipe ? 5_400 : 0);
  return {
    summary: {
      name: config.name,
      repositories: config.repositories.length,
      setupCommands: setupCommands.length,
      dockerProjects: config.docker_projects?.length ?? 0,
      environmentRecipe: config.environment_recipe?.type ?? null,
      maximumConfiguredSetupMinutes: Math.ceil(configuredSeconds / 60),
    },
  };
}

export const ENVIRONMENT_DEFINITION_CREATE_IMPACT =
  'Creates an unverified reusable environment. A fresh task must build and verify it before it is ready for analysis.';
export const ENVIRONMENT_DEFINITION_UPDATE_IMPACT =
  'Running tasks keep their current workspace. New tasks use this definition; runtime-affecting changes clear verification and rebuild the cached baseline.';
