import type { Context } from 'hono';

import { and, db, environments, eq } from '@roomote/db/server';

import type { Variables } from '../../types';
import type { McpAuth } from '../mcp/middleware';
import { logHandlerError } from '../utils';
import {
  ENVIRONMENT_ADMIN_REQUIRED_ERROR,
  canAdministerEnvironments,
  resolveEnvironmentWriteUserId,
} from './createEnvironment';

/**
 * GET /api/mcp/environments/:id
 *
 * Returns one environment's full definition so an admin's agent can read the
 * current config before editing it. Admin-only, like create and update,
 * because the definition can carry environment-scoped values.
 */
export async function getEnvironment(
  c: Context<{ Variables: Variables & { mcpAuth: McpAuth } }>,
): Promise<Response> {
  const auth = c.get('mcpAuth');
  const userId = await resolveEnvironmentWriteUserId(auth);

  if (!userId || !(await canAdministerEnvironments(userId))) {
    return c.json({ error: ENVIRONMENT_ADMIN_REQUIRED_ERROR }, 403);
  }

  const id = c.req.param('id');

  if (!id) {
    return c.json({ error: 'Environment id is required' }, 400);
  }

  try {
    const environment = await db.query.environments.findFirst({
      where: and(eq(environments.id, id), eq(environments.isEval, false)),
      columns: {
        id: true,
        name: true,
        description: true,
        config: true,
        isVerified: true,
        verificationError: true,
      },
    });

    if (!environment) {
      return c.json({ error: 'Environment not found' }, 404);
    }

    return c.json({ environment });
  } catch (error) {
    logHandlerError('getEnvironment', error);
    return c.json(
      {
        error:
          error instanceof Error ? error.message : 'Failed to get environment',
      },
      500,
    );
  }
}
