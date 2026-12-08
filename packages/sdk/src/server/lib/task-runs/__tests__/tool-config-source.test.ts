import { TaskPayloadKind } from '@roomote/types';

const { findFirst, findEvents } = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findEvents: vi.fn(),
}));

vi.mock('@roomote/db/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@roomote/db/server')>();
  return {
    ...actual,
    db: {
      query: { taskRuns: { findFirst } },
      select: () => ({ from: () => ({ where: findEvents }) }),
    },
  };
});

import { findToolConfigSourceRun } from '../tool-config-source';

describe('findToolConfigSourceRun', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves the original run and durable on-demand guards', async () => {
    findFirst
      .mockResolvedValueOnce({
        id: 42,
        taskId: 'task-1',
        payloadKind: TaskPayloadKind.SnapshotResume,
        sourceRunId: 41,
        payload: { sourceRunId: 41 },
      })
      .mockResolvedValueOnce({
        id: 41,
        taskId: 'task-1',
        payloadKind: TaskPayloadKind.StandardTask,
        sourceRunId: null,
        payload: { repo: 'acme/api' },
      });
    findEvents.mockResolvedValue([
      { details: { repositoryFullName: 'acme/web' } },
    ]);

    await expect(findToolConfigSourceRun(42)).resolves.toEqual({
      taskRunType: TaskPayloadKind.StandardTask,
      payload: { repo: 'acme/api' },
      guardedRepositoryNames: ['acme/web'],
    });
    expect(findEvents).toHaveBeenCalledTimes(1);
  });

  it('rejects a source run belonging to another task', async () => {
    findFirst
      .mockResolvedValueOnce({
        id: 42,
        taskId: 'task-1',
        payloadKind: TaskPayloadKind.SnapshotResume,
        sourceRunId: 41,
        payload: { sourceRunId: 41 },
      })
      .mockResolvedValueOnce({
        id: 41,
        taskId: 'task-2',
        payloadKind: TaskPayloadKind.StandardTask,
        payload: { repo: 'acme/api' },
      });

    await expect(findToolConfigSourceRun(42)).rejects.toThrow(
      'Snapshot source run is unavailable',
    );
    expect(findEvents).not.toHaveBeenCalled();
  });
});
