import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, expect, test, vi } from 'vitest'
import {
  checkGdtoolkitRejection,
  classify,
  compareWithGdtoolkit,
  digest,
  parseProject,
  prepare,
  type Project,
  type TokenFacts,
} from '../../scripts/project-trials/run.ts'

function project(overrides: Record<string, unknown> = {}): Project {
  return parseProject({
    id: 'example',
    repository: 'https://github.com/example/project',
    commit: 'a'.repeat(40),
    files: [{ path: 'main.gd', sha256: digest('var value = 1\n') }],
    sourceRejections: {},
    gdtoolkitRejections: {},
    ...overrides,
  })
}

async function withCache(
  run: (cache: string, source: string) => Promise<void>,
): Promise<void> {
  const cache = await mkdtemp(resolve(tmpdir(), 'gdfmt-trial-test-'))
  const source = resolve(cache, 'sources/example/main.gd')

  try {
    await mkdir(resolve(cache, 'sources/example'), { recursive: true })
    await writeFile(source, 'var value = 1\n')
    await run(cache, source)
  } finally {
    await rm(cache, { recursive: true, force: true })
  }
}

test('modified cached source fails before any formatter runs', async () => {
  await withCache(async (cache, source) => {
    await writeFile(source, 'var value = 2\n')
    await expect(prepare(project(), cache, false)).rejects.toThrow(
      /cached source hash mismatch/,
    )
  })
})

test('cache preserves BOM and CRLF bytes and rejects extra scripts', async () => {
  await withCache(async (cache, source) => {
    const text = '\ufeffvar value = 1\r\n'

    await writeFile(source, text)
    const pinned = project({
      files: [{ path: 'main.gd', sha256: digest(text) }],
    })

    expect((await prepare(pinned, cache, false))['main.gd']).toBe(text)
    await writeFile(resolve(cache, 'sources/example/extra.gd'), 'pass\n')
    await expect(prepare(pinned, cache, false)).rejects.toThrow(
      /script inventory mismatch/,
    )
  })
})

test('offline cache misses never download implicitly', async () => {
  await withCache(async (cache, source) => {
    await rm(source)
    await expect(prepare(project(), cache, false)).rejects.toThrow(
      /use --fetch/,
    )
  })
})

test('downloads are hash checked before being cached', async ({
  onTestFinished,
}) => {
  const fetch = vi.spyOn(globalThis, 'fetch')

  onTestFinished(() => {
    fetch.mockRestore()
  })
  await withCache(async (cache, source) => {
    await rm(source)
    fetch.mockResolvedValueOnce(new Response('var value = 2\n'))
    await expect(prepare(project(), cache, true)).rejects.toThrow(
      /download hash mismatch/,
    )
    expect(existsSync(source)).toBe(false)
    fetch.mockResolvedValueOnce(new Response('var value = 1\n'))
    expect((await prepare(project(), cache, true))['main.gd']).toBe(
      'var value = 1\n',
    )
  })
})

test('CLI help works without a Python environment or Godot binary', () => {
  const runner = fileURLToPath(
    new URL('../../scripts/project-trials/run.ts', import.meta.url),
  )
  const help = spawnSync(
    process.execPath,
    ['--import', 'tsx', runner, '--help'],
    { encoding: 'utf8' },
  )

  expect(help.error).toBeUndefined()
  expect(help.status, help.stderr).toBe(0)
  expect(help.stdout).toMatch(/--godot/)
  expect(help.stdout).toMatch(/--python/)
  expect(help.stdout).toMatch(/--record-review/)
})

test('manifest rejects traversal, duplicate paths and unpinned inputs', () => {
  for (const path of [
    '/main.gd',
    '../main.gd',
    'a/../main.gd',
    'C:\\main.gd',
    '..\\main.gd',
  ]) {
    expect(() => project({ files: [{ path, sha256: digest('') }] })).toThrow(
      /invalid source path/,
    )
  }

  const file = { path: 'main.gd', sha256: digest('') }

  expect(() => project({ files: [file, file] })).toThrow(
    /duplicate source path/,
  )
  expect(() => project({ commit: 'main' })).toThrow(/pinned commit/)
  expect(() => project({ files: [{ ...file, sha256: 'unchecked' }] })).toThrow(
    /SHA-256/,
  )
})

test('stale source and comparator rejection paths fail inventory checks', () => {
  expect(() =>
    project({
      sourceRejections: {
        'missing.gd': { diagnostics: ['LEX005'], engineError: 'expected' },
      },
    }),
  ).toThrow(/unknown sourceRejections script/)
  expect(() =>
    project({
      gdtoolkitRejections: {
        'missing.gd': {
          exception: 'UnexpectedToken',
          message: 'expected',
          line: 1,
          column: 1,
          context: '^',
          expected: [],
        },
      },
    }),
  ).toThrow(/unknown gdtoolkitRejections script/)
})

const facts: TokenFacts = {
  tokens: ['var', 'value', '=', '1'],
  strings: [],
  comments: ['# first'],
}

test('review rejects changed code, removed comments and reordered comments', () => {
  expect(() =>
    classify('left', 'right', facts, {
      ...facts,
      tokens: ['var', 'value', '=', '2'],
    }),
  ).toThrow(/unexplained token/)
  expect(() =>
    classify('left', 'right', facts, { ...facts, comments: ['# second'] }),
  ).toThrow(/unexplained comment/)
  expect(() =>
    classify('left', 'right', facts, { ...facts, comments: [] }),
  ).toThrow(/unexplained comment/)
  expect(() =>
    classify(
      'left',
      'right',
      { ...facts, comments: ['# first', '# second'] },
      { ...facts, comments: ['# second', '# first'] },
    ),
  ).toThrow(/unexplained comment/)
})

test('review explains only trailing comment whitespace', () => {
  expect(
    classify(
      'left',
      'right',
      { ...facts, comments: ['# first \t', '# last  '] },
      { ...facts, comments: ['# first', '# last'] },
    ),
  ).toStrictEqual(['comment-trailing-whitespace', 'layout'])
  expect(() =>
    classify(
      'left',
      'right',
      { ...facts, comments: ['# first  word'] },
      { ...facts, comments: ['# first word'] },
    ),
  ).toThrow(/unexplained comment/)
})

test('quote, punctuation and layout policies remain classified', () => {
  const before = {
    tokens: ['[', "'hello'", ',', ']'],
    strings: ["'hello'"],
    comments: [],
  }
  const after = {
    tokens: ['[', "'hello'", ']'],
    strings: ['"hello"'],
    comments: [],
  }

  expect(classify('left', 'right', before, after)).toStrictEqual([
    'layout',
    'parentheses-commas-semicolons',
    'quotes',
  ])
  expect(classify('same', 'same', before, before)).toStrictEqual(['identical'])
  expect(
    classify(
      'left',
      'right',
      { ...facts, tokens: ['class', 'Inner', ':', 'extends', 'Node'] },
      { ...facts, tokens: ['class', 'Inner', 'extends', 'Node', ':'] },
    ),
  ).toStrictEqual([
    'inner-class-extends',
    'layout',
    'parentheses-commas-semicolons',
  ])
})

test('colon changes outside inner-class extends headers remain unexplained', () => {
  const before: TokenFacts = {
    tokens: 'var value : int = 1'.split(' '),
    strings: [],
    comments: [],
  }

  expect(() =>
    classify('left', 'right', before, {
      ...before,
      tokens: 'var value int = 1'.split(' '),
    }),
  ).toThrow(/unexplained token/)
  expect(() =>
    classify(
      'left',
      'right',
      {
        ...before,
        tokens: 'class Inner : extends Node var value : int = 1'.split(' '),
      },
      {
        ...before,
        tokens: 'class Inner extends Node : var value int = 1'.split(' '),
      },
    ),
  ).toThrow(/unexplained token/)
})

test('inner-class extends review retains body colons and handles qualified bases', () => {
  const tokens =
    'class First : extends Outer . Base var value : int = 1 class Second : extends Node func run ( ) : pass'.split(
      ' ',
    )
  const other =
    'class First extends Outer . Base : var value : int = 1 class Second extends Node : func run ( ) : pass'.split(
      ' ',
    )

  for (const [before, after] of [
    [tokens, other],
    [other, tokens],
  ])
    expect(
      classify(
        'left',
        'right',
        { tokens: before, strings: [], comments: [] },
        { tokens: after, strings: [], comments: [] },
      ),
    ).toStrictEqual([
      'inner-class-extends',
      'layout',
      'parentheses-commas-semicolons',
    ])
})

test('gdtoolkit rejections must reproduce every pinned diagnostic field', () => {
  const expected = {
    exception: 'UnexpectedCharacters',
    message: 'BOM',
    line: 1,
    column: 1,
    context: '^',
    expected: ['VAR'],
  }

  checkGdtoolkitRejection(expected, expected)
  checkGdtoolkitRejection(null)
  expect(() => checkGdtoolkitRejection(expected)).toThrow(
    /unexpected gdtoolkit rejection/,
  )
  expect(() =>
    checkGdtoolkitRejection({ ...expected, column: 2 }, expected),
  ).toThrow(/unexpected gdtoolkit rejection/)
  expect(() => checkGdtoolkitRejection(null, expected)).toThrow(
    /no longer reproduced/,
  )
})

const python = process.env.GDFMT_TRIAL_PYTHON

test.skipIf(!python)(
  'locked gdtoolkit bridge reproduces BOM diagnostics and extracts comments',
  async () => {
    assert.isOk(python)
    const manifest: unknown = JSON.parse(
      await readFile(new URL('./manifest.json', import.meta.url), 'utf8'),
    )

    assert.isOk(
      manifest &&
        typeof manifest === 'object' &&
        'projects' in manifest &&
        Array.isArray(manifest.projects),
    )
    const pinned = manifest.projects
      .map(parseProject)
      .find(entry => entry.id === 'godot-statecharts')

    assert.isOk(pinned)
    const source = "var value = ['hello',]\n# first  \n"
    const comparisons = compareWithGdtoolkit(
      python,
      fileURLToPath(new URL('./requirements.txt', import.meta.url)),
      [
        {
          source: '\ufeffextends StateChartTestBase\n',
          output: '\ufeffextends StateChartTestBase\n',
        },
        { source, output: source },
      ],
    )

    checkGdtoolkitRejection(
      comparisons[0].rejection,
      pinned.gdtoolkitRejections['tests/test_not_guard.gd'],
    )
    const comparison = comparisons[1]

    assert.isOk(comparison.output && comparison.gdfmt && comparison.gdtoolkit)
    expect(
      classify(
        source,
        comparison.output,
        comparison.gdfmt,
        comparison.gdtoolkit,
      ),
    ).toStrictEqual(['comment-trailing-whitespace', 'layout', 'quotes'])
  },
)
