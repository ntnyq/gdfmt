import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runTests, runVSCodeCommand } from '@vscode/test-electron'
import { expect, test } from 'vitest'
import { readJson, repositoryRoot } from '../../../scripts/release/project.ts'
import { preservationCases } from '../tests/preservation-cases.ts'
import { packageExtension } from './package.mts'
import { extensionRoot, runTsdown } from './tsdown.mts'

test(
  'desktop Extension Host and installed VSIX',
  { timeout: 600_000 },
  async ({ onTestFinished }) => {
    const vsix = await packageExtension()
    // The repository ignores target/, so keep documents outside that tree: the LSP
    // intentionally honors the same ignore rules as CLI formatting.
    const workspace = await mkdtemp(join(tmpdir(), 'gdfmt-vscode-'))

    onTestFinished(() => rm(workspace, { recursive: true, force: true }))
    const folders = [
      { path: 'first/nested', indentWidth: 6 },
      { path: 'first', indentWidth: 2 },
      { path: 'second', indentWidth: 4 },
    ]

    for (const { path: name, indentWidth } of folders) {
      await mkdir(resolve(workspace, name), { recursive: true })
      await writeFile(resolve(workspace, name, 'example.gd'), 'var value=1\n')
      await writeFile(resolve(workspace, name, 'ready.txt'), 'ready\n')
      await writeFile(
        resolve(workspace, name, '.gdfmtrc.json'),
        JSON.stringify({
          root: true,
          format: { indentStyle: 'space', indentWidth },
        }),
      )
    }
    for (const lineEnding of ['lf', 'crlf', 'preserve']) {
      const directory = resolve(workspace, 'first/eol', lineEnding)

      await mkdir(directory, { recursive: true })
      await writeFile(
        resolve(directory, '.gdfmtrc.json'),
        JSON.stringify({ root: true, format: { lineEnding } }),
      )
      await writeFile(resolve(directory, 'example.gd'), '')
    }
    for (const test of preservationCases) {
      const directory = resolve(workspace, 'first/preservation', test.name)

      await mkdir(directory, { recursive: true })
      await writeFile(
        resolve(directory, '.gdfmtrc.json'),
        JSON.stringify({
          root: true,
          format: {
            lineEnding: test.lineEnding,
            finalNewline: test.finalNewline,
          },
        }),
      )
      const path = resolve(directory, 'example.gd')

      await writeFile(path, test.source)
      expect(
        execFileSync(
          resolve(
            extensionRoot,
            'server',
            process.platform === 'win32' ? 'gdfmt.exe' : 'gdfmt',
          ),
          ['--stdin-filepath', path],
          { cwd: workspace, input: test.source, encoding: 'utf8' },
        ),
        `${test.name}: fixture must match validated core output`,
      ).toBe(test.formatted)
    }

    runTsdown('--config', 'tsdown.test.config.mts', '--filter', 'desktop')
    const host = {
      version: '1.96.4',
      cachePath: resolve(repositoryRoot, '.vscode-test'),
      timeout: 30_000,
    }
    const isGodotToolsEnabled = process.env.GDFMT_TEST_GODOT_TOOLS === '1'
    const profile = await mkdtemp(join(tmpdir(), 'gdfmt-vscode-profile-'))

    onTestFinished(() => rm(profile, { recursive: true, force: true }))
    const extensionsDirectory = resolve(profile, 'extensions')

    if (isGodotToolsEnabled)
      await runVSCodeCommand(
        [
          '--install-extension',
          'geequlim.godot-tools@2.7.1',
          '--extensions-dir',
          extensionsDirectory,
          '--user-data-dir',
          resolve(profile, 'user-data'),
          '--force',
        ],
        host,
      )

    for (const order of [folders, [...folders].reverse()]) {
      await writeFile(
        resolve(workspace, 'test.code-workspace'),
        JSON.stringify({
          folders: order.map(({ path }) => ({ path })),
          settings: {
            'security.workspace.trust.enabled': false,
            '[gdscript]': {
              'editor.defaultFormatter': 'ntnyq.gdfmt',
              'editor.formatOnSave': true,
            },
            'files.autoSave': 'off',
            '[plaintext]': { 'files.trimTrailingWhitespace': true },
          },
        }),
      )
      await runTests({
        ...host,
        vscodeExecutablePath: process.env.GDFMT_VSCODE_EXECUTABLE,
        extensionDevelopmentPath: extensionRoot,
        extensionTestsPath: resolve(extensionRoot, 'dist/test.cjs'),
        extensionTestsEnv: {
          GDFMT_TEST_GODOT_TOOLS: isGodotToolsEnabled ? '1' : '0',
        },
        launchArgs: [
          resolve(workspace, 'test.code-workspace'),
          '--extensions-dir',
          extensionsDirectory,
          ...(!isGodotToolsEnabled ? ['--disable-extensions'] : []),
          '--skip-welcome',
          '--skip-release-notes',
          '--disable-workspace-trust',
          '--user-data-dir',
          resolve(profile, 'user-data'),
        ],
      })
    }

    // Install the archive in a separate profile: a passing development host alone
    // cannot prove that the packaged manifest and bundled server install correctly.
    const installedProfile = await mkdtemp(join(tmpdir(), 'gdfmt-vsix-'))

    try {
      const extensions = resolve(installedProfile, 'extensions')
      const profileArgs = [
        '--extensions-dir',
        extensions,
        '--user-data-dir',
        resolve(installedProfile, 'profile'),
      ]

      await runVSCodeCommand(
        ['--install-extension', vsix, ...profileArgs, '--force'],
        host,
      )
      const listed = await runVSCodeCommand(
        ['--list-extensions', '--show-versions', ...profileArgs],
        host,
      )
      const manifest = readJson(resolve(extensionRoot, 'package.json'))

      expect(listed.stdout.split(/\r?\n/)).toContain(
        `ntnyq.gdfmt@${manifest.version}`,
      )
      const candidates = (
        await readdir(extensions, { withFileTypes: true })
      ).filter(
        entry =>
          entry.isDirectory() &&
          entry.name.startsWith(`ntnyq.gdfmt-${manifest.version}`),
      )

      expect(
        candidates.length,
        'expected exactly one installed candidate',
      ).toBe(1)
      const installed = resolve(extensions, candidates[0].name)
      const installedManifest = readJson(resolve(installed, 'package.json'))

      expect(installedManifest.version).toBe(manifest.version)
      expect(installedManifest.gdfmtVersion).toBe(manifest.gdfmtVersion)
      const binary = process.platform === 'win32' ? 'gdfmt.exe' : 'gdfmt'
      const server = resolve(installed, 'server', binary)

      expect(await readFile(server)).toStrictEqual(
        await readFile(resolve(extensionRoot, 'server', binary)),
      )
      expect(
        execFileSync(server, ['--version'], { encoding: 'utf8' }).trim(),
      ).toBe(`gdfmt ${manifest.gdfmtVersion}`)
      expect(
        execFileSync(
          server,
          ['--stdin-filepath', resolve(workspace, 'first/example.gd')],
          {
            cwd: workspace,
            input: 'var value=1\n',
            encoding: 'utf8',
          },
        ),
      ).toBe('var value = 1\n')
    } finally {
      await rm(installedProfile, { recursive: true, force: true })
    }

    const receiptPath = resolve(dirname(vsix), 'acceptance.json')
    const receipt: unknown = JSON.parse(await readFile(receiptPath, 'utf8'))

    if (!receipt || typeof receipt !== 'object')
      throw new Error('invalid VSIX receipt')

    await writeFile(
      receiptPath,
      `${JSON.stringify({ ...receipt, extensionHostPassed: true, installedVsixPassed: true, godotToolsPassed: isGodotToolsEnabled, vscodeVersion: '1.96.4' }, null, 2)}\n`,
    )
  },
)
