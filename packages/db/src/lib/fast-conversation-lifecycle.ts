import { eq, sql } from 'drizzle-orm';

import { db, type DatabaseOrTransaction } from '../db';
import { fastAgentConversations, sessions } from '../schema';

export const WEBHOOK_SESSION_STOPPED_ERROR =
  'This webhook session was stopped or archived. Delete it or use a different correlation key to start a new session.';

/** Same lock as shared conversation mutations, held through inbox insertion. */
export async function assertFastConversationAcceptsWebhook(
  tx: DatabaseOrTransaction,
  conversationId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`fast-agent-conversation:${conversationId}`}, 0))`,
  );
  const [record] = await tx
    .select({
      stoppedAt: fastAgentConversations.webhookStoppedAt,
      archivedAt: sessions.archivedAt,
    })
    .from(fastAgentConversations)
    .innerJoin(
      sessions,
      eq(sessions.fastConversationId, fastAgentConversations.id),
    )
    .where(eq(fastAgentConversations.id, conversationId));
  if (!record || record.stoppedAt || record.archivedAt)
    throw new Error(WEBHOOK_SESSION_STOPPED_ERROR);
}

/** Explicit UI stops persistently fence future automatic webhook turns. */
export async function stopFastConversationWebhooks(
  conversationId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`fast-agent-conversation:${conversationId}`}, 0))`,
    );
    await tx
      .update(fastAgentConversations)
      .set({ webhookStoppedAt: new Date() })
      .where(eq(fastAgentConversations.id, conversationId));
  });
}
/** Acquire before session row locks when deleting a logically bound conversation. */
export async function lockFastConversationLogicalIdentity(
  tx: DatabaseOrTransaction,
  conversationId: string,
): Promise<void> {
  const record = await tx.query.fastAgentConversations.findFirst({
    where: eq(fastAgentConversations.id, conversationId),
    columns: { logicalIdentity: true },
  });
  if (record?.logicalIdentity)
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`fast-agent-logical-identity:${record.logicalIdentity}`}, 0))`,
    );
}
