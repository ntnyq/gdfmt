import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  runTests as runDesktopTests,
  runVSCodeCommand,
} from '@vscode/test-electron'
import { runTests as runWebTests } from '@vscode/test-web'
import { assert, expect, test } from 'vitest'
import { readJson, repositoryRoot } from '../../../scripts/release/project.ts'
import { extensionRoot, runTsdown } from './tsdown.mts'

test.skipIf(process.env.GDFMT_MARKETPLACE_WEB === undefined)(
  'installed Marketplace extension formats in the selected Extension Host',
  { timeout: 600_000 },
  async () => {
    const web = process.env.GDFMT_MARKETPLACE_WEB === '1'
    const upgradeFrom = process.env.GDFMT_MARKETPLACE_UPGRADE_FROM || undefined

    assert.isOk(
      !web || !upgradeFrom,
      'upgrade acceptance requires a desktop host',
    )

    if (upgradeFrom) expect(upgradeFrom).toMatch(/^\d+\.\d+\.\d+$/)

    const manifest = readJson(resolve(extensionRoot, 'package.json'))
    const version = '1.96.4'
    const cachePath = resolve(repositoryRoot, '.vscode-test')
    const profile = await mkdtemp(join(tmpdir(), 'gdfmt-gallery-'))
    const driver = join(profile, 'test-extension')
    const testPath = join(driver, web ? 'test.js' : 'test.cjs')

    await mkdir(driver)
    await writeFile(
      join(driver, 'package.json'),
      JSON.stringify({
        name: 'gdfmt-marketplace-tests',
        publisher: 'gdfmt-tests',
        version: '0.0.0',
        engines: { vscode: '^1.96.0' },
        main: './empty.cjs',
        browser: './empty.cjs',
      }),
    )
    await writeFile(join(driver, 'empty.cjs'), 'exports.activate = () => {}\n')
    runTsdown(
      '--config',
      'tsdown.test.config.mts',
      '--filter',
      web ? 'marketplace-web' : 'marketplace-desktop',
      '--out-dir',
      driver,
    )
    const report: Record<string, unknown> = {
      schemaVersion: 1,
      checkedAt: new Date().toISOString(),
      extensionVersion: manifest.version,
      coreVersion: manifest.gdfmtVersion,
      vscodeVersion: version,
      source: 'gallery',
      web,
      upgradeFrom,
    }

    try {
      if (web) {
        await runWebTests({
          browserType: 'chromium',
          // test-web documents this flag for external resources from its local host.
          // It applies only to this disposable browser, not the normal Web CI suite.
          browserOptions: ['--disable-web-security'],
          headless: true,
          coi: false,
          quality: 'stable',
          commit: 'cd4ee3b1c348a13bafd8f9ad8060705f6d4b9cba',
          extensionDevelopmentPath: driver,
          extensionTestsPath: testPath,
          extensionIds: [{ id: 'ntnyq.gdfmt', preRelease: false }],
          port: 3001,
          testRunnerDataDir: resolve(
            repositoryRoot,
            'target/vscode-web-test/runtime',
          ),
        })
        report.crossOriginIsolated = false
        report.browser = 'chromium'
        report.webSecurityDisabled = true
      } else {
        const extensions = join(profile, 'extensions')
        const profileArgs = [
          '--extensions-dir',
          extensions,
          '--user-data-dir',
          join(profile, 'user-data'),
        ]
        const command = (args: string[]) =>
          runVSCodeCommand([...args, ...profileArgs], {
            version,
            cachePath,
            timeout: 60_000,
          })

        if (upgradeFrom) {
          await command([
            '--install-extension',
            `ntnyq.gdfmt@${upgradeFrom}`,
            '--pre-release',
            '--force',
          ])
          const before = await command(['--list-extensions', '--show-versions'])

          expect(before.stdout.split(/\r?\n/)).toContain(
            `ntnyq.gdfmt@${upgradeFrom}`,
          )
        }

        // The unversioned Gallery request exercises the default stable install/update route.
        await command(['--install-extension', 'ntnyq.gdfmt', '--force'])
        const listed = await command(['--list-extensions', '--show-versions'])

        expect(listed.stdout.split(/\r?\n/)).toContain(
          `ntnyq.gdfmt@${manifest.version}`,
        )
        const candidates = (await readdir(extensions)).filter(name =>
          name.startsWith(`ntnyq.gdfmt-${manifest.version}`),
        )

        expect(candidates.length).toBe(1)
        const installed = join(extensions, candidates[0])
        const installedManifest = readJson(join(installed, 'package.json'))

        expect(installedManifest.gdfmtVersion).toBe(manifest.gdfmtVersion)
        const metadata = installedManifest.__metadata

        assert.isOk(
          metadata && typeof metadata === 'object' && 'source' in metadata,
        )
        expect(metadata.source).toBe('gallery')
        assert.isOk('isPreReleaseVersion' in metadata)
        expect(metadata.isPreReleaseVersion).toBe(false)
        const server = join(
          installed,
          'server',
          process.platform === 'win32' ? 'gdfmt.exe' : 'gdfmt',
        )

        expect(
          execFileSync(server, ['--version'], { encoding: 'utf8' }).trim(),
        ).toBe(`gdfmt ${manifest.gdfmtVersion}`)
        report.serverSha256 = createHash('sha256')
          .update(await readFile(server))
          .digest('hex')
        await runDesktopTests({
          version,
          cachePath,
          timeout: 90_000,
          extensionDevelopmentPath: driver,
          extensionTestsPath: testPath,
          launchArgs: [
            ...profileArgs,
            '--skip-welcome',
            '--skip-release-notes',
            '--disable-workspace-trust',
          ],
        })
        report.target = `${process.platform}-${process.arch}`
      }

      report.passed = true
      const reportDirectory = resolve(repositoryRoot, 'target/marketplace')

      await mkdir(reportDirectory, { recursive: true })
      const name = web ? 'web' : upgradeFrom ? 'upgrade' : 'desktop'

      await writeFile(
        join(reportDirectory, `${name}-acceptance.json`),
        `${JSON.stringify(report, null, 2)}\n`,
      )
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  },
)
