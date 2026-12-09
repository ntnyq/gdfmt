import { fileURLToPath } from 'node:url'
import { run } from '../../../scripts/npm/build.ts'

export const extensionRoot: string = fileURLToPath(
  new URL('..', import.meta.url),
)

export function runTsdown(...args: string[]): void {
  const cli = fileURLToPath(import.meta.resolve('tsdown/run'))

  run(process.execPath, [cli, '--config-loader', 'native', ...args], {
    cwd: extensionRoot,
  })
}
