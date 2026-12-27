// Writes the discovery relay test's firewall configs (scripts/test-discovery.sh). Not part of `npm test`.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/discovery/plan.test.ts'], environment: 'node' },
});
