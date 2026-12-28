import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'wxt';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Financial Data Collector',
    description: 'Local-first financial data collector extension foundation.',
    version: '0.1.0',
    permissions: ['sidePanel', 'alarms', 'downloads'],
    host_permissions: ['https://cafef.vn/*'],
  },
  vite: () => ({
    resolve: {
      alias: {
        '@': rootDir,
      },
    },
  }),
});
