const { appendHelpMock, envMock, redisSetMock } = vi.hoisted(() => ({
  appendHelpMock: vi.fn(async (message: string) => `${message} Custom help.`),
  envMock: { R_APP_URL: 'https://app.example.com' },
  redisSetMock: vi.fn(),
}));

vi.mock('@roomote/env', () => ({ Env: envMock }));
vi.mock('@roomote/redis', () => ({
  getRedis: () => ({ set: redisSetMock }),
}));
vi.mock('./account-link-help.js', () => ({
  appendAccountLinkHelpText: appendHelpMock,
}));

import {
  buildSourceControlAccountLinkRequiredMessage,
  claimSourceControlAccountLinkReply,
} from './source-control-account-linking';

describe('buildSourceControlAccountLinkRequiredMessage', () => {
  it('keeps provider copy and appends deployment help', async () => {
    await expect(
      buildSourceControlAccountLinkRequiredMessage('github'),
    ).resolves.toContain(
      '[Settings -> Linked Accounts](https://app.example.com/settings?service=github)',
    );
    await expect(
      buildSourceControlAccountLinkRequiredMessage('github'),
    ).resolves.toMatch(/mention me again\. Custom help\.$/);
  });

  it('keeps provider setup guidance before deployment help', async () => {
    await expect(
      buildSourceControlAccountLinkRequiredMessage('gitlab'),
    ).resolves.toMatch(
      /add the GitLab OAuth client credentials.*first\. Custom help\.$/,
    );
  });
});

describe('claimSourceControlAccountLinkReply', () => {
  beforeEach(() => {
    redisSetMock.mockReset();
  });

  it('claims one reply per provider and normalized sender for the window', async () => {
    redisSetMock.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);

    await expect(
      claimSourceControlAccountLinkReply('gitea', ' Mallory '),
    ).resolves.toBe(true);
    await expect(
      claimSourceControlAccountLinkReply('gitea', 'mallory'),
    ).resolves.toBe(false);

    expect(redisSetMock).toHaveBeenNthCalledWith(
      1,
      'source-control:account-link-reply:gitea:mallory',
      '1',
      'EX',
      7 * 24 * 60 * 60,
      'NX',
    );
    expect(redisSetMock.mock.calls[1]?.[0]).toBe(
      'source-control:account-link-reply:gitea:mallory',
    );
  });

  it('keys numeric GitHub sender ids', async () => {
    redisSetMock.mockResolvedValueOnce('OK');

    await claimSourceControlAccountLinkReply('github', 12345);

    expect(redisSetMock.mock.calls[0]?.[0]).toBe(
      'source-control:account-link-reply:github:12345',
    );
  });

  it('fails open without a sender or when Redis is unavailable', async () => {
    await expect(
      claimSourceControlAccountLinkReply('github', undefined),
    ).resolves.toBe(true);
    expect(redisSetMock).not.toHaveBeenCalled();

    redisSetMock.mockRejectedValueOnce(new Error('redis down'));
    await expect(claimSourceControlAccountLinkReply('github', 7)).resolves.toBe(
      true,
    );
  });
});
