import { build } from 'esbuild'
import manifest from '../package.json' with { type: 'json' }

// The DSH client supplies React and calls the factory once per plugin load.
await build({
  entryPoints: ['src/client.jsx'],
  outfile: 'lib/client.js',
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'cjs',
  external: ['react'],
  loader: { '.css': 'text' },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module = {exports:{}};` },
  footer: { js: 'return module.exports;}});' },
})
