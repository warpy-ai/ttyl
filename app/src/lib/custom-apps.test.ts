import { describe, expect, test } from 'bun:test'
import { displayName, formProblem, isPlaceholder, joinArgs, parseServers, splitArgs, toRequest } from './custom-apps.ts'

describe('command lines', () => {
  test('split like a shell', () => {
    expect(splitArgs(`npx -y "@acme/mcp" '/Users/me/my notes' a\\ b ""`)).toEqual([
      'npx',
      '-y',
      '@acme/mcp',
      '/Users/me/my notes',
      'a b',
      '',
    ])
  })
  test('join back the same way', () => {
    const words = ['uvx', 'acme', '/Users/me/my notes', "it's"]
    expect(splitArgs(joinArgs(words))).toEqual(words)
    expect(joinArgs(['npx', '-y', '@acme/files'])).toBe('npx -y @acme/files')
  })
})

test('placeholders are left for the owner to fill', () => {
  for (const v of ['<YOUR_API_KEY>', '${input:token}', 'your-api-key', 'YOUR_TOKEN', '', 'xxxx']) expect(isPlaceholder(v)).toBe(true)
  for (const v of ['sk-live-123', 'Bearer abc', '/tmp']) expect(isPlaceholder(v)).toBe(false)
})

test('names read like names', () => {
  expect(displayName('github-mcp')).toBe('Github MCP')
  expect(displayName('notion')).toBe('Notion')
})

describe('pasted config', () => {
  test('an mcpServers block with a command and a remote server', () => {
    const r = parseServers(`{
      "mcpServers": {
        "acme-files": { "command": "npx", "args": ["-y", "@acme/files", "/Users/me/my notes"], "env": { "ACME_TOKEN": "<YOUR_TOKEN>" } },
        "wiki": { "type": "http", "url": "https://wiki.example.com/mcp", "headers": { "Authorization": "Bearer sk-1" } }
      }
    }`)
    expect(r).toEqual([
      {
        name: 'Acme Files',
        command: "npx -y @acme/files '/Users/me/my notes'",
        signIn: 'key',
        keys: [{ name: 'ACME_TOKEN', value: '' }],
      },
      { name: 'Wiki', url: 'https://wiki.example.com/mcp', signIn: 'key', keys: [{ name: 'Authorization', value: 'Bearer sk-1' }] },
    ])
  })
  test('VS Code, Zed, Windsurf and bare entries', () => {
    expect(parseServers(`{"servers":{"docs":{"type":"http","url":"https://docs.example.com/mcp"}}}`)).toEqual([
      { name: 'Docs', url: 'https://docs.example.com/mcp', signIn: 'auto', keys: [] },
    ])
    expect(parseServers(`{"context_servers":{"db":{"command":{"path":"acme-db","args":["--ro"]}}}}`)).toEqual([
      { name: 'DB', command: 'acme-db --ro', signIn: 'none', keys: [] },
    ])
    expect(parseServers(`{"serverUrl":"https://x.example.com/mcp"}`)).toEqual([
      { name: '', url: 'https://x.example.com/mcp', signIn: 'auto', keys: [] },
    ])
    expect(parseServers(`"search": { "command": "uvx acme-search" },`)).toEqual([
      { name: 'Search', command: 'uvx acme-search', signIn: 'none', keys: [] },
    ])
  })
  test('claude mcp add lines', () => {
    expect(parseServers('claude mcp add --transport http acme https://mcp.acme.com/mcp --header "Authorization: Bearer <KEY>"')).toEqual([
      {
        name: 'Acme',
        url: 'https://mcp.acme.com/mcp',
        signIn: 'key',
        keys: [{ name: 'Authorization', value: 'Bearer ' }],
      },
    ])
    expect(parseServers('claude mcp add -s user files -e ROOT=/tmp -- npx -y @acme/files')).toEqual([
      {
        name: 'Files',
        command: 'npx -y @acme/files',
        signIn: 'key',
        keys: [{ name: 'ROOT', value: '/tmp' }],
      },
    ])
  })
  test('things that are not a server say so', () => {
    expect(typeof parseServers('')).toBe('string')
    expect(typeof parseServers('not json')).toBe('string')
    expect(typeof parseServers('{"mcpServers":{}}')).toBe('string')
  })
})

describe('the form', () => {
  test('says what is missing', () => {
    expect(formProblem({ name: '', url: 'https://a.example', signIn: 'auto', keys: [] }, 'url')).toBe('Give it a name.')
    expect(formProblem({ name: 'A', url: 'http://a.example', signIn: 'auto', keys: [] }, 'url')).toContain('https://')
    expect(formProblem({ name: 'A', url: 'http://localhost:3000/mcp', signIn: 'auto', keys: [] }, 'url')).toBeNull()
    expect(formProblem({ name: 'A', url: 'https://a.example', signIn: 'key', keys: [{ name: 'X-Key', value: '' }] }, 'url')).toBe(
      'Fill in X-Key.',
    )
    expect(
      formProblem({ name: 'A', url: 'https://a.example', signIn: 'key', keys: [{ name: 'Authorization', value: 'Bearer ' }] }, 'url'),
    ).toBe('Fill in Authorization.')
    expect(formProblem({ name: 'A', command: '  ', signIn: 'none', keys: [] }, 'command')).toContain('command')
  })
  test('becomes the request', () => {
    expect(
      toRequest({ name: ' Wiki ', url: 'https://w.example/mcp', signIn: 'key', keys: [{ name: 'Authorization', value: 'Bearer 1' }] }, 'url', [
        'code',
      ]),
    ).toEqual({ name: 'Wiki', url: 'https://w.example/mcp', headers: { Authorization: 'Bearer 1' }, profiles: ['code'] })
    expect(toRequest({ name: 'W', url: 'https://w.example/mcp', signIn: 'auto', keys: [] }, 'url', undefined)).toEqual({
      name: 'W',
      url: 'https://w.example/mcp',
    })
    expect(
      toRequest({ name: 'F', command: "npx -y @acme/files '/my notes'", signIn: 'key', keys: [{ name: 'T', value: 'v' }] }, 'command', undefined),
    ).toEqual({ name: 'F', command: 'npx', args: ['-y', '@acme/files', '/my notes'], env: { T: 'v' } })
  })
})
