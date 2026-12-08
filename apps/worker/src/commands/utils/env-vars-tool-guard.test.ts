import { renderToolConfigShellGuard } from './env-vars';

it('updates the sourced shell guard without dropping other environment exports', () => {
  const original = [
    '#!/usr/bin/env bash',
    "export API_BASE='https://example.test'",
    "export MISE_IGNORED_CONFIG_PATHS='/old/repo'",
    "export MISE_AUTO_INSTALL='true'",
    "source '/home/test/.roomote/github-token.sh'",
    'unset __ROOMOTE_ENV_LOADED',
    '',
  ].join('\n');

  const updated = renderToolConfigShellGuard(original, {
    MISE_IGNORED_CONFIG_PATHS: '/sandbox/repos/acme/api',
    MISE_AUTO_INSTALL: 'false',
  });

  expect(updated).toContain("export API_BASE='https://example.test'");
  expect(updated).toContain("source '/home/test/.roomote/github-token.sh'");
  expect(updated).toContain(
    "export MISE_IGNORED_CONFIG_PATHS='/sandbox/repos/acme/api'",
  );
  expect(updated).toContain("export MISE_AUTO_INSTALL='false'");
  expect(updated).not.toContain('/old/repo');
  expect(updated).not.toContain("MISE_AUTO_INSTALL='true'");
  expect(updated.match(/export MISE_IGNORED_CONFIG_PATHS=/g)).toHaveLength(1);
});

it('appends the shell guard when the env file has no end marker', () => {
  const updated = renderToolConfigShellGuard(
    "export API_BASE='https://example.test'\n",
    {
      MISE_IGNORED_CONFIG_PATHS: '/sandbox/repos/acme/api',
      MISE_AUTO_INSTALL: 'false',
    },
  );

  expect(updated).toContain("export API_BASE='https://example.test'");
  expect(updated).toContain(
    "export MISE_IGNORED_CONFIG_PATHS='/sandbox/repos/acme/api'",
  );
  expect(updated).toContain("export MISE_AUTO_INSTALL='false'");
});
