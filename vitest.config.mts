import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';

const TEST_MONGODB_URI = 'mongodb://localhost:27017/zoomment_test_node';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/globalSetup.ts'],
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false,
    testTimeout: 15000,
    hookTimeout: 30000,
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: TEST_MONGODB_URI,
      JWT_SECRET: 'test-jwt-secret-0123456789-abcdefghijklmnop',
      TRUST_PROXY: '1',
      BRAND_NAME: 'Zoomment',
      DASHBOARD_URL: 'http://localhost:3001'
    }
  }
});
