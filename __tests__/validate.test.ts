/**
 * Unit tests for src/validate.ts, covering ajv-formats support.
 */
import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'

jest.unstable_mockModule('@actions/core', () => core)

const { validateFiles } = await import('../src/validate.js')
const { readSchema, remoteUri } = await import('../src/schema.js')

describe('validateFiles', () => {
  afterEach(() => {
    jest.resetAllMocks()
  })

  it('validates a file against every ajv-formats format', async () => {
    const schema = JSON.parse(
      await import('fs').then((fs) =>
        fs.promises.readFile('__fixtures__/formats-schema.json', 'utf-8')
      )
    )

    const results = await validateFiles(
      ['__fixtures__/formats-valid.json'],
      schema,
      false
    )

    expect(results).toEqual([
      { file: '__fixtures__/formats-valid.json', errors: [] }
    ])
  })

  it('reports errors for a file that violates every ajv-formats format', async () => {
    const schema = JSON.parse(
      await import('fs').then((fs) =>
        fs.promises.readFile('__fixtures__/formats-schema.json', 'utf-8')
      )
    )

    const results = await validateFiles(
      ['__fixtures__/formats-invalid.json'],
      schema,
      false
    )

    expect(results).toHaveLength(1)
    expect(results[0].file).toBe('__fixtures__/formats-invalid.json')
    expect(results[0].errors).toHaveLength(1)
    expect(results[0].errors[0]).toBeTruthy()
  })

  it.each([
    ['date', '2026-08-23'],
    ['time', '14:22:00Z'],
    ['date-time', '2026-08-23T14:22:00Z'],
    ['iso-time', '14:22:00'],
    ['iso-date-time', '2026-08-23T14:22:00'],
    ['duration', 'P1Y2M3DT4H5M6S'],
    ['uri', 'https://example.com/path'],
    ['uri-reference', '/relative/path'],
    ['uri-template', 'https://example.com/{id}'],
    ['url', 'https://example.com'],
    ['email', 'user@example.com'],
    ['hostname', 'example.com'],
    ['ipv4', '192.168.1.1'],
    ['ipv6', '2001:db8::1'],
    ['regex', '^[a-z]+$'],
    ['uuid', '123e4567-e89b-12d3-a456-426614174000'],
    ['json-pointer', '/foo/bar'],
    ['relative-json-pointer', '1/foo'],
    ['byte', 'aGVsbG8='],
    ['password', 'p@ssw0rd'],
    ['binary', 'binarydata']
  ])('accepts a valid %s format', async (format, value) => {
    const { writeFileSync, unlinkSync } = await import('fs')
    const file = `__fixtures__/tmp-${format}.json`
    writeFileSync(file, JSON.stringify({ value }))

    const results = await validateFiles(
      [file],
      {
        type: 'object',
        properties: { value: { type: 'string', format } },
        required: ['value']
      },
      false
    )

    unlinkSync(file)

    expect(results).toEqual([{ file, errors: [] }])
  })

  it.each([
    ['int32', 100],
    ['int64', 123456789012],
    ['float', 1.5],
    ['double', 1.5]
  ])('accepts a valid %s format', async (format, value) => {
    const { writeFileSync, unlinkSync } = await import('fs')
    const file = `__fixtures__/tmp-${format}.json`
    writeFileSync(file, JSON.stringify({ value }))

    const results = await validateFiles(
      [file],
      {
        type: 'object',
        properties: {
          value: {
            type: format.startsWith('int') ? 'integer' : 'number',
            format
          }
        },
        required: ['value']
      },
      false
    )

    unlinkSync(file)

    expect(results).toEqual([{ file, errors: [] }])
  })

  it.each([
    'https://json-schema.org/draft/2020-12/schema',
    'https://json-schema.org/draft/2019-09/schema',
    'http://json-schema.org/draft-04/schema#'
  ])('does not download the meta-schema %s', async ($schema) => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('Forbidden'))

    const results = await validateFiles(
      ['__fixtures__/valid.json'],
      { $schema, type: 'object' },
      false
    )

    expect(results).toEqual([{ file: '__fixtures__/valid.json', errors: [] }])
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })
})

describe('validateFiles drafts and remote references', () => {
  const file = '__fixtures__/tmp-drafts.json'
  const fetchMock = jest.fn<typeof fetch>()
  const originalFetch = global.fetch

  const draft04 = 'http://json-schema.org/draft-04/schema#'
  const draft06 = 'http://json-schema.org/draft-06/schema#'
  const draft07 = 'http://json-schema.org/draft-07/schema#'
  const draft2019 = 'https://json-schema.org/draft/2019-09/schema'
  const draft2020 = 'https://json-schema.org/draft/2020-12/schema'
  const url = 'https://example.com/schemas/other.json'

  const serve = (documents: Record<string, unknown>) =>
    fetchMock.mockImplementation(async (input) =>
      String(input) in documents
        ? Response.json(documents[String(input)])
        : new Response(null, { status: 404, statusText: 'Not Found' })
    )

  const validateData = async (
    data: unknown,
    schema: Record<string, unknown>,
    schemaUri?: string
  ) => {
    const { writeFileSync } = await import('fs')
    writeFileSync(file, JSON.stringify(data))
    const [result] = await validateFiles([file], schema, false, schemaUri)
    return result.errors
  }

  beforeEach(() => {
    serve({})
    global.fetch = fetchMock
  })

  afterEach(async () => {
    const { rmSync } = await import('fs')
    rmSync(file, { force: true })
    global.fetch = originalFetch
    jest.resetAllMocks()
  })

  it.each([
    [draft2020, { prefixItems: [{ type: 'string' }] }, ['a'], [1]],
    [draft2019, { dependentRequired: { a: ['b'] } }, { a: 1, b: 1 }, { a: 1 }]
  ])(
    'applies the keywords of %s without downloading it',
    async ($schema, keywords, valid, invalid) => {
      const schema = { $schema, ...keywords }

      expect(await validateData(valid, schema)).toEqual([])
      expect(await validateData(invalid, schema)).toHaveLength(1)
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it.each([draft04, draft06, draft07])(
    'validates a schema declaring %s without downloading it',
    async ($schema) => {
      const schema = { $schema, type: 'object', required: ['name'] }

      expect(await validateData({ name: 'a' }, schema)).toEqual([])
      expect(await validateData({}, schema)).toHaveLength(1)
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it('enforces a remote $ref', async () => {
    serve({ [url]: { type: 'object', required: ['name'] } })
    const schema = { type: 'array', items: { $ref: url } }

    expect(await validateData([{ name: 'a' }], schema)).toEqual([])
    expect((await validateData([{}], schema))[0]).toContain('name')
  })

  it('follows relative references of a remote schema', async () => {
    serve({
      [url]: { $ref: 'name.json' },
      'https://example.com/schemas/name.json': { type: 'string' }
    })
    const schema = { $ref: url }

    expect(await validateData('a', schema)).toEqual([])
    expect(await validateData(1, schema)).toHaveLength(1)
  })

  it('fails when a remote $ref cannot be fetched', async () => {
    await expect(validateData({}, { $ref: url })).rejects.toThrow('Not Found')
  })

  it.each([
    [draft07, draft04],
    [draft07, draft06],
    [draft04, draft07],
    [undefined, draft07],
    ['http://json-schema.org/draft-03/schema#', draft07],
    [draft2019, draft2019],
    [draft2019, draft07],
    [draft2019, draft06],
    [draft2019, draft04],
    [draft2020, draft2020],
    [draft2020, undefined],
    [draft2020, 'https://example.com/my-meta']
  ])('enforces from a %s schema a referenced %s one', async (root, other) => {
    serve({ [url]: { ...(other && { $schema: other }), type: 'string' } })
    const schema = {
      ...(root && { $schema: root }),
      properties: { a: { $ref: url } }
    }

    expect(await validateData({ a: 'x' }, schema)).toEqual([])
    expect(await validateData({ a: 1 }, schema)).toHaveLength(1)
    expect(new Set(fetchMock.mock.calls.flat())).toEqual(new Set([url]))
  })

  it.each([
    [undefined, draft2020],
    [draft07, draft2019],
    [draft07, 'http://json-schema.org/draft-03/schema#'],
    [draft2019, draft2020],
    [draft2020, draft07]
  ])('rejects from a %s schema a referenced %s one', async (root, other) => {
    serve({ [url]: { $schema: other } })
    const schema = { ...(root && { $schema: root }), $ref: url }

    await expect(validateData({}, schema)).rejects.toThrow(
      'Unsupported mix of JSON Schema drafts'
    )
  })

  it('keeps the draft-07 rules of a schema referenced by a 2019-09 one', async () => {
    serve({
      [url]: {
        $schema: draft07,
        items: [{ type: 'string' }],
        additionalItems: false,
        dependencies: { a: ['b'] }
      }
    })
    const schema = { $schema: draft2019, $ref: url }

    expect(await validateData(['a'], schema)).toEqual([])
    expect(await validateData([1], schema)).toHaveLength(1)
    expect(await validateData(['a', 'b'], schema)).toHaveLength(1)
    expect(await validateData({ a: 1 }, schema)).toHaveLength(1)
  })

  it.each([draft07, draft2019, draft2020])(
    'enforces from a %s schema a $ref to the draft-07 meta-schema',
    async ($schema) => {
      const schema = { $schema, $ref: draft07 }

      expect(await validateData({ type: 'string' }, schema)).toEqual([])
      expect(await validateData({ type: 'text' }, schema)).toHaveLength(1)
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it.each([
    'http://json-schema.org/draft-07/hyper-schema#',
    'http://json-schema.org/draft-07/links#'
  ])('does not download a $ref to %s', async ($ref) => {
    const schema = { properties: { a: { $ref } } }

    expect(await validateData({ a: {} }, schema)).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not download a custom meta-schema', async () => {
    const schema = { $schema: 'https://example.com/my-meta', type: 'string' }

    expect(await validateData('a', schema)).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['no $id', {}],
    ['a relative $id', { $id: 'root.json' }]
  ])(
    'resolves references from the URL of a schema with %s',
    async (_, keywords) => {
      serve({ [url]: { type: 'string' } })
      const schema = { ...keywords, $ref: 'other.json' }
      const schemaUri = 'https://example.com/schemas/root.json'

      expect(await validateData('a', schema, schemaUri)).toEqual([])
      expect(await validateData(1, schema, schemaUri)).toHaveLength(1)
    }
  )

  it.each([
    ['0', 'integer', 0],
    ['false', 'boolean', false],
    ['null', 'null', null],
    ['an empty string', 'string', '']
  ])('validates a file containing %s', async (_, type, data) => {
    expect(await validateData(data, { type })).toEqual([])
    expect(await validateData(data, { type: 'object' })).toHaveLength(1)
  })
})

describe('schema input', () => {
  const originalFetch = global.fetch
  const fetchMock = jest.fn<typeof fetch>()

  beforeEach(() => {
    global.fetch = fetchMock
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.resetAllMocks()
  })

  it.each([
    ['https://example.com/a.json#x', 'https://example.com/a.json'],
    ['HTTP://example.com/a.json', 'http://example.com/a.json'],
    ['schemas/a.json', undefined],
    ['C:/schemas/a.json', undefined],
    ['', undefined]
  ])('knows the URL of %j', (input, uri) => {
    expect(remoteUri(input)).toBe(uri)
  })

  it('reads a schema file', async () => {
    await expect(
      readSchema('__fixtures__/schema.json')
    ).resolves.toHaveProperty('type')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('downloads a schema given by URL', async () => {
    fetchMock.mockResolvedValue(Response.json({ type: 'string' }))

    await expect(readSchema('https://example.com/a.json')).resolves.toEqual({
      type: 'string'
    })
  })

  it('fails when the schema cannot be downloaded', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 404, statusText: 'Not Found' })
    )

    await expect(readSchema('https://example.com/a.json')).rejects.toThrow(
      'Not Found'
    )
  })
})
