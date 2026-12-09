import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
import { metadata, targets } from '../../scripts/npm/build.ts'
import { verifyArtifacts } from '../../scripts/npm/verify-artifacts.ts'
import {
  prepareRelease,
  validateFrozenRelease,
} from '../../scripts/release/artifacts.ts'
import {
  gitRevision,
  publicCrates,
  privateCrates,
  readJson,
  readObject,
  repositoryRoot,
} from '../../scripts/release/project.ts'
import { publishNpm } from '../../scripts/release/publish-npm.ts'
import type { NpmOperations } from '../../scripts/release/publish-npm.ts'
import { registryJson } from '../../scripts/release/registry.ts'

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Synthetic archives exercise release guards, never native code or a real registry.
 */
function fixture(): { directory: string; matrix: string; frozen: string } {
  const directory = mkdtempSync(join(tmpdir(), 'gdfmt-artifacts-'))
  const matrix = join(directory, 'matrix')
  const frozen = join(directory, 'frozen')
  const staging = join(directory, 'staging')

  mkdirSync(join(staging, 'package'), { recursive: true })
  const root = join(directory, `gdfmt-${metadata.version}.tgz`)

  writeJson(join(staging, 'package/package.json'), metadata)
  execFileSync('tar', ['-czf', root, '-C', staging, 'package'])

  for (const target of targets) {
    for (const node of ['22.13.0', '24.0.0', '26.0.0']) {
      const destination = join(matrix, `npm-${target.id}-${node}`)

      mkdirSync(destination, { recursive: true })
      copyFileSync(root, join(destination, `gdfmt-${metadata.version}.tgz`))
      const native = join(
        destination,
        `gdfmt-${target.id}-${metadata.version}.tgz`,
      )

      writeJson(join(staging, 'package/package.json'), {
        name: `@gdfmt/${target.id}`,
        version: metadata.version,
        os: [target.os],
        cpu: [target.cpu],
        ...(target.libc ? { libc: [target.libc] } : {}),
      })
      writeFileSync(
        join(staging, 'package/gdfmt.node'),
        `synthetic fixture for ${target.id}/${node}`,
      )
      execFileSync('tar', ['-czf', native, '-C', staging, 'package'])
      writeJson(join(destination, 'acceptance.json'), {
        revision: gitRevision(),
        cleanSource: true,
        passed: true,
        published: false,
        version: metadata.version,
        target: target.id,
        triple: target.triple,
        node: `v${node}`,
        tests: 8,
        rootSha512: createHash('sha512')
          .update(readFileSync(root))
          .digest('hex'),
        nativeSha512: createHash('sha512')
          .update(readFileSync(native))
          .digest('hex'),
      })
    }
  }

  const wasmDirectory = join(matrix, 'npm-wasm')

  mkdirSync(wasmDirectory, { recursive: true })
  writeJson(
    join(staging, 'package/package.json'),
    readJson(join(repositoryRoot, 'packages/wasm/package.json')),
  )
  const wasmFile = `gdfmt-wasm-${metadata.version}.tgz`

  execFileSync('tar', [
    '-czf',
    join(wasmDirectory, wasmFile),
    '-C',
    staging,
    'package',
  ])
  writeJson(join(wasmDirectory, 'acceptance.json'), {
    schemaVersion: 1,
    revision: gitRevision(),
    cleanSource: true,
    version: metadata.version,
    tarball: wasmFile,
    sha512: createHash('sha512')
      .update(readFileSync(join(wasmDirectory, wasmFile)))
      .digest('hex'),
    fixtureCases: 1,
    browser: { crossOriginIsolated: false },
    passed: true,
    published: false,
  })

  return { directory, matrix, frozen }
}

function fakePublisher(frozen: string): {
  operations: NpmOperations
  writes: string[]
  versions: Map<string, Record<string, unknown>>
  channels: Map<string, string>
} {
  const release = validateFrozenRelease(frozen)
  const writes: string[] = []
  const versions = new Map<string, Record<string, unknown>>()
  const channels = new Map<string, string>()
  const operations: NpmOperations = {
    version: async name => versions.get(name),
    package: async name => ({
      'dist-tags': { [release.channel]: channels.get(name) },
    }),
    publish: entry => {
      writes.push(`publish:${entry.name}`)
      versions.set(entry.name, { dist: { integrity: entry.integrity } })
    },
    wait: async (name, _version, integrity) => {
      expect(readObject(versions.get(name)?.dist).integrity).toBe(integrity)
      writes.push(`verified:${name}`)
    },
    promote: (name, version) => {
      writes.push(`promote:${name}`)
      channels.set(name, version)
    },
    waitChannel: async (name, _channel, version) => {
      expect(channels.get(name)).toBe(version)
    },
    verifyConsumer: () => {
      writes.push('consumer')
    },
  }

  return { operations, writes, versions, channels }
}

test('complete matrices freeze exactly seven packages and reject missing, changed and foreign receipts', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const release = validateFrozenRelease(files.frozen)

    expect(release.packages.length).toBe(7)
    const receiptPath = join(
      files.matrix,
      `npm-${targets[0].id}-26.0.0/acceptance.json`,
    )
    const original = readFileSync(receiptPath, 'utf8')
    const receipt = readObject(JSON.parse(original))

    writeJson(receiptPath, { ...receipt, revision: '0'.repeat(40) })
    await expect(verifyArtifacts(files.matrix)).rejects.toThrow(
      /release commit/,
    )
    writeFileSync(receiptPath, original)
    writeJson(receiptPath, { ...receipt, cleanSource: false })
    await expect(verifyArtifacts(files.matrix)).rejects.toThrow(/clean source/)
    writeFileSync(receiptPath, original)
    rmSync(receiptPath)
    await expect(prepareRelease(files.matrix, files.frozen)).rejects.toThrow(
      /ENOENT/,
    )
    writeFileSync(join(files.frozen, release.packages[0].file), 'changed bytes')
    expect(() => validateFrozenRelease(files.frozen)).toThrow(
      /frozen tarball changed/,
    )
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('recovery validates artifacts against the explicit clean source commit rather than the tooling commit', async () => {
  const files = fixture()
  const source = join(files.directory, 'source')

  try {
    await prepareRelease(files.matrix, files.frozen)
    execFileSync('git', [
      'clone',
      '--shared',
      '--quiet',
      repositoryRoot,
      source,
    ])
    const manifests = [
      'Cargo.toml',
      'Cargo.lock',
      'packages/gdfmt/package.json',
      'packages/wasm/package.json',
      'editors/vscode/package.json',
      ...[...publicCrates, ...privateCrates].map(
        name => `${name === 'xtask' ? 'xtask' : `crates/${name}`}/Cargo.toml`,
      ),
    ]

    for (const file of manifests) {
      mkdirSync(join(source, file, '..'), { recursive: true })
      copyFileSync(join(repositoryRoot, file), join(source, file))
    }

    mkdirSync(join(source, 'crates/gdfmt_wasm/src'), { recursive: true })
    writeFileSync(join(source, 'crates/gdfmt_wasm/src/lib.rs'), '')
    execFileSync('git', ['add', '--all'], { cwd: source })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Release test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Frozen source fixture',
      ],
      { cwd: source },
    )
    const manifestPath = join(files.frozen, 'release.json')
    const manifest = readObject(JSON.parse(readFileSync(manifestPath, 'utf8')))
    const revision = gitRevision(source)

    writeJson(manifestPath, {
      ...manifest,
      revision,
      matrix: { ...readObject(manifest.matrix), revision },
      wasm: { ...readObject(manifest.wasm), revision },
    })
    expect(validateFrozenRelease(files.frozen, source).revision).toBe(revision)
    expect(() => validateFrozenRelease(files.frozen)).toThrow()
    writeFileSync(join(source, 'untracked'), 'dirty source')
    await expect(
      publishNpm(files.frozen, true, undefined, source),
    ).rejects.toThrow(/clean checkout/)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('npm plans never write, publishes platforms first, and only promotes a complete set', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const fake = fakePublisher(files.frozen)

    await publishNpm(files.frozen, false, fake.operations)
    expect(fake.writes.length).toBe(0)
    await publishNpm(files.frozen, true, fake.operations)
    const publishes = fake.writes.filter(value => value.startsWith('publish:'))

    expect(publishes.length).toBe(7)
    expect(publishes.at(-1)).toBe(`publish:${metadata.name}`)
    assert.isOk(
      fake.writes.indexOf('promote:@gdfmt/darwin-arm64') >
        fake.writes.indexOf('consumer'),
    )
    expect(fake.writes.at(-1)).toBe(`promote:${metadata.name}`)
    fake.writes.length = 0
    await publishNpm(files.frozen, true, fake.operations)
    expect(fake.writes.some(value => value.startsWith('publish:'))).toBe(false)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('WASM release guards reject dirty, foreign and changed browser artifacts', async () => {
  const files = fixture()

  try {
    const path = join(files.matrix, 'npm-wasm/acceptance.json')
    const receipt = readJson(path)

    writeJson(path, { ...receipt, cleanSource: false })
    await expect(prepareRelease(files.matrix, files.frozen)).rejects.toThrow(
      /clean source/,
    )
    writeJson(path, { ...receipt, revision: '0'.repeat(40) })
    await expect(prepareRelease(files.matrix, files.frozen)).rejects.toThrow(
      /release commit/,
    )
    writeJson(path, receipt)
    writeFileSync(
      join(files.matrix, 'npm-wasm', `gdfmt-wasm-${metadata.version}.tgz`),
      'changed bytes',
    )
    await expect(prepareRelease(files.matrix, files.frozen)).rejects.toThrow(
      /tested bytes/,
    )
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('legacy six-package frozen releases remain recoverable against their original source', async () => {
  const files = fixture()
  const legacyMetadata = {
    ...metadata,
    engines: { node: '^22.13.0 || ^24.0.0' },
  }
  const source = join(files.directory, 'original-source')

  try {
    await prepareRelease(files.matrix, files.frozen)
    execFileSync('git', [
      'clone',
      '--shared',
      '--quiet',
      repositoryRoot,
      source,
    ])

    // A version bump may still be uncommitted. Match the synthetic archives to
    // their source manifests instead of inheriting the clone's older version.
    for (const file of [
      'Cargo.toml',
      'Cargo.lock',
      'packages/gdfmt/package.json',
      'editors/vscode/package.json',
      ...[...publicCrates, ...privateCrates]
        .filter(name => name !== 'gdfmt_wasm')
        .map(
          name => `${name === 'xtask' ? 'xtask' : `crates/${name}`}/Cargo.toml`,
        ),
    ]) {
      mkdirSync(join(source, file, '..'), { recursive: true })
      copyFileSync(join(repositoryRoot, file), join(source, file))
    }

    writeJson(join(source, 'packages/gdfmt/package.json'), legacyMetadata)
    // Model the original source contract without the optional WASM host.
    rmSync(join(source, 'crates/gdfmt_wasm'), { recursive: true, force: true })
    rmSync(join(source, 'packages/wasm'), { recursive: true, force: true })
    // Recovery reads workspace metadata without resolving registry dependencies,
    // so the fixture can retain the lockfile without requiring a Cargo cache.
    execFileSync('git', ['add', '--all'], { cwd: source })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Release test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Legacy release source',
      ],
      { cwd: source },
    )
    const path = join(files.frozen, 'release.json')
    const manifest = readJson(path)

    assert.isOk(Array.isArray(manifest.packages))
    delete manifest.wasm
    manifest.revision = gitRevision(source)
    manifest.matrix = {
      ...readObject(manifest.matrix),
      revision: manifest.revision,
    }
    const packages = manifest.packages
      .map(readObject)
      .filter(entry => entry.name !== '@gdfmt/wasm')

    manifest.packages = packages
    const rootFile = `gdfmt-${metadata.version}.tgz`
    const staging = join(files.directory, 'staging')

    writeJson(join(staging, 'package/package.json'), legacyMetadata)
    execFileSync('tar', [
      '-czf',
      join(files.frozen, rootFile),
      '-C',
      staging,
      'package/package.json',
    ])
    const rootDigest = createHash('sha512')
      .update(readFileSync(join(files.frozen, rootFile)))
      .digest()
    const root = packages.find(entry => entry.file === rootFile)

    assert.isOk(root)
    root.integrity = `sha512-${rootDigest.toString('base64')}`
    const matrix = readObject(manifest.matrix)

    assert.isOk(Array.isArray(matrix.receipts))
    const receipts = matrix.receipts
      .map(readObject)
      .filter(receipt => receipt.node !== 'v26.0.0')
    const rootSha512 = rootDigest.toString('hex')

    for (const receipt of receipts) receipt.rootSha512 = rootSha512

    matrix.receipts = receipts
    manifest.matrix = matrix
    writeJson(path, manifest)
    expect(validateFrozenRelease(files.frozen, source).packages.length).toBe(6)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('npm integrity conflicts, newer channels and platform failures prevent root publication', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const fake = fakePublisher(files.frozen)

    fake.versions.set(metadata.name, { dist: { integrity: 'sha512-conflict' } })
    await expect(
      publishNpm(files.frozen, true, fake.operations),
    ).rejects.toThrow(/registry integrity differs/)
    expect(fake.writes.length).toBe(0)
    fake.versions.clear()
    await expect(
      publishNpm(files.frozen, true, {
        ...fake.operations,
        package: async () => ({
          'dist-tags': { next: '999.0.0', latest: '999.0.0' },
        }),
      }),
    ).rejects.toThrow(/backwards/)
    expect(fake.writes.length).toBe(0)
    await expect(
      publishNpm(files.frozen, true, {
        ...fake.operations,
        wait: async () => {
          throw new Error('platform unavailable')
        },
      }),
    ).rejects.toThrow(/platform unavailable/)
    expect(fake.writes.includes(`publish:${metadata.name}`)).toBe(false)
    expect(fake.writes.some(value => value.startsWith('promote:'))).toBe(false)
    fake.writes.length = 0
    fake.versions.clear()
    await expect(
      publishNpm(files.frozen, true, {
        ...fake.operations,
        verifyConsumer: async () => {
          throw new Error('consumer failed')
        },
      }),
    ).rejects.toThrow(/consumer failed/)
    expect(fake.writes.some(value => value.startsWith('promote:'))).toBe(false)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('only registry 404 responses are treated as a missing version', async () => {
  const response =
    (status: number): typeof fetch =>
    async () =>
      new Response('{}', { status })

  expect(
    await registryJson('https://example.invalid/package', response(404)),
  ).toBe(undefined)

  for (const status of [401, 403, 429, 500])
    await expect(
      registryJson(
        'https://example.invalid/package',
        response(status),
        async () => {},
      ),
    ).rejects.toThrow(/registry request failed/)
})

test('a newer platform channel or channel changes during uploads cannot be rolled back', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const fake = fakePublisher(files.frozen)

    fake.channels.set('@gdfmt/darwin-arm64', '999.0.0')
    await expect(
      publishNpm(files.frozen, true, fake.operations),
    ).rejects.toThrow(/backwards/)
    expect(fake.writes.length).toBe(0)
    fake.channels.clear()
    await expect(
      publishNpm(files.frozen, true, {
        ...fake.operations,
        verifyConsumer: () => {
          fake.channels.set('@gdfmt/darwin-arm64', '999.0.0')
        },
      }),
    ).rejects.toThrow(/backwards/)
    expect(fake.writes.some(value => value.startsWith('promote:'))).toBe(false)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('npm resumes a partially promoted set without uploading or rewriting completed channels', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const fake = fakePublisher(files.frozen)
    const failed = '@gdfmt/win32-x64-msvc'

    await expect(
      publishNpm(files.frozen, true, {
        ...fake.operations,
        promote: (name, version, channel) => {
          if (name === failed) throw new Error('temporary promotion failure')
          fake.operations.promote(name, version, channel)
        },
      }),
    ).rejects.toThrow(AggregateError)
    expect(fake.channels.has(metadata.name)).toBe(false)
    fake.writes.length = 0
    await publishNpm(files.frozen, true, {
      ...fake.operations,
      wait: async () =>
        assert.fail(
          'existing immutable versions were already verified during preflight',
        ),
    })
    expect(
      fake.writes.filter(value => value.startsWith('promote:')),
    ).toStrictEqual([
      `promote:${failed}`,
      'promote:@gdfmt/wasm',
      `promote:${metadata.name}`,
    ])
    expect(fake.writes.some(value => value.startsWith('publish:'))).toBe(false)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('npm confirms a committed upload even when the publishing CLI reports an error', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const fake = fakePublisher(files.frozen)

    await publishNpm(files.frozen, true, {
      ...fake.operations,
      publish: (entry, directory) => {
        fake.operations.publish(entry, directory)
        throw new Error('connection lost after upload')
      },
    })
    expect(
      fake.writes.filter(value => value.startsWith('publish:')).length,
    ).toBe(7)
    expect(fake.writes.at(-1)).toBe(`promote:${metadata.name}`)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})

test('asynchronous registry processing overlaps platforms and gates root on visible platforms', async () => {
  const files = fixture()

  try {
    await prepareRelease(files.matrix, files.frozen)
    const fake = fakePublisher(files.frozen)
    const availableAt = new Map<string, number>()
    const verified = new Set<string>()
    let time = 0
    const latency = 180_000

    await publishNpm(files.frozen, true, {
      ...fake.operations,
      publish: entry => {
        if (entry.name === metadata.name) expect(verified.size).toBe(6)
        availableAt.set(entry.name, time + latency)
        fake.operations.publish(entry, files.frozen)
      },
      wait: async (name, version, integrity) => {
        const visible = availableAt.get(name)

        assert.isOk(visible !== undefined)
        time = Math.max(time, visible)
        await fake.operations.wait(name, version, integrity)
        verified.add(name)
      },
    })
    expect(time).toBe(2 * latency)
    expect(verified.size).toBe(7)
  } finally {
    rmSync(files.directory, { recursive: true, force: true })
  }
})
