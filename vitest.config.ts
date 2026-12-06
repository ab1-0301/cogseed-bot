import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/backend/**/*.test.ts', 'test/scripts/**/*.test.ts'], isolate: false },
});
