import { fileURLToPath } from 'node:url'
import { run } from '../../../scripts/npm/cli.ts'

export const extensionRoot: string = fileURLToPath(
  new URL('..', import.meta.url),
)

export function runTsdown(...args: string[]): void {
  const cli = fileURLToPath(import.meta.resolve('tsdown/run'))

  run(process.execPath, [cli, '--config-loader', 'native', ...args], {
    cwd: extensionRoot,
  })
}

export function runTestBundle(name: string, outDir?: string): void {
  runTsdown(
    '--config',
    'tsdown.test.config.mts',
    '--filter',
    name,
    ...(outDir === undefined ? [] : ['--out-dir', outDir]),
  )
}
