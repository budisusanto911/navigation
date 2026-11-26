import { defineConfig } from 'vite';

const backend = process.env.NAV_BACKEND || 'http://localhost:8787';

export default defineConfig({
  server: {
    proxy: {
      '/api': backend,
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { target: 'es2020', sourcemap: false, cssCodeSplit: false, reportCompressedSize: true },
});
