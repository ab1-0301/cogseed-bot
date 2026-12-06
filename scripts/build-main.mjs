import { build, context } from 'esbuild';

const entries = [
  ['src/main/index.ts', 'index', ['electron', 'better-sqlite3', 'sqlite-vec', 'fastembed', 'sherpa-onnx-node', 'pdfjs-dist/*','mammoth', 'undici', '@earendil-works/pi-ai', '@earendil-works/pi-ai/*']],
  ['src/main/preload.ts', 'preload', ['electron']],
  ['src/main/workers/kernel-worker.ts', 'kernel-worker', ['electron','undici','@earendil-works/pi-ai','@earendil-works/pi-ai/*']],
  ['src/main/workers/peer-bridge.ts', 'peer-bridge', []],
  ['src/main/workers/kb-embed-worker.ts', 'kb-embed-worker', ['fastembed']],
];
const watch = process.argv.includes('--watch');
const built = new Set();
await Promise.all(entries.map(async ([entry, name, external]) => {
  const options = {
    entryPoints: [entry], outfile: `dist/main/${name}.js`, bundle: true,
    platform: 'node', target: 'node22', format: 'cjs', external, logLevel: 'info',
  };
  if (watch) await (await context({ ...options, plugins: [{
    name: 'dev-ready',
    setup(build) {
      build.onEnd(result => {
        if (result.errors.length || built.has(name)) return;
        built.add(name);
        if (built.size === entries.length) process.send?.('ready');
      });
    }
  }] })).watch();
  else await build(options);
}));
