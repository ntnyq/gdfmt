import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, vi } from 'vitest'
import { runReleaseCommand } from '../../scripts/release/commands.ts'

test('npm launcher canonicalizes scoped GET and PUT paths while retaining the original command and auth options', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gdfmt-npm-launcher-'))

  try {
    mkdirSync(join(directory, 'bin'))
    mkdirSync(join(directory, 'lib/commands'), { recursive: true })
    writeFileSync(join(directory, 'package.json'), '{"version":"11.21.0"}')
    writeFileSync(
      join(directory, 'lib/commands/dist-tag.js'),
      'module.exports = class { fetchTags(spec, options) { return { originalOptions: options } } }',
    )
    const cli = join(directory, 'bin/npm-cli.cjs')

    writeFileSync(
      cli,
      `
      if (process.argv[2] !== 'dist-tag') {
        console.log('unpatched CLI')
        return
      }
      const DistTag = require('../lib/commands/dist-tag.js')
      const spec = { name: '@scope/package', escapedName: '@scope%2fpackage' }
      const options = { auth: 'synthetic fixture' }
      const tags = new DistTag().fetchTags(spec, options)
      console.log(JSON.stringify({
        read: '/-/package/' + spec.escapedName + '/dist-tags',
        write: '/-/package/' + spec.escapedName + '/dist-tags/next',
        sameAuth: tags.originalOptions === options,
        args: process.argv.slice(2),
      }))
    `,
    )
    const args = ['dist-tag', 'add', '@scope/package@1.0.0', 'next']
    const output = execFileSync(
      process.execPath,
      [
        fileURLToPath(
          new URL('../../scripts/release/npm-cli.mjs', import.meta.url),
        ),
        cli,
        ...args,
      ],
      { encoding: 'utf8' },
    )

    expect(JSON.parse(output)).toStrictEqual({
      read: '/-/package/@scope%2Fpackage/dist-tags',
      write: '/-/package/@scope%2Fpackage/dist-tags/next',
      sameAuth: true,
      args,
    })
    const launcher = fileURLToPath(
      new URL('../../scripts/release/npm-cli.mjs', import.meta.url),
    )

    for (const version of ['11.20.0', '11.21.1', '12.2.0', '13.0.0']) {
      writeFileSync(
        join(directory, 'package.json'),
        JSON.stringify({ version }),
      )
      const result = spawnSync(process.execPath, [launcher, cli, ...args], {
        encoding: 'utf8',
      })

      expect(result.error).toBeUndefined()
      expect(result.status).toBe(1)
      expect(result.stderr).toMatch(
        /temporary dist-tag patch only supports npm 11\.21\.0/,
      )
    }

    // Other npm commands must not load or modify private dist-tag internals.
    writeFileSync(
      join(directory, 'lib/commands/dist-tag.js'),
      'throw new Error("private API loaded")',
    )
    expect(
      execFileSync(process.execPath, [launcher, cli, '--version'], {
        encoding: 'utf8',
      }).trim(),
    ).toBe('unpatched CLI')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('release commands terminate a hung child and report progress before the deadline', async ({
  onTestFinished,
}) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  onTestFinished(() => {
    log.mockRestore()
  })
  await expect(
    runReleaseCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      label: 'hung registry command',
      timeoutMs: 500,
      heartbeatMs: 100,
      captureOutput: true,
    }),
  ).rejects.toThrow(/timed out after 500ms/)
  for (const message of ['Starting', 'Still running', 'Failed'])
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(`${message} hung registry command`),
    )
})

test('release commands preserve captured npm errors for install retry classification', async () => {
  await expect(
    runReleaseCommand(
      process.execPath,
      ['-e', 'console.error("npm error code ETARGET"); process.exit(1)'],
      {
        label: 'failed registry install',
        captureOutput: true,
      },
    ),
  ).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof Error &&
      'stderr' in error &&
      String(error.stderr).includes('npm error code ETARGET'),
  )
  expect(
    await runReleaseCommand(
      process.execPath,
      ['-e', 'process.stdout.write("installed")'],
      {
        label: 'successful registry install',
        captureOutput: true,
      },
    ),
  ).toBe('installed')
})
