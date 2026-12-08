import { and, db, eq, taskRunEvents, taskRuns } from '@roomote/db/server';
import { TaskPayloadKind } from '@roomote/types';

const GUARD_EVENT_MESSAGE = 'guard_repository_tool_config';

/** Resolve a resume's source and append-only checkout guards on the server. */
export async function findToolConfigSourceRun(runId: number) {
  const currentRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
  });
  if (!currentRun) throw new Error('Task run not found for tool config policy');

  let run: typeof currentRun = currentRun;
  const taskId = currentRun.taskId;
  const seen = new Set<number>([currentRun.id]);
  const guardedRepositoryNames = new Set<string>();
  while (run.payloadKind === TaskPayloadKind.SnapshotResume) {
    const sourceRunId: unknown =
      run.sourceRunId ?? (run.payload as Record<string, unknown>).sourceRunId;
    if (typeof sourceRunId !== 'number' || seen.has(sourceRunId)) {
      throw new Error(
        'Cannot determine snapshot source for tool config policy',
      );
    }
    seen.add(sourceRunId);
    const sourceRun: typeof currentRun | undefined =
      await db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, sourceRunId),
      });
    if (!sourceRun || sourceRun.taskId !== taskId) {
      throw new Error(
        'Snapshot source run is unavailable for tool config policy',
      );
    }
    const events = await db
      .select({ details: taskRunEvents.details })
      .from(taskRunEvents)
      .where(
        and(
          eq(taskRunEvents.runId, sourceRunId),
          eq(taskRunEvents.source, 'worker_runtime'),
          eq(taskRunEvents.eventType, 'decision'),
          eq(taskRunEvents.message, GUARD_EVENT_MESSAGE),
        ),
      );
    for (const event of events) {
      const repository = event.details?.repositoryFullName;
      if (typeof repository === 'string')
        guardedRepositoryNames.add(repository);
    }
    run = sourceRun;
  }

  return {
    taskRunType: run.payloadKind,
    payload: run.payload,
    guardedRepositoryNames: [...guardedRepositoryNames],
  };
}
