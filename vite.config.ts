import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Vite configuration for NASBerry.
 * Configures React, Tailwind CSS v4, Progressive Web App (PWA) manifest & Workbox caching,
 * and file watcher exclusions tuned for low-overhead Raspberry Pi operation.
 */
export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'NASBerry — Home NAS & Audio',
          short_name: 'NASBerry',
          description: 'File manager, music player, media gallery, and torrent client for Raspberry Pi.',
          theme_color: '#0f172a',
          background_color: '#0f172a',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          lang: 'en',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          navigateFallbackDenylist: [/^\/api\//, /^\/ws/],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // Allow local LAN, mDNS (nasberry.local), and reverse-proxy preview hosts
      host: true,
      port: 3000,
      allowedHosts: true as const,

      // Bind HMR to the shared Express HTTP server (/vite-hmr) unless explicitly disabled
      hmr: process.env.DISABLE_HMR === 'true' ? false : { path: '/vite-hmr' },

      // Reduce Raspberry Pi CPU usage by excluding runtime databases and caches from chokidar
      watch: {
        ignored: [
          '**/node_modules/**',
          '**/dist/**',
          '**/.cache/**',
          '**/metadata.db*',
          '**/config.json',
        ],
      },
    },
  };
});
