import { defineConfig, loadEnv, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

// Baked into the bundle at build time so the UI can show the deployed version
// without an API round-trip. Kept in sync with the server (both bumped together).
const APP_VERSION = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0.0.0'

// Unique per build, unlike APP_VERSION (a silent deploy keeps the version). The
// build also publishes it as /version.json, which open tabs poll to notice a
// newer deploy and offer a reload (src/utils/updateCheck.ts).
const BUILD_ID = Date.now().toString(36)

function versionFilePlugin(): PluginOption {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: APP_VERSION, build: BUILD_ID }),
      })
    },
  }
}

// Inject the Google Tag Manager snippet at build time, but ONLY when a
// container ID is provided via VITE_GTM_ID. With no ID (the default, and what
// every self-hoster gets), nothing is injected — so a deployment never loads
// someone else's GTM container or reports its users to a third party. Our own
// deployment sets VITE_GTM_ID at build time (Docker build arg).
function gtmPlugin(gtmId: string): PluginOption {
  return {
    name: 'inject-gtm',
    transformIndexHtml() {
      if (!gtmId) return []
      return [
        {
          tag: 'script',
          injectTo: 'head-prepend',
          // Not in the desktop app: there the page can reach the app's own
          // commands (intel lines, notifications, saving files), and a tag
          // published to the container would run with that reach.
          children:
            `(function(w,d,s,l,i){if(w.__TAURI__||w.__TAURI_INTERNALS__)return;` +
            `w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});` +
            `var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;` +
            `j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);` +
            `})(window,document,'script','dataLayer','${gtmId}');`,
        },
        {
          tag: 'noscript',
          injectTo: 'body-prepend',
          children:
            `<iframe src="https://www.googletagmanager.com/ns.html?id=${gtmId}" ` +
            `height="0" width="0" style="display:none;visibility:hidden"></iframe>`,
        },
      ]
    },
  }
}

// Writes dist/csp-script-hashes.txt: a CSP hash for each inline script in the
// built index.html (the GTM bootstrap, when there is one). The web image puts
// it into nginx's script-src, where a hash makes browsers ignore
// 'unsafe-inline', so an injected inline script can't run. With no inline
// script at all it writes the hash of an empty script, which has the same
// effect. Hashed from the file as written, so it always matches what ships.
function cspHashesPlugin(): PluginOption {
  let outDir = 'dist'
  return {
    name: 'csp-script-hashes',
    apply: 'build',
    configResolved(cfg) { outDir = resolve(cfg.root, cfg.build.outDir) },
    writeBundle() {
      const html = readFileSync(resolve(outDir, 'index.html'), 'utf8')
      const hashes = new Set<string>()
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
        const attrs = m[1]
        if (/\bsrc\s*=/i.test(attrs) || /type\s*=\s*["']?application\/ld\+json/i.test(attrs)) continue
        hashes.add(`'sha256-${createHash('sha256').update(m[2], 'utf8').digest('base64')}'`)
      }
      if (hashes.size === 0) hashes.add(`'sha256-${createHash('sha256').update('', 'utf8').digest('base64')}'`)
      writeFileSync(resolve(outDir, 'csp-script-hashes.txt'), [...hashes].join(' '))
    },
  }
}

export default defineConfig(({ mode }) => {
  // loadEnv reads .env files; fall back to process.env so the Docker build arg
  // (passed as an env var, not a file) is also picked up.
  const env = loadEnv(mode, process.cwd(), '')
  const gtmId = (env.VITE_GTM_ID ?? process.env.VITE_GTM_ID ?? '').trim()

  return {
    define: { __APP_VERSION__: JSON.stringify(APP_VERSION), __BUILD_ID__: JSON.stringify(BUILD_ID) },
    plugins: [react(), gtmPlugin(gtmId), versionFilePlugin(), cspHashesPlugin()],
    // kokoro-js pulls @huggingface/transformers (ONNX runtime + wasm + import.meta.url
    // + node-only fallbacks). Skip esbuild pre-bundling so Vite resolves its browser
    // build and dynamic wasm/model loading correctly; it's dynamically imported, so
    // this only affects the async voice-announcer chunk.
    optimizeDeps: { exclude: ['@huggingface/transformers', 'kokoro-js'] },
    build: {
      rollupOptions: {
        output: {
          // Split big / slow-changing deps into their own cacheable chunks so the
          // entry stays lean and these aren't re-downloaded on every app deploy
          // (the app ships often; the icon set and translations rarely change).
          // No manual chunk for Phosphor. A group takes in everything its
          // modules import, so naming the full set (index.es.js, which only
          // the icon picker loads, lazily) pulled every single-icon module
          // with it, and the entry's ~100 icons (src/icons.ts) then made the
          // whole 1MB-gzipped set load with the app. Left alone, the icons the
          // app uses stay in the entry and the full set is its own lazy chunk.
          // Import icons from src/icons.ts, never from '@phosphor-icons/react':
          // one static barrel import makes the full set eager again.
          manualChunks(id) {
            if (id.includes('@xyflow') || id.includes('@dnd-kit')) return 'xyflow';
            if (id.includes('chart.js')) return 'chartjs';
            // No manual chunk for locales: each non-English file is its own
            // dynamic import (see i18n/index.ts) and naming them all 'locales'
            // would glue them back into one eager chunk, which is what this
            // used to do -- 339K gzipped of nine languages for the one being
            // read. English is static and lands in the entry.
          },
        },
      },
    },
    server: {
      port: 5174,
      proxy: {
        '/api': {
          target: process.env.API_TARGET ?? 'http://localhost:3001',
          changeOrigin: true,
        },
        '/auth': {
          target: process.env.API_TARGET ?? 'http://localhost:3001',
          changeOrigin: true,
        },
      },
    },
  }
})
