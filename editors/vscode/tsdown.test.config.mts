import { defineConfig } from 'tsdown'
import manifest from './package.json' with { type: 'json' }
import { desktopBundle, webBundle } from './tsdown.config.mts'

const marketplaceVersions = {
  EXPECTED_CORE_VERSION: JSON.stringify(manifest.gdfmtVersion),
  EXPECTED_EXTENSION_VERSION: JSON.stringify(manifest.version),
}

export default defineConfig([
  {
    ...desktopBundle,
    entry: { test: 'tests/extension.ts' },
    name: 'desktop',
  },
  {
    ...webBundle,
    entry: { test: 'tests/web/extension.ts' },
    name: 'web',
  },
  {
    ...desktopBundle,
    define: { ...marketplaceVersions, EXPECTED_UI_KIND: '1' },
    entry: { test: 'tests/marketplace.ts' },
    name: 'marketplace-desktop',
  },
  {
    ...webBundle,
    define: { ...marketplaceVersions, EXPECTED_UI_KIND: '2' },
    entry: { test: 'tests/marketplace.ts' },
    name: 'marketplace-web',
  },
])
