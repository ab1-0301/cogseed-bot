import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const contentSecurityPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self'", 'frame-src cogseed-plugin:',
  "base-uri 'none'", "form-action 'none'",
].join('; ');

export default defineConfig({
  base: './',
  // Shared contracts live outside this package and must use its Zod copy.
  resolve: { dedupe: ['zod'] },
  plugins: [react(), {
    name: 'cogseed-renderer-content-policy',
    apply: 'build',
    transformIndexHtml: () => [{
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: contentSecurityPolicy },
      injectTo: 'head-prepend',
    }],
  }],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome128',
  },
});
