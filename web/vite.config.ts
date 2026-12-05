import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = `http://127.0.0.1:${process.env.DEMO_PORT ?? 8787}`;

export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: API,
        changeOrigin: true,
        // Only the dev page's own origin is translated; any other origin reaches the API unchanged and is refused.
        configure: (proxy) => proxy.on('proxyReq', (out, req) => { if (req.headers.origin === `http://${req.headers.host}`) out.setHeader('origin', API); }),
      },
    },
  },
});
