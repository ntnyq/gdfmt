import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { runTests } from '@vscode/test-web'
import { assert, test } from 'vitest'
import { repositoryRoot } from '../../../scripts/release/project.ts'
import { packageWebExtension, webStagingRoot } from './package-web.mts'
import { runTsdown } from './tsdown.mts'

test(
  'Web Extension Host formats virtual workspace documents',
  { timeout: 600_000 },
  async () => {
    const vsix = await packageWebExtension()
    const testPath = resolve(webStagingRoot, 'dist/web/test.js')

    runTsdown(
      '--config',
      'tsdown.test.config.mts',
      '--filter',
      'web',
      '--out-dir',
      dirname(testPath),
    )
    await runTests({
      browserType: 'chromium',
      headless: true,
      coi: false,
      quality: 'stable',
      commit: 'cd4ee3b1c348a13bafd8f9ad8060705f6d4b9cba',
      extensionDevelopmentPath: webStagingRoot,
      extensionTestsPath: testPath,
      port: 3000,
      testRunnerDataDir: resolve(
        repositoryRoot,
        'target/vscode-web-test/runtime',
      ),
    })
    const receiptPath = resolve(dirname(vsix), 'acceptance.json')
    const receipt: unknown = JSON.parse(await readFile(receiptPath, 'utf8'))

    assert.isOk(receipt && typeof receipt === 'object')
    await writeFile(
      receiptPath,
      `${JSON.stringify({ ...receipt, webExtensionHostPassed: true, browser: 'chromium', crossOriginIsolated: false }, null, 2)}\n`,
    )
  },
)
