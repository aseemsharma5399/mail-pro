import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Long-running soak and large-data tests: `npm run test:soak` (not part of `npm test`).
export default defineConfig({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  test: {
    environment: 'node',
    include: ['tests/soak/**/*.soak.ts'],
    testTimeout: 30 * 60_000,
    hookTimeout: 120_000
  }
})
