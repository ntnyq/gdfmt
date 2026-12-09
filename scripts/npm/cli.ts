import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import type { SpawnSyncOptions } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { repositoryRoot } from '../release/project.ts'

export function run(
  command: string,
  args: string[],
  options: SpawnSyncOptions = {},
): void {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    stdio: 'inherit',
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`${command} exited with ${result.status}`)
}

/**
 * Invoke npm's JavaScript CLI with the active Node runtime, including on Windows.
 */
export function resolveNpmCli(
  node: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
  override: string | undefined = process.env.GDFMT_NPM_CLI,
): string {
  if (override) return resolve(override)

  return platform === 'win32'
    ? join(dirname(node), 'node_modules/npm/bin/npm-cli.js')
    : join(resolve(node, '../..'), 'lib/node_modules/npm/bin/npm-cli.js')
}

/**
 * Uses the pnpm executable or JavaScript entry point that started the script.
 */
export function runPnpm(args: string[], cwd: string): void {
  const pnpm = process.env.npm_execpath

  assert.ok(pnpm, 'run via a pnpm script')
  const isJavaScript = /\.[cm]?js$/.test(pnpm)

  execFileSync(
    isJavaScript ? process.execPath : pnpm,
    isJavaScript ? [pnpm, ...args] : args,
    { cwd, stdio: 'inherit' },
  )
}
