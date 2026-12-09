import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    web: { type: 'boolean', default: false },
    'upgrade-from': { type: 'string' },
  },
})

const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(
      new URL('vitest.mjs', import.meta.resolve('vitest/package.json')),
    ),
    'run',
    'scripts/marketplace.test.mts',
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      GDFMT_MARKETPLACE_WEB: values.web ? '1' : '0',
      GDFMT_MARKETPLACE_UPGRADE_FROM: values['upgrade-from'] ?? '',
    },
  },
)

if (result.error) throw result.error
process.exitCode = result.status ?? 1
