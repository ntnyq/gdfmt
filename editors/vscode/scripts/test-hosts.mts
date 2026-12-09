import { resolve } from 'node:path'
import { repositoryRoot } from '../../../scripts/release/project.ts'

export const desktopHost = {
  version: '1.96.4',
  cachePath: resolve(repositoryRoot, '.vscode-test'),
}

export const webHost = {
  browserType: 'chromium',
  headless: true,
  coi: false,
  quality: 'stable',
  commit: 'cd4ee3b1c348a13bafd8f9ad8060705f6d4b9cba',
  testRunnerDataDir: resolve(repositoryRoot, 'target/vscode-web-test/runtime'),
} as const
