import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// @ts-expect-error -- plain JS, so the same module can be unit tested directly.
import { precachePlugin } from './build/precache.mjs'

export default defineConfig({
  plugins: [react(), precachePlugin()],
  base: './',
  resolve: {
    // markdown-it brings a table of all names like `&copy;`, which the browser knows as well (`entities.ts`).
    alias: [{ find: /^entities$/, replacement: fileURLToPath(new URL('./src/core/markdown/entities.ts', import.meta.url)) }],
  },
  // A worker that imports, as the one that draws diagrams does, can only be a module.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    sourcemap: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // What the first screen shares with the views fetched later, in one
          // file: each small one of its own costs an import and packs worse.
          groups: [
            {
              name: 'shared',
              test: /src\/(ui\/(Guard|Icon|lazy|ask|openAtLine|editor\/activeEditor|bases\/baseEvents)|core\/(mediaKinds|vault\/access|markdown\/parse))\.tsx?$/,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    // Through Vite as well, or it would be tested with the table it is not shipped with.
    server: { deps: { inline: ['markdown-it'] } },
    include: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'server/**/*.test.mjs',
      'macos/**/*.test.mjs',
      'build/**/*.test.mjs',
      'mcp/**/*.test.mjs',
      'src-tauri/tests/**/*.test.mjs',
    ],
  },
})
