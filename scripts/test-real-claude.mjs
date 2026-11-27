#!/usr/bin/env node
// Cross-platform wrapper: run the opt-in test that drives the REAL `claude` binary against the local
// mock Anthropic API (no credentials, no token spend). Usage: npm run test:real-claude
import { spawnSync } from 'node:child_process';

const r = spawnSync(process.execPath, ['--no-warnings', '--test', '--test-name-pattern', 'REAL', 'test/runners.test.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, AGENT_HUB_TEST_REAL_CLAUDE: '1' },
});
process.exit(r.status ?? 1);
