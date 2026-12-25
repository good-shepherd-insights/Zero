import { defineConfig } from 'vite';

export default defineConfig({
  test: {
    testTimeout: 120000,
    hookTimeout: 120000,
    teardownTimeout: 120000,
    // Dates (Postgres now(), toISOString days) must agree on every machine and at any hour.
    env: { TZ: 'UTC' },
  },
});
