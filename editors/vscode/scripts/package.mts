import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createVSIX } from '@vscode/vsce'
import { targets } from '../../../scripts/npm/build.ts'
import { run } from '../../../scripts/npm/cli.ts'
import {
  checkRelease,
  gitRevision,
  isCleanReleaseSource,
  readJson,
  repositoryRoot,
} from '../../../scripts/release/project.ts'
import { stageExtension } from './stage.mts'
import { extensionRoot, runTsdown } from './tsdown.mts'

const vsixTargets: Record<string, string> = {
  'darwin-arm64': 'darwin-arm64',
  'darwin-x64': 'darwin-x64',
  'linux-x64-gnu': 'linux-x64',
  'linux-x64-musl': 'alpine-x64',
  'win32-x64-msvc': 'win32-x64',
  web: 'web',
}

const outputRoot = resolve(repositoryRoot, 'target/editors')
export const webStagingRoot: string = join(outputRoot, 'staging', 'web')

async function createExtensionVsix(
  target: string,
  version: string,
): Promise<string> {
  const staging = join(outputRoot, 'staging', target)
  const directory = join(outputRoot, target)
  const vsix = join(directory, `gdfmt-${version}-${target}.vsix`)

  await stageExtension(staging, target === 'web' ? 'web' : 'native')
  await mkdir(directory, { recursive: true })
  await createVSIX({
    cwd: staging,
    packagePath: vsix,
    target: vsixTargets[target],
    dependencies: false,
    preRelease: version.includes('-'),
  })

  return vsix
}

function writeVsixReceipt(
  vsix: string,
  receipt: Record<string, unknown>,
): Promise<void> {
  return writeFile(
    join(dirname(vsix), 'acceptance.json'),
    `${JSON.stringify(receipt, null, 2)}\n`,
  )
}

async function recordPackagedVsix(
  vsix: string,
  target: string,
  coreVersion: string,
  evidence: Record<string, boolean>,
): Promise<void> {
  const { version: extensionVersion } = readJson(
    join(extensionRoot, 'package.json'),
  )
  const bytes = await readFile(vsix)

  await writeVsixReceipt(vsix, {
    schemaVersion: 1,
    revision: gitRevision(),
    cleanSource: isCleanReleaseSource(),
    coreVersion,
    extensionVersion,
    target,
    file: basename(vsix),
    sha512: createHash('sha512').update(bytes).digest('hex'),
    ...evidence,
    published: false,
  })
}

export async function recordExtensionHostAcceptance(
  vsix: string,
  evidence: Record<string, boolean | string>,
): Promise<void> {
  const receipt = readJson(join(dirname(vsix), 'acceptance.json'))

  await writeVsixReceipt(vsix, { ...receipt, ...evidence })
}

export async function packageExtension(triple?: string): Promise<string> {
  const coreVersion = checkRelease()
  const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(
    /^host: (.+)$/m,
  )?.[1]
  const target = targets.find(target => target.triple === (triple ?? host))

  assert.ok(
    target,
    `unsupported extension target: ${triple ?? `${process.platform}-${process.arch}`}`,
  )
  runTsdown('--filter', 'desktop')
  run('cargo', [
    'build',
    '--release',
    '--locked',
    '--target',
    target.triple,
    '-p',
    'gdfmt_cli',
  ])
  const server = join(extensionRoot, 'server')

  await rm(server, { recursive: true, force: true })
  await mkdir(server, { recursive: true })
  const binary = target.os === 'win32' ? 'gdfmt.exe' : 'gdfmt'

  await copyFile(
    resolve(repositoryRoot, 'target', target.triple, 'release', binary),
    join(server, binary),
  )
  if (target.os !== 'win32') await chmod(join(server, binary), 0o755)

  const vsix = await createExtensionVsix(target.id, coreVersion)
  const isNativeSmokePassed = target.triple === host

  if (isNativeSmokePassed)
    assert.equal(
      execFileSync(join(server, binary), ['--version'], {
        encoding: 'utf8',
      }).trim(),
      `gdfmt ${coreVersion}`,
    )

  await recordPackagedVsix(vsix, target.id, coreVersion, {
    nativeSmokePassed: isNativeSmokePassed,
    extensionHostPassed: false,
  })

  return vsix
}

export async function packageWebExtension(): Promise<string> {
  const coreVersion = checkRelease()

  runTsdown('--filter', 'web-extension', '--filter', 'web-worker')
  const vsix = await createExtensionVsix('web', coreVersion)

  await recordPackagedVsix(vsix, 'web', coreVersion, {
    webExtensionHostPassed: false,
  })

  return vsix
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(
    process.argv[2] === '--web'
      ? await packageWebExtension()
      : await packageExtension(process.argv[2]),
  )
