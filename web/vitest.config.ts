import { defineConfig } from 'vitest/config';

// Unit tests for pure web logic (src/**/*.test.ts). Coverage is reported, not enforced:
// see .github/workflows/quality.yml and docs/agents.md.
export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/main.tsx', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'lcov', 'json-summary'],
      reportsDirectory: 'coverage',
      all: true,
    },
  },
});
