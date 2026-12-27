import { defineConfig, loadEnv } from 'vite';
import { devtools } from '@tanstack/devtools-vite';
import { sitemapPlugin } from '@mvp-kit/vite-sitemap-plugin';

import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import { nitro } from 'nitro/vite';

import viteReact from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const config = defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const baseUrl = env.VITE_BASE_URL?.replace(/\/+$/, '') || 'http://localhost:3000';

  return {
    // Nitro serves static assets from here; the sitemap plugin writes to build.outDir.
    build: {
      outDir: '.output/public',
      // Font subsets stay files, fetched only by pages with characters in their unicode-range,
      // rather than base64 in the stylesheet that blocks every first render.
      assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined)
    },
    resolve: {
      tsconfigPaths: true
    },
    // Native (.node) server-only package: the dep scanner reaches it through server route
    // imports, but it must never be pre-bundled for the browser.
    optimizeDeps: {
      exclude: ['@napi-rs/canvas']
    },
    plugins: [
      devtools(),
      tailwindcss(),
      tanstackStart({
        router: {
          codeSplittingOptions: {
            // Route files are in every page's first download. The admin routes' loaders call server
            // functions, whose client runtime (seroval) public pages never use.
            splitBehavior: ({ routeId }) =>
              routeId.startsWith('/(auth)/_auth/')
                ? [['loader'], ['component'], ['errorComponent'], ['notFoundComponent']]
                : undefined
          }
        }
      }),
      nitro({
        // Server code stays split, so a cold start parses only what the request needs. Needs
        // Rolldown >= 1.2.7 (Vite >= 8.2.6): older ones emit an SSR chunk that re-exports an
        // undeclared `ssr_exports`, which 500s every request.
        // https://github.com/TanStack/router/issues/8031
        rolldownConfig: {
          output: {
            codeSplitting: {
              groups: [
                // Nitro groups libraries by package and lets each take its dependencies along:
                // without this, React lands in the AI SDK's chunk and every page loads both.
                {
                  name: '_libs/react',
                  test: /node_modules[/\\](?:react|react-dom|scheduler)[/\\]/,
                  priority: 1
                }
              ]
            }
          }
        },
        // Agent replies (chat and batch runs) outlive the 300 s default: this route pattern gets
        // its own Vercel function. Keep in sync with AGENT_FUNCTION_MAX_SECONDS (~/agents/batch).
        vercel: {
          functionRules: {
            '/api/agents/**': { maxDuration: 800 }
          }
        },
        // Runtime picks gnu vs musl, so the whole package (including .node files) is traced.
        traceDeps: ['lipilekhika*', '@napi-rs/canvas*']
      }),
      viteReact({
        compiler: true
      }),
      sitemapPlugin({
        baseUrl,
        routes: ['/', '/learn'],
        getRouteChangefreq: (route) => (route === '/' ? 'monthly' : 'weekly'),
        getRoutePriority: (route) => (route === '/' ? 1 : 0.8),
        robotsTxt: {
          mode: 'overwrite',
          rules: [
            'User-agent: *',
            'Allow: /',
            'Allow: /learn',
            'Disallow: /dashboard',
            'Disallow: /admin',
            'Disallow: /analytics',
            'Disallow: /audio_assets',
            'Disallow: /gestures',
            'Disallow: /image_assets',
            'Disallow: /lessons',
            'Disallow: /api/'
          ]
        }
      })
    ]
  };
});

export default config;
