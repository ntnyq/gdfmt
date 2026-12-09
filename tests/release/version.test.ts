import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, test } from 'vitest'
import {
  checkRelease,
  compareVersions,
  privateCrates,
  publicCrates,
  readObject,
  releaseChannel,
  repositoryRoot,
  validateVersion,
  workspaceVersion,
} from '../../scripts/release/project.ts'
import {
  planVersionUpdate,
  updateVersion,
} from '../../scripts/release/version.ts'

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'gdfmt-version-'))

  for (const file of [
    'Cargo.toml',
    'Cargo.lock',
    'pnpm-lock.yaml',
    'LICENSE',
    'LICENSE-THIRD-PARTY',
    'crates/gdfmt_parser/LICENSE-THIRD-PARTY',
    'packages/gdfmt/package.json',
    'packages/wasm/package.json',
    'editors/vscode/package.json',
    'packages/gdfmt/src/targets.json',
  ]) {
    const destination = join(root, file)

    mkdirSync(join(destination, '..'), { recursive: true })
    copyFileSync(join(repositoryRoot, file), destination)
  }
  for (const name of [...publicCrates, ...privateCrates]) {
    const directory = name === 'xtask' ? 'xtask' : `crates/${name}`

    mkdirSync(join(root, directory, 'src'), { recursive: true })
    copyFileSync(
      join(repositoryRoot, directory, 'Cargo.toml'),
      join(root, directory, 'Cargo.toml'),
    )

    if (publicCrates.includes(name))
      copyFileSync(
        join(repositoryRoot, 'LICENSE'),
        join(root, directory, 'LICENSE'),
      )

    writeFileSync(join(root, directory, 'src/lib.rs'), '')
    writeFileSync(join(root, directory, 'src/main.rs'), 'fn main() {}\n')
  }

  return root
}

test('version update synchronizes every public and private Rust package, dependency and npm platform', () => {
  const root = fixture()

  try {
    const before = checkRelease(root)
    const currentMajor = before.split('.')[0]
    const next = `${BigInt(currentMajor) + 1n}.0.0-alpha.0`
    const rootManifest = readFileSync(
      join(repositoryRoot, 'package.json'),
      'utf8',
    )

    updateVersion(root, next)
    expect(checkRelease(root, `v${next}`)).toBe(next)
    expect(() => checkRelease(root, `v${before}`)).toThrow(/release tag/)
    expect(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).toBe(
      rootManifest,
    )
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(
      readFileSync(join(repositoryRoot, 'pnpm-lock.yaml'), 'utf8'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dry-run and invalid versions never modify release files', () => {
  const root = fixture()

  try {
    const current = checkRelease(root)
    const path = join(root, 'Cargo.toml')
    const original = readFileSync(path, 'utf8')

    updateVersion(root, '999.0.0', true)
    expect(readFileSync(path, 'utf8')).toBe(original)

    for (const version of [
      'v1.0.0',
      '1.0',
      '01.0.0',
      '1.0.0-alpha.01',
      '1.0.0+build',
      '1.0.0;echo x',
      current,
      '0.0.0',
    ])
      expect(() => planVersionUpdate(root, version)).toThrow()

    expect(readFileSync(path, 'utf8')).toBe(original)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('version updates target workspace.package and preserve unrelated versions', () => {
  const root = fixture()

  try {
    const current = checkRelease(root)
    const next = '999.0.0-rc.1'
    const cargoPath = join(root, 'Cargo.toml')
    const comment = `# version = "${current}"\n# [workspace.package]\n`

    writeFileSync(cargoPath, comment + readFileSync(cargoPath, 'utf8'))
    const editorPath = join(root, 'editors/vscode/package.json')
    const editorVersion = readObject(
      JSON.parse(readFileSync(editorPath, 'utf8')),
    ).version
    const plan = planVersionUpdate(root, next)
    const cargo = plan.get(cargoPath)

    assert.isOk(cargo)
    assert.isOk(cargo.startsWith(comment))
    expect(workspaceVersion(cargo)).toBe(next)
    const originals = new Map(
      [...plan.keys()].map(path => [path, readFileSync(path, 'utf8')]),
    )

    updateVersion(root, next, true)

    for (const [path, text] of originals)
      expect(readFileSync(path, 'utf8')).toBe(text)

    updateVersion(root, next)
    expect(checkRelease(root, `v${next}`)).toBe(next)
    const editor = readObject(JSON.parse(readFileSync(editorPath, 'utf8')))

    expect(editor.version).toBe(editorVersion)
    expect(editor.gdfmtVersion).toBe(next)
    expect(
      readObject(
        JSON.parse(
          readFileSync(join(root, 'packages/wasm/package.json'), 'utf8'),
        ),
      ).version,
    ).toBe(next)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('release checks reject invalid Marketplace versions and host/core version drift', () => {
  const root = fixture()

  try {
    const path = join(root, 'editors/vscode/package.json')
    const original = readFileSync(path, 'utf8')
    const manifest = readObject(JSON.parse(original))

    for (const version of [
      '01.0.0',
      '0.01.0',
      '0.0.01',
      '9007199254740992.0.0',
    ]) {
      writeFileSync(path, JSON.stringify({ ...manifest, version }))
      expect(() => checkRelease(root)).toThrow(/SemVer/)
    }

    writeFileSync(
      path,
      JSON.stringify({ ...manifest, gdfmtVersion: '999.0.0' }),
    )
    expect(() => checkRelease(root)).toThrow(/VS Code\/core version mismatch/)
    writeFileSync(path, original)
    const wasmPath = join(root, 'packages/wasm/package.json')
    const wasm = readObject(JSON.parse(readFileSync(wasmPath, 'utf8')))

    writeFileSync(wasmPath, JSON.stringify({ ...wasm, version: '999.0.0' }))
    expect(() => checkRelease(root)).toThrow(/Cargo\/WASM version mismatch/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('release checks reject inconsistent optional dependencies and unsafe publish configuration', () => {
  const root = fixture()

  try {
    const path = join(root, 'packages/gdfmt/package.json')
    const original = readFileSync(path, 'utf8')
    const manifest = readObject(JSON.parse(original))

    manifest.optionalDependencies = {
      ...readObject(manifest.optionalDependencies),
      '@gdfmt/darwin-arm64': '9.9.9',
    }
    writeFileSync(path, JSON.stringify(manifest))
    expect(() => checkRelease(root)).toThrow(/platform packages/)
    expect(() => updateVersion(root, '999.0.0')).toThrow(/platform packages/)
    writeFileSync(path, original)
    writeFileSync(
      path,
      JSON.stringify({
        ...readObject(JSON.parse(original)),
        repository: {
          type: 'git',
          url: 'git+https://github.com/example/wrong.git',
        },
      }),
    )
    expect(() => checkRelease(root)).toThrow(/Trusted Publisher repository/)
    writeFileSync(path, original)
    const cargo = join(root, 'crates/gdfmt_text/Cargo.toml')

    writeFileSync(
      cargo,
      readFileSync(cargo, 'utf8').replace(
        'publish = ["crates-io"]',
        'publish = false',
      ),
    )
    expect(() => checkRelease(root)).toThrow(/must only publish/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('SemVer channels and precedence handle prereleases and numeric identifiers', () => {
  const versions = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.2',
    '1.0.0-alpha.10',
    '1.0.0-beta',
    '1.0.0-rc.1',
    '1.0.0',
    '1.0.1',
    '2.0.0',
  ]

  for (let index = 1; index < versions.length; index++) {
    expect(compareVersions(versions[index - 1], versions[index])).toBe(-1)
    expect(compareVersions(versions[index], versions[index - 1])).toBe(1)
  }

  expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
  expect(releaseChannel('1.0.0-rc.1')).toBe('next')
  expect(releaseChannel('1.0.0')).toBe('latest')
  expect(() => validateVersion('1.0.0+build')).toThrow()
  expect(() => validateVersion('9007199254740992.0.0')).toThrow()
})
