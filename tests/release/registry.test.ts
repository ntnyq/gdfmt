import { assert, expect, test } from 'vitest'
import {
  confirmRegistryWrite,
  registryJson,
  npmVersion,
  waitForNpmInstall,
} from '../../scripts/release/registry.ts'

test('published versions use package metadata and only a real 404 proves an unlisted version absent', async () => {
  const version = { dist: { integrity: 'sha512-fixture' } }
  const requests: string[] = []
  const fetcher: typeof fetch = async input => {
    requests.push(String(input))

    if (String(input).endsWith('/1.0.0'))
      return new Response('{}', { status: 404 })

    return new Response(JSON.stringify({ versions: { '0.9.0': version } }))
  }

  expect(
    await npmVersion('@scope/package', '0.9.0', undefined, fetcher),
  ).toStrictEqual(version)
  expect(requests.length).toBe(1)
  requests.length = 0
  expect(await npmVersion('@scope/package', '1.0.0', undefined, fetcher)).toBe(
    undefined,
  )
  expect(requests.length).toBe(2)
  assert.isOk(requests[1].endsWith('/1.0.0'))
  const delayedIndex: typeof fetch = async input =>
    new Response(
      JSON.stringify(
        String(input).endsWith('/1.0.0') ? version : { versions: {} },
      ),
    )

  expect(
    await npmVersion('@scope/package', '1.0.0', undefined, delayedIndex),
  ).toStrictEqual(version)
  const delayedPackage: typeof fetch = async input =>
    String(input).endsWith('/1.0.0')
      ? new Response(JSON.stringify(version))
      : new Response('{}', { status: 404 })

  expect(
    await npmVersion('@scope/package', '1.0.0', undefined, delayedPackage),
  ).toStrictEqual(version)
})

test('registry reads back off on transient failures, then validate the successful response', async () => {
  const delays: number[] = []
  let attempts = 0
  const fetcher: typeof fetch = async () => {
    attempts++
    if (attempts === 1) throw new TypeError('network interruption')
    if (attempts === 2)
      return new Response('{}', {
        status: 429,
        headers: { 'retry-after': '2' },
      })
    if (attempts === 3) return new Response('{}', { status: 503 })

    return new Response('{"name":"fixture"}')
  }

  expect(
    await registryJson('https://example.invalid', fetcher, async delay => {
      delays.push(delay)
    }),
  ).toStrictEqual({ name: 'fixture' })
  expect(attempts).toBe(4)
  expect(delays).toStrictEqual([1_000, 2_000, 4_000])

  for (const status of [401, 403, 404, 500]) {
    let reads = 0
    const failed: typeof fetch = async () => {
      reads++

      return new Response('{}', { status })
    }

    if (status === 404)
      expect(
        await registryJson('https://example.invalid', failed, async () => {}),
      ).toBe(undefined)
    else
      await expect(
        registryJson('https://example.invalid', failed, async () => {}),
      ).rejects.toThrow(/registry request failed/)

    expect(reads).toBe(status === 500 ? 4 : 1)
  }
})

test('ambiguous writes are reconciled without ever repeating the write', async () => {
  let writes = 0

  await confirmRegistryWrite(
    () => {
      writes++
      throw new Error('connection lost after commit')
    },
    async () => {},
  )
  expect(writes).toBe(1)
  await expect(
    confirmRegistryWrite(
      () => {
        writes++
        throw new Error('upload rejected')
      },
      async () => {
        throw new Error('bytes not confirmed')
      },
    ),
  ).rejects.toThrow(AggregateError)
  expect(writes).toBe(2)
  await expect(
    confirmRegistryWrite(
      () => {
        writes++
      },
      async () => {
        throw new Error('integrity conflict')
      },
    ),
  ).rejects.toThrow(/integrity conflict/)
  expect(writes).toBe(3)
})

test('asynchronous write failures are awaited and reconciled exactly once', async () => {
  const events: string[] = []

  await confirmRegistryWrite(
    async () => {
      await Promise.resolve()
      events.push('write')
      throw new Error('request timed out after submission')
    },
    async () => {
      expect(events).toStrictEqual(['write'])
      events.push('confirm')
    },
  )
  expect(events).toStrictEqual(['write', 'confirm'])
})

test('an overall registry deadline aborts a pending response body without retrying', async () => {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new DOMException('deadline', 'TimeoutError')),
    30,
  )
  let attempts = 0

  try {
    const fetcher: typeof fetch = async (_input, options) => {
      attempts++

      return new Response(
        new ReadableStream({
          start(stream) {
            options?.signal?.addEventListener(
              'abort',
              () => stream.error(options.signal?.reason),
              { once: true },
            )
          },
        }),
      )
    }

    await expect(
      registryJson(
        'https://example.invalid/body',
        fetcher,
        async () => assert.fail('deadline must not retry'),
        controller.signal,
      ),
    ).rejects.toThrow(/Registry deadline exceeded/)
    expect(attempts).toBe(1)
  } finally {
    clearTimeout(timer)
  }
})

test('npm install tolerates delayed metadata but fails immediately on authentication and other errors', async () => {
  let attempts = 0
  const delays: number[] = []

  await waitForNpmInstall(
    () => {
      attempts++

      if (attempts < 3)
        throw Object.assign(new Error('install index has not caught up'), {
          stderr: Buffer.from(
            `npm error code ${attempts === 1 ? 'ETARGET' : 'E404'}\n`,
          ),
        })
    },
    async delay => {
      delays.push(delay)
    },
  )
  expect(attempts).toBe(3)
  expect(delays).toStrictEqual([5_000, 5_000])

  for (const code of ['E401', 'E403', 'EINTEGRITY', 'ECONNRESET']) {
    let reads = 0
    const original = Object.assign(new Error(code), {
      stderr: `npm error code ${code}\n`,
    })

    await expect(
      waitForNpmInstall(
        () => {
          reads++
          throw original
        },
        async () => {
          assert.fail('unexpected retry')
        },
      ),
    ).rejects.toBe(original)
    expect(reads).toBe(1)
  }

  let exhausted = 0
  const original = Object.assign(new Error('still missing'), {
    stderr: 'npm error code ETARGET\n',
  })

  await expect(
    waitForNpmInstall(
      () => {
        exhausted++
        throw original
      },
      async () => {},
    ),
  ).rejects.toBe(original)
  expect(exhausted).toBe(120)
})
