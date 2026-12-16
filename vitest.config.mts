import { defineConfig } from 'vitest/config';
// logLevel 'error': n8n-workflow ships sourcemaps without sources, which Vite reports noisily.
export default defineConfig({ logLevel: 'error', test: { include: ['test/**/*.test.ts'], testTimeout: 15000 } });
