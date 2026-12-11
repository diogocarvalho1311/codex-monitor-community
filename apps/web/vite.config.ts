import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Keep development on loopback and proxy only API requests to the local server. */
export default defineConfig(({ mode }) => {
  const env = loadEnv(
    mode,
    fileURLToPath(new URL('../../', import.meta.url)),
    'SERVER_',
  );
  const apiPort = process.env.SERVER_PORT ?? env.SERVER_PORT ?? '4317';
  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${apiPort}`,
          configure(proxy) {
            // Propagate upstream SSE closure so EventSource can reconnect after restarts.
            proxy.on('proxyRes', (upstream, request, response) => {
              if (request.url?.split('?')[0] === '/api/events') {
                upstream.once('close', () => response.destroy());
              }
            });
          },
        },
      },
    },
  };
});
