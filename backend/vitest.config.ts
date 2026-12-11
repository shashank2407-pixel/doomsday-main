import { defineConfig } from 'vitest/config';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(__filename);

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['../tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
  resolve: {
    alias: {
      '@backend': path.resolve(__dirname, 'src'),
      supertest: require.resolve('supertest'),
      sharp: require.resolve('sharp'),
      '@electric-sql/pglite': require.resolve('@electric-sql/pglite'),
    },
  },
});
