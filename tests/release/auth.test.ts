import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, test } from 'vitest'
import { resolveNpmCli } from '../../scripts/npm/cli.ts'
import { validateNpmRuntime } from '../../scripts/release/auth.ts'
import {
  assertCleanReleaseSource,
  isCleanReleaseSource,
} from '../../scripts/release/project.ts'

test('OIDC validates both CLI capabilities and the actual GitHub id-token environment', () => {
  validateNpmRuntime('24.0.0', '11.21.0', {})

  for (const version of ['10.9.0', '11.20.0', '11.21.1', '12.2.0', '13.0.0'])
    expect(() => validateNpmRuntime('24.0.0', version, {})).toThrow(
      /pinned npm 11\.21\.0/,
    )

  expect(() => validateNpmRuntime('22.13.0', '11.21.0', {})).toThrow(/Node/)
  expect(() =>
    validateNpmRuntime('24.0.0', '11.21.0', { GITHUB_ACTIONS: 'true' }),
  ).toThrow(/id-token: write/)
  validateNpmRuntime('24.0.0', '11.21.0', {
    GITHUB_ACTIONS: 'true',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid/oidc',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic fixture',
  })
  assert.isOk(
    resolveNpmCli('/runtime/bin/node', 'linux', '').endsWith(
      '/runtime/lib/node_modules/npm/bin/npm-cli.js',
    ),
  )
  assert.isOk(
    resolveNpmCli('/runtime/node.exe', 'win32', '').endsWith(
      '/runtime/node_modules/npm/bin/npm-cli.js',
    ),
  )
})

test('real publication rejects unstaged, staged and untracked source changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'gdfmt-release-source-'))
  const git = (args: string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }

  try {
    git(['init', '-q'])
    writeFileSync(join(root, 'source'), 'clean')
    git(['add', '.'])
    git([
      '-c',
      'user.name=Release test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'Fixture',
    ])
    assertCleanReleaseSource(root)
    writeFileSync(join(root, 'source'), 'modified')
    expect(isCleanReleaseSource(root)).toBe(false)
    expect(() => assertCleanReleaseSource(root)).toThrow(/clean checkout/)
    git(['add', 'source'])
    expect(() => assertCleanReleaseSource(root)).toThrow(/clean checkout/)
    git(['restore', '--staged', 'source'])
    git(['restore', 'source'])
    writeFileSync(join(root, 'untracked'), 'modified')
    expect(() => assertCleanReleaseSource(root)).toThrow(/clean checkout/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
