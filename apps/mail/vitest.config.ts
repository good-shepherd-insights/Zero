import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  // The app's own "@/" imports (tsconfig paths), so modules that use messages can be tested.
  resolve: { alias: { '@': new URL('.', import.meta.url).pathname } },
  test: { environment: 'node', include: ['lib/**/*.test.ts', 'components/**/*.test.ts'] },
});
