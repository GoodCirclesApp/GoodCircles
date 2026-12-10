import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['server/src/tests/**/*.test.ts'],
    // These tests share ONE database, and a few of them truncate it to get a
    // clean slate. Run files one at a time: in parallel, one file's reset wipes
    // rows another is mid-way through using, which surfaced as a different
    // file failing on almost every run.
    fileParallelism: false,
  },
});
