import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import fs from "fs";
import { VitePWA } from "vite-plugin-pwa";

let appBuild = 0;
try {
  const raw = fs.readFileSync(path.resolve(__dirname, "src/build-info.json"), "utf-8");
  appBuild = JSON.parse(raw).build ?? 0;
} catch { /* build-info.json not available (dev mode) */ }

// Mirror the PHP API (api/) into dist/api right after the bundle is written,
// so dist/ is the complete web root (SPA + API). Development-only files
// (tests, the built-in-server router, local .env files, README) stay behind.
const API_MIRROR_EXCLUDE = new Set(["tests", "dev-router.php", "README.md"]);

function backendMirrorPlugin(): Plugin {
  let outDir = "dist";
  return {
    name: "sessionplan-api-mirror",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const source = path.resolve(__dirname, "api");
      if (!fs.existsSync(source)) return;
      const target = path.join(outDir, "api");
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(source, target, {
        recursive: true,
        filter: (src) => {
          const rel = path.relative(source, src);
          if (rel === "") return true;
          const parts = rel.split(path.sep);
          if (API_MIRROR_EXCLUDE.has(parts[0])) return false;
          return !parts.some((part) => part.startsWith(".env"));
        },
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(() => ({
  define: {
    __APP_BUILD__: appBuild,
  },
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
    fs: {
      // The dev server listens on all interfaces and serves the repo root.
      // `npm run dev:api` keeps its SQLite database (password hashes, login
      // and link tokens) in .dev-data/ – never serve it. Setting `deny`
      // replaces Vite's defaults, so they are repeated first.
      deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.dev-data/**", "*.{sqlite,sqlite-wal,sqlite-shm}"],
    },
    proxy: {
      // The JSON API (api/) runs on PHP's built-in server: `npm run dev:api`.
      '^/api/': {
        target: 'http://127.0.0.1:8081',
        changeOrigin: false,
      },
      // OAuth/MCP metadata lives at the host root (RFC 8414/9728) and is served by the API.
      '^/\\.well-known/(oauth-|openid-)': {
        target: 'http://127.0.0.1:8081',
        changeOrigin: false,
      },
    },
  },
  preview: {
    // `npm run preview` serves dist/ the same way; the API still comes from
    // `npm run dev:api`.
    proxy: {
      '^/api/': {
        target: 'http://127.0.0.1:8081',
        changeOrigin: false,
      },
      '^/\\.well-known/(oauth-|openid-)': {
        target: 'http://127.0.0.1:8081',
        changeOrigin: false,
      },
    },
  },
  plugins: [
    backendMirrorPlugin(),
    react(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: null,
      manifest: {
        name: "Sessionplan",
        short_name: "Sessionplan",
        description: "Ablaufpläne für Workshops und Veranstaltungen planen und teilen.",
        start_url: "/",
        scope: "/",
        display: "standalone",
        theme_color: "#fafafa",
        background_color: "#fafafa",
        lang: "de",
        "icons": [
          { "src": "/pwa/icon-192.png",          "sizes": "192x192", "type": "image/png", "purpose": "any" },
          { "src": "/pwa/icon-512.png",          "sizes": "512x512", "type": "image/png", "purpose": "any" },
          { "src": "/pwa/icon-maskable-192.png", "sizes": "192x192", "type": "image/png", "purpose": "maskable" },
          { "src": "/pwa/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
        ]
      },
      workbox: {
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: "/index.html",
        // Every page is the SPA shell; API and data requests must never be
        // answered with it. API responses are not cached at all (no runtime
        // caching route), so they always come from the network. OAuth/MCP
        // metadata (/.well-known/oauth-*) comes from the API as well; the
        // consent page /oauth/authorize always loads the current shell from
        // the server (an outdated cached shell might not know the route yet).
        navigateFallbackDenylist: [/^\/api\//, /^\/data\//, /^\/\.well-known\//, /^\/oauth\//],
        // `v` is the build number i18n appends to /locales/*.json requests
        // (src/lib/i18n.ts); strip it so they still hit the precache entry.
        // The first two entries are Workbox's defaults.
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^v$/],
        globPatterns: [
          "index.html",
          "**/*.{js,css,ico,png,svg,webp,woff,woff2}",
          "locales/**/*.json",
          "data/defaultLibrary*.json",
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes("node_modules/react-dom") || id.includes("node_modules/react/") || id.includes("node_modules/scheduler")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/react-router-dom") || id.includes("node_modules/@remix-run") || id.includes("node_modules/react-router/")) {
            return "vendor-router";
          }
          if (id.includes("node_modules/@dnd-kit")) {
            return "vendor-dnd-kit";
          }
          // Radix and lucide are deliberately NOT forced into vendor chunks: a
          // manual chunk is a static import of the entry, so every Radix
          // primitive and every icon would ship on first load even when only a
          // lazily loaded dialog or route uses it. Rollup places them next to
          // their importers instead.
        },
      },
    },
  },
}));
