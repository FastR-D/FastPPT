import { compressWorkspaceAssets } from './compress-workspace-assets.js'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue(), UnoCSS(), compressWorkspaceAssets()],
  resolve: {
    alias: [
      { find: /^react$/, replacement: '@assistant-ui/tap/standalone-shim' },
      { find: /^react\/compiler-runtime$/, replacement: '@assistant-ui/tap/standalone-shim/compiler-runtime' },
    ],
  },
  optimizeDeps: {
    // Load the editor's optional dark theme before the first editor visit,
    // so dependency discovery cannot reload a workspace with an unsaved draft.
    include: ['@codemirror/theme-one-dark'],
  },
  server: {
    host: '127.0.0.1',
    port: 4319,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:4318', ws: true },
      '/__slidev': { target: 'http://127.0.0.1:4318', ws: true },
      '/@server-reactive': { target: 'http://127.0.0.1:4318', ws: true },
    },
  },
  build: {
    target: 'es2022',
    // codemirror 为按需加载的懒 chunk(610 kB min / 209 kB gzip),
    // 不在首屏关键路径上,故阈值覆盖它,不做无意义的再拆分
    chunkSizeWarningLimit: 650,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vue-vendor',
              test: /node_modules[\\/](vue|@vue|vue-router|pinia)[\\/]/,
              priority: 2,
            },
            {
              name: 'codemirror',
              test: /node_modules[\\/](codemirror|@codemirror|@lezer)[\\/]/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
})
