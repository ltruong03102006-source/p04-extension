import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'wxt';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Financial Data Collector',
    description: 'Local-first financial data collector extension foundation.',
    version: '0.1.0',
    permissions: ['sidePanel', 'alarms', 'downloads', 'storage'],
    host_permissions: [
      'https://cafef.vn/*',
      'https://fireant.vn/*',
      'https://restv2.fireant.vn/*',
      'https://24hmoney.vn/*',
      'https://api.24hmoney.vn/*',
      'https://enterprise.24hmoney.vn/*',
      'https://api-common-t19.24hmoney.vn/*',
      'https://api.telegram.org/*',
      'https://web.telegram.org/*',
      'https://t.me/*',
      'https://www.facebook.com/*',
      'https://chat.zalo.me/*',
    ],
  },
  vite: () => ({
    resolve: {
      alias: {
        '@': rootDir,
      },
    },
  }),
});
