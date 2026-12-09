import assert from 'node:assert/strict'
import { defineConfig } from 'tsdown'
import type { UserConfig } from 'tsdown'
import { buildWasm } from '../../scripts/wasm/build.ts'

const extensionAssets = [
  { from: ['../../LICENSE', '../../LICENSE-THIRD-PARTY'], to: '.' },
  { from: '../../schemas/gdfmtrc.schema.json', to: 'schemas' },
]
const bundleOptions = {
  clean: false,
  deps: {
    alwaysBundle: ['@gdfmt/wasm', 'vscode-languageclient/node'],
    neverBundle: ['vscode'],
    onlyBundle: false,
  },
  dts: false,
} satisfies UserConfig

export const desktopBundle = {
  ...bundleOptions,
  format: 'cjs',
  outputOptions: { codeSplitting: false, entryFileNames: '[name].cjs' },
  platform: 'node',
  target: 'node20',
} satisfies UserConfig

export const webBundle = {
  ...bundleOptions,
  format: 'cjs',
  hooks: {
    'build:done': ({ chunks }) => {
      const [chunk] = chunks

      assert.ok(
        chunks.length === 1 &&
          chunk.type === 'chunk' &&
          [...chunk.imports, ...chunk.dynamicImports].every(
            id => id === 'vscode',
          ),
        'Web bundles must not load Node or extra JS modules',
      )
    },
  },
  inputOptions: { platform: 'browser' },
  outputOptions: { codeSplitting: false, entryFileNames: '[name].js' },
  // VS Code loads its Web extension and test entry points as CommonJS.
  platform: 'neutral',
  target: 'es2022',
} satisfies UserConfig

export default defineConfig([
  {
    ...desktopBundle,
    copy: extensionAssets,
    entry: { extension: 'src/extension.ts' },
    name: 'desktop',
  },
  {
    ...webBundle,
    copy: extensionAssets,
    entry: { extension: 'src/web/extension.ts' },
    name: 'web-extension',
    outDir: 'dist/web',
  },
  {
    ...webBundle,
    copy: {
      from: '../../packages/wasm/dist/binding_bg.wasm',
      rename: 'formatter.wasm',
    },
    // The worker passes explicit WASM bytes to the generated bindings.
    define: { 'import.meta.url': '""' },
    entry: { 'formatter-worker': 'src/web/formatter-worker.ts' },
    format: 'iife',
    hooks: { ...webBundle.hooks, 'build:prepare': buildWasm },
    name: 'web-worker',
    outDir: 'dist/web',
    platform: 'browser',
  },
])
