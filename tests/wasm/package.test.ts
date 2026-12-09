import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { chromium } from 'playwright'
import type { Browser } from 'playwright'
import { assert, expect, test } from 'vitest'
import type {
  FormatResult,
  TextOptions,
} from '../../packages/gdfmt/src/index.cjs'
import { run } from '../../scripts/npm/build.ts'
import {
  gitRevision,
  isCleanReleaseSource,
  readJson,
  repositoryRoot,
} from '../../scripts/release/project.ts'
import { buildWasm, wasmPackageRoot } from '../../scripts/wasm/build.ts'

interface Formatter {
  formatSync(source: string, options?: TextOptions): FormatResult
  parseConfig(source: string): Pick<TextOptions, 'language' | 'format'> & {
    root?: boolean
    extends?: string[]
  }
  resolveTextOptions(
    layers: Pick<TextOptions, 'language' | 'format'>[],
  ): TextOptions
}
interface WasmModule {
  createFormatter(options?: {
    wasm?: Uint8Array | WebAssembly.Module
  }): Promise<Formatter>
}

test(
  'installed WASM tarball matches native formatting in Node, Chromium and a Worker',
  { timeout: 600_000 },
  async () => {
    const revision = gitRevision()
    const cleanSource = isCleanReleaseSource()

    await buildWasm()
    run('cargo', ['build', '--locked', '--release', '-p', 'gdfmt_napi'])
    const nativeLibrary =
      process.platform === 'win32'
        ? 'gdfmt_napi.dll'
        : process.platform === 'darwin'
          ? 'libgdfmt_napi.dylib'
          : 'libgdfmt_napi.so'
    const nativePath = resolve(repositoryRoot, 'target/wasm-native/gdfmt.node')

    await mkdir(resolve(nativePath, '..'), { recursive: true })
    await copyFile(
      join(repositoryRoot, 'target/release', nativeLibrary),
      nativePath,
    )
    const binding: { formatSync(source: string, options: string): string } =
      createRequire(import.meta.url)(nativePath)
    const manifest = readJson(join(wasmPackageRoot, 'package.json'))
    const destination = resolve(repositoryRoot, 'target/wasm')

    await rm(destination, { recursive: true, force: true })
    await mkdir(destination, { recursive: true })
    const pnpm = process.env.npm_execpath

    assert.isOk(pnpm, 'run via pnpm test:wasm')
    const pnpmRun = (args: string[], cwd: string): void => {
      if (/\.[cm]?js$/.test(pnpm))
        run(process.execPath, [pnpm, ...args], { cwd })
      else run(pnpm, args, { cwd })
    }

    pnpmRun(['pack', '--pack-destination', destination], wasmPackageRoot)
    const tarballName = `gdfmt-wasm-${manifest.version}.tgz`
    const tarball = join(destination, tarballName)
    const consumer = join(destination, 'consumer')

    await mkdir(consumer)
    await writeFile(
      join(consumer, 'package.json'),
      '{"name":"wasm-consumer","private":true,"type":"module"}\n',
    )
    pnpmRun(['add', '--ignore-scripts', '--offline', tarball], consumer)
    const installed = join(consumer, 'node_modules/@gdfmt/wasm')
    const entry = join(installed, 'dist/index.mjs')
    const wasm = new Uint8Array(
      await readFile(join(installed, 'dist/binding_bg.wasm')),
    )
    const module: WasmModule = await import(pathToFileURL(entry).href)

    await expect(
      module.createFormatter({ wasm: new Uint8Array([0, 1]) }),
    ).rejects.toThrow()
    await expect(
      Reflect.apply(module.createFormatter, undefined, [{ wasm: null }]),
    ).rejects.toThrow(/wasm must not be null/)
    const raw: {
      createBindings(): {
        init(options: {
          module_or_path: Uint8Array
        }): Promise<WebAssembly.Exports>
        formatText(source: string, options: string): string
      }
    } = await import(pathToFileURL(join(installed, 'dist/binding.js')).href)
    const rawBindings = raw.createBindings()
    const rawExports = await rawBindings.init({ module_or_path: wasm })
    const secondExports = await raw
      .createBindings()
      .init({ module_or_path: wasm })

    assert.isOk(rawExports.memory instanceof WebAssembly.Memory)
    assert.isOk(secondExports.memory instanceof WebAssembly.Memory)
    expect(rawExports.memory.buffer).not.toBe(secondExports.memory.buffer)
    const memoryInitialBytes = rawExports.memory.buffer.byteLength
    const initStarted = performance.now()
    const formatter = await module.createFormatter({ wasm })
    const initMs = performance.now() - initStarted
    const formatSync = (
      source: string,
      options: TextOptions = {},
    ): FormatResult => formatter.formatSync(source, options)

    const fixtures = await Promise.all(
      (await readdir(resolve(repositoryRoot, 'tests/compatibility/fixtures')))
        .filter(name => name.endsWith('.gd'))
        .map(async name => ({
          name,
          source: await readFile(
            resolve(repositoryRoot, 'tests/compatibility/fixtures', name),
            'utf8',
          ),
        })),
    )
    const cases: {
      name: string
      source: string
      options: TextOptions
      expected: FormatResult
    }[] = []

    for (const fixture of fixtures) {
      for (const godotVersion of ['4.3', '4.4', '4.5', '4.6', '4.7'] as const) {
        const options: TextOptions = { language: { godotVersion }, sourceId: 7 }
        const expected: FormatResult = JSON.parse(
          binding.formatSync(fixture.source, JSON.stringify(options)),
        )

        expect(
          formatSync(fixture.source, options),
          `${fixture.name} / ${godotVersion}`,
        ).toStrictEqual(expected)
        cases.push({
          name: `${fixture.name} / ${godotVersion}`,
          source: fixture.source,
          options,
          expected,
        })
      }
    }
    for (const item of cases)
      rawBindings.formatText(item.source, JSON.stringify(item.options))

    const memoryAfterFixturesBytes = rawExports.memory.buffer.byteLength

    for (const options of [
      null,
      { format: { lineWidth: 1 } },
      { cwd: '/tmp' },
      { format: { lineWidth: Number.NaN } },
      { format: undefined },
      { format: new Date() },
      Object.defineProperty({}, 'format', { value: { lineWidth: 40 } }),
      { format: Object.defineProperty({}, 'lineWidth', { value: undefined }) },
      {
        toJSON() {
          return {}
        },
      },
    ])
      expect(() =>
        Reflect.apply(formatter.formatSync, formatter, ['', options]),
      ).toThrow()

    expect(() => formatSync('\ud800')).toThrow()
    expect(formatSync('var =\n').output).toBe(null)
    expect(
      formatter.parseConfig('{// JSONC\n"root":true,"extends":["base.json"],}'),
    ).toStrictEqual({ root: true, extends: ['base.json'] })
    const resolved = formatter.resolveTextOptions([
      { format: { indentWidth: 2 } },
      { format: { finalNewline: false } },
    ])

    expect(resolved.format?.indentWidth).toBe(2)
    expect(formatSync('var x=1\n', resolved).output).toBe('var x = 1')
    const base = formatter.parseConfig(
      '{/* shared */ "format":{"indentWidth":2}}',
    )
    const exampleOptions = formatter.resolveTextOptions([
      { language: base.language ?? {}, format: base.format ?? {} },
      { format: { indentStyle: 'space', finalNewline: false } },
    ])

    expect(formatSync('var x=1\n', exampleOptions).output).toBe('var x = 1')
    expect(() => formatter.parseConfig('{"overrides":[]}')).toThrow()
    expect(() => formatter.parseConfig('{"ignore":[]}')).toThrow()
    expect(
      formatter.parseConfig('{"$schema":"schema.json","schemaVersion":1}'),
    ).toStrictEqual({ $schema: 'schema.json', schemaVersion: 1 })
    const hugeSource = '#'.repeat(16 * 1024 * 1024 + 1)

    expect(formatSync(hugeSource)).toStrictEqual(
      JSON.parse(binding.formatSync(hugeSource, '{}')),
    )
    expect(
      (
        await module.createFormatter({ wasm: await WebAssembly.compile(wasm) })
      ).formatSync('var x=1\n').output,
    ).toBe('var x = 1\n')

    // The packed declaration/export map must resolve without the native package.
    await copyFile(
      resolve(repositoryRoot, 'tests/wasm/consumer.mts'),
      join(consumer, 'consumer.mts'),
    )
    await writeFile(
      join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: 'ES2023',
          module: 'NodeNext',
          types: [],
        },
        include: ['consumer.mts'],
      }),
    )
    run(process.execPath, [
      resolve(repositoryRoot, 'node_modules/typescript/bin/tsc'),
      '-p',
      join(consumer, 'tsconfig.json'),
    ])

    // Serve the installed tarball without isolation headers. Both the page and its
    // module Worker import the exact packed ESM entry and fetch its WASM asset.
    const server = createServer((request, response) => {
      const path = decodeURIComponent((request.url ?? '/').split('?')[0])

      if (path === '/') {
        response.setHeader('Content-Type', 'text/html')
        response.end('<!doctype html><title>gdfmt WASM acceptance</title>')

        return
      }
      if (path === '/worker.mjs') {
        response.setHeader('Content-Type', 'text/javascript')
        response.end(
          `import {createFormatter} from '/dist/index.mjs'; const formatter = await createFormatter(); onmessage = ({data}) => {try {postMessage({result: formatter.formatSync(data)})} catch (error) {postMessage({error: String(error)})}}; postMessage({ready:true});`,
        )

        return
      }
      if (!/^\/dist\/[a-z_.-]+$/.test(path)) {
        response.statusCode = 404
        response.end()

        return
      }

      response.setHeader(
        'Content-Type',
        path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      )
      readFile(join(installed, path)).then(
        bytes => response.end(bytes),
        () => {
          response.statusCode = 404
          response.end()
        },
      )
    })

    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const address = server.address()

    assert.isOk(address && typeof address === 'object')
    let browser: Browser | undefined
    let browserMetrics

    try {
      browser = await chromium.launch()
      const page = await browser.newPage()
      const requests: string[] = []

      page.on('request', request => requests.push(request.url()))
      await page.goto(`http://127.0.0.1:${address.port}`)
      const entry = await page.evaluateHandle<WasmModule>(
        "import('/dist/index.mjs')",
      )
      const { results, ...metrics } = await page.evaluate(
        async ({ entry, cases }) => {
          const start = performance.now()
          const formatter = await entry.createFormatter()
          const initMs = performance.now() - start
          const formatStart = performance.now()

          const results = cases.map(({ source, options }) =>
            formatter.formatSync(source, options),
          )

          const formatMs = performance.now() - formatStart
          const worker = new Worker('/worker.mjs', { type: 'module' })
          const workerResult = await new Promise<unknown>((done, reject) => {
            const timeout = setTimeout(
              () => reject(new Error('Worker timed out')),
              15_000,
            )

            worker.onerror = reject
            worker.onmessage = ({ data }) => {
              if (data.ready) worker.postMessage('var 名称="😀"\r\n')
              else {
                clearTimeout(timeout)
                done(data)
              }
            }
          })

          worker.terminate()
          const bytes = await (
            await fetch('/dist/binding_bg.wasm')
          ).arrayBuffer()
          const compiled = await WebAssembly.compile(bytes)
          const imports = WebAssembly.Module.imports(compiled)

          return {
            initMs,
            formatMs,
            crossOriginIsolated,
            workerResult,
            imports,
            results,
          }
        },
        {
          entry,
          cases: cases.map(({ source, options }) => ({ source, options })),
        },
      )

      expect(results).toHaveLength(cases.length)
      for (const [index, item] of cases.entries())
        expect(results[index], item.name).toStrictEqual(item.expected)
      // WebAssembly imports must expose no WASI filesystem, threads or shared memory.
      for (const { module } of metrics.imports)
        expect(module).not.toMatch(/wasi|thread|memory/)
      expect(metrics.crossOriginIsolated).toBe(false)
      expect(metrics.workerResult).toMatchObject({
        result: { output: 'var 名称 = "😀"\n' },
      })
      assert.isOk(requests.every(url => !url.endsWith('.node')))
      browserMetrics = metrics
    } finally {
      await browser?.close()
      await new Promise<void>((done, reject) =>
        server.close(error => (error ? reject(error) : done())),
      )
    }

    const glue = await readFile(join(installed, 'dist/binding.js'))

    expect(gitRevision()).toBe(revision)
    await writeFile(
      join(destination, 'acceptance.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          revision,
          cleanSource: cleanSource && isCleanReleaseSource(),
          version: manifest.version,
          tarball: tarballName,
          sha512: createHash('sha512')
            .update(await readFile(tarball))
            .digest('hex'),
          wasmBytes: wasm.byteLength,
          wasmGzipBytes: gzipSync(wasm).byteLength,
          glueBytes: glue.byteLength,
          memoryInitialBytes,
          memoryAfterFixturesBytes,
          nodeInitMs: initMs,
          fixtureCases: cases.length,
          browser: browserMetrics,
          passed: true,
          published: false,
        },
        null,
        2,
      )}\n`,
    )
    console.log(
      `WASM tarball: ${cases.length} fixture/profile cases passed in Node and Chromium, plus Worker and limit checks.`,
    )
  },
)
