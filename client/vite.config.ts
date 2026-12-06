/**
 * Vite configuration: React + Tailwind plugins. In development the API and the WebSocket are proxied to
 * the local server (port 8099); the production base path is set by the build command (e.g. --base).
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // the app bundles ../CHANGELOG.md (version + release notes, see src/lib/version.ts)
    fs: { allow: ['..'] },
    proxy: {
      '/api': 'http://localhost:8099',
      '/ws': { target: 'ws://localhost:8099', ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 900 },
});
