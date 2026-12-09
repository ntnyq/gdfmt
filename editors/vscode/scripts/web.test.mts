import { dirname, resolve } from 'node:path'
import { runTests } from '@vscode/test-web'
import { test } from 'vitest'
import {
  packageWebExtension,
  recordExtensionHostAcceptance,
  webStagingRoot,
} from './package.mts'
import { webHost } from './test-hosts.mts'
import { runTestBundle } from './tsdown.mts'

test(
  'Web Extension Host formats virtual workspace documents',
  { timeout: 600_000 },
  async () => {
    const vsix = await packageWebExtension()
    const testPath = resolve(webStagingRoot, 'dist/web/test.js')

    runTestBundle('web', dirname(testPath))
    await runTests({
      ...webHost,
      extensionDevelopmentPath: webStagingRoot,
      extensionTestsPath: testPath,
      port: 3000,
    })
    await recordExtensionHostAcceptance(vsix, {
      webExtensionHostPassed: true,
      browser: webHost.browserType,
      crossOriginIsolated: webHost.coi,
    })
  },
)
