import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { targets } from '../npm/build.ts'
import {
  checkRelease,
  gitRevision,
  readJson,
  repositoryRoot,
} from './project.ts'

/**
 * Checks the provenance and host evidence required for a tested VSIX.
 */
export function validateEditorReceipt(
  receipt: Record<string, unknown>,
  target: string,
  version: string,
  revision: string,
): string {
  assert.equal(receipt.schemaVersion, 1)
  assert.equal(receipt.coreVersion, version)
  assert.equal(receipt.revision, revision)
  assert.equal(receipt.cleanSource, true, 'VSIX artifacts require clean source')
  assert.equal(receipt.target, target)
  assert.equal(receipt.published, false)

  if (target === 'web') {
    assert.equal(
      receipt.webExtensionHostPassed,
      true,
      'Web Extension Host acceptance is required',
    )
    assert.equal(receipt.browser, 'chromium')
    assert.equal(receipt.crossOriginIsolated, false)
  } else {
    assert.equal(receipt.nativeSmokePassed, true)

    if (target !== 'linux-x64-musl') {
      assert.equal(receipt.extensionHostPassed, true)
      assert.equal(
        receipt.installedVsixPassed,
        true,
        'installed VSIX acceptance is required',
      )
    }
    if (target === 'linux-x64-gnu') assert.equal(receipt.godotToolsPassed, true)
  }

  const file = `gdfmt-${version}-${target}.vsix`

  assert.equal(receipt.file, file)

  return file
}

/**
 * Freezes the tested VSIX bytes, requiring Extension Host evidence on desktop
 * runners, a native CLI smoke check for Alpine, and a browser Extension Host
 * check for the independent Web package.
 */
export async function prepareEditors(
  source: string,
  destination: string,
): Promise<void> {
  const version = checkRelease()
  const revision = gitRevision()
  const extensionVersion = readJson(
    join(repositoryRoot, 'editors/vscode/package.json'),
  ).version
  const receipts: Record<string, unknown>[] = []

  await mkdir(destination, { recursive: true })

  for (const target of [...targets.map(target => target.id), 'web']) {
    const directory = join(source, `vscode-${target}`)
    const receipt = readJson(join(directory, 'acceptance.json'))

    assert.equal(receipt.extensionVersion, extensionVersion)

    const file = validateEditorReceipt(receipt, target, version, revision)
    const bytes = await readFile(join(directory, file))

    assert.equal(
      receipt.sha512,
      createHash('sha512').update(bytes).digest('hex'),
      'VSIX must match tested bytes',
    )
    await copyFile(join(directory, file), join(destination, file))
    receipts.push(receipt)
  }
  await writeFile(
    join(destination, 'editors.json'),
    `${JSON.stringify({ schemaVersion: 1, version, revision, receipts }, null, 2)}\n`,
  )
}
