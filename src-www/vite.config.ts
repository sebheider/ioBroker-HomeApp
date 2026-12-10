/**
 * Vite configuration: React + Tailwind plugins. In development the API and the WebSocket below /homeapp are
 * proxied to the development server (scripts/dev-server.mjs, port 8099); the production base path is set by
 * the build command (--base=/homeapp/).
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // the same base as inside the web adapter, so API and WebSocket paths match the production build
  base: '/homeapp/',
  server: {
    port: 5173,
    // the app bundles ../README.md (version + release notes from its changelog, see src/lib/version.ts)
    fs: { allow: ['..'] },
    proxy: {
      '/homeapp/api': 'http://localhost:8099',
      '/homeapp/ws': { target: 'ws://localhost:8099', ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 900 },
});
