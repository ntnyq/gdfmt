import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyPackageLicenses } from '../npm/artifacts.ts'
import { run } from '../npm/cli.ts'
import {
  repositoryRoot,
  workspaceVersion,
  readJson,
} from '../release/project.ts'

export const wasmPackageRoot: string = resolve(repositoryRoot, 'packages/wasm')

export async function buildWasm(): Promise<void> {
  const manifest = readJson(resolve(wasmPackageRoot, 'package.json'))

  assert.equal(
    manifest.version,
    workspaceVersion(
      await readFile(resolve(repositoryRoot, 'Cargo.toml'), 'utf8'),
    ),
  )
  const dist = resolve(wasmPackageRoot, 'dist')
  const toolchain = await readFile(
    resolve(repositoryRoot, 'rust-toolchain.toml'),
    'utf8',
  )
  const channel = /^channel\s*=\s*"([^"]+)"/m.exec(toolchain)?.[1]

  assert.ok(channel, 'rust-toolchain.toml must pin a toolchain channel')
  await rm(dist, { recursive: true, force: true })
  await mkdir(dist, { recursive: true })
  // The rustup proxy also sets the library search path for rust-lld on macOS.
  run(
    'rustup',
    [
      'run',
      channel,
      'wasm-pack',
      'build',
      'crates/gdfmt_wasm',
      '--target',
      'web',
      '--release',
      '--out-dir',
      '../../packages/wasm/dist',
      '--out-name',
      'binding',
      '--no-pack',
      '--',
      '--locked',
    ],
    { env: { ...process.env, RUSTC: 'rustc' } },
  )
  // wasm-bindgen's web output caches a singleton. Enclose its glue in a factory
  // so formatter instances own their memories and can be replaced after a trap.
  // These assertions intentionally fail on incompatible generator upgrades.
  const gluePath = resolve(dist, 'binding.js')
  let glue = await readFile(gluePath, 'utf8')

  assert.ok(!/^import /m.test(glue), 'unexpected imports in wasm-bindgen glue')
  const exports = ['format_text', 'parse_config', 'resolve_text_options']

  for (const name of exports)
    assert.equal(
      (glue.match(new RegExp(`export function ${name}\\(`, 'g')) ?? []).length,
      1,
    )

  const initExport = 'export { initSync, __wbg_init as default };'

  assert.ok(glue.includes(initExport))
  glue = glue.replace(/export function /g, 'function ').replace(initExport, '')
  assert.ok(!/^export /m.test(glue), 'unhandled export in wasm-bindgen glue')
  await writeFile(
    gluePath,
    `export function createBindings() {\n${glue}\nreturn {init: __wbg_init, formatText: format_text, parseConfig: parse_config, resolveTextOptions: resolve_text_options};\n}\n`,
  )
  for (const file of ['binding.d.ts', 'binding_bg.wasm.d.ts', '.gitignore'])
    await rm(resolve(dist, file), { force: true })
  await copyFile(
    resolve(wasmPackageRoot, 'src/index.mjs'),
    resolve(dist, 'index.mjs'),
  )
  // Source declarations reuse native text types before either package is built.
  // Installed consumers use the self-contained copy emitted below.
  const apiTypes = await readFile(
    resolve(wasmPackageRoot, 'src/index.d.mts'),
    'utf8',
  )

  const nativeTypesImport = '../../gdfmt/src/index.d.cts'

  assert.ok(apiTypes.includes(nativeTypesImport))
  await writeFile(
    resolve(dist, 'index.d.mts'),
    apiTypes.replaceAll(nativeTypesImport, './types.js'),
  )
  const nativeSource = resolve(repositoryRoot, 'packages/gdfmt/src')
  const validation = await readFile(
    resolve(nativeSource, 'text-options.cjs'),
    'utf8',
  )
  const validationExports = '{ text, object, encodeOptions }'
  const commonJsExport = `module.exports = ${validationExports}`

  assert.ok(validation.includes(commonJsExport))
  await writeFile(
    resolve(dist, 'text-options.mjs'),
    validation.replace(commonJsExport, `export ${validationExports}`),
  )
  const declarations = await readFile(
    resolve(nativeSource, 'index.d.cts'),
    'utf8',
  )
  const resolvedConfigStart = declarations.indexOf(
    'export interface ResolvedConfig',
  )

  assert.ok(
    resolvedConfigStart >= 0,
    'native declarations must include ResolvedConfig',
  )
  await writeFile(
    resolve(dist, 'types.d.ts'),
    declarations.slice(0, resolvedConfigStart),
  )

  await copyPackageLicenses(wasmPackageRoot)
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await buildWasm()
