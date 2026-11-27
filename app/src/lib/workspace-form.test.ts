import { describe, expect, test } from 'bun:test'
import { choiceOf, envKeyProblem, mergeEnv, parseDotenv, repoKey, rowsToEnv, sameChoices, searchRepos, sourceCount, sourcesOf, type RepoChoice } from './workspace-form.ts'

describe('.env files', () => {
  test('assignments, export, quotes and comments', () => {
    const text = [
      '# database',
      'DATABASE_URL=postgres://localhost/app # local only',
      'export API_BASE = http://x?a=b#frag',
      "SINGLE='keep # this'",
      'DOUBLE="line one\\nline two"',
      'MULTI="a',
      'b"',
      'EMPTY=',
      'not an assignment',
      'DATABASE_URL=postgres://override',
      '',
    ].join('\r\n')
    expect(parseDotenv(text)).toEqual([
      { key: 'DATABASE_URL', value: 'postgres://override' },
      { key: 'API_BASE', value: 'http://x?a=b#frag' },
      { key: 'SINGLE', value: 'keep # this' },
      { key: 'DOUBLE', value: 'line one\nline two' },
      { key: 'MULTI', value: 'a\nb' },
      { key: 'EMPTY', value: '' },
    ])
  })

  test('names ttyld refuses', () => {
    expect(envKeyProblem('API_KEY')).toBeNull()
    expect(envKeyProblem('lower')).toContain('UPPER')
    expect(envKeyProblem('ANTHROPIC_API_KEY')).toContain('reserved')
    expect(envKeyProblem('PATH')).toContain('reserved')
    expect(envKeyProblem('')).toBeTruthy()
  })

  test('imports replace the same key and skip refused ones', () => {
    const { rows, skipped } = mergeEnv(
      [{ key: 'A', value: '1' }, { key: '', value: '' }],
      [{ key: 'A', value: '2' }, { key: 'B', value: '3' }, { key: 'node_env', value: 'x' }, { key: 'CLAUDE_X', value: 'y' }],
    )
    expect(rows).toEqual([{ key: 'A', value: '2' }, { key: 'B', value: '3' }])
    expect(skipped).toEqual(['node_env', 'CLAUDE_X'])
  })

  test('rows into variables, with the first problem', () => {
    expect(rowsToEnv([{ key: 'A', value: '1' }, { key: '', value: '' }])).toEqual({ env: { A: '1' } })
    expect(rowsToEnv([{ key: 'A', value: '1' }, { key: 'A', value: '2' }]).error).toContain('twice')
    expect(rowsToEnv([{ key: '', value: 'secret' }]).error).toContain('needs a name')
    const many = Array.from({ length: 33 }, (_, i) => ({ key: `K${i}`, value: 'v' }))
    expect(rowsToEnv(many).error).toContain('at most 32')
  })
})

describe('repository search', () => {
  const repos = [
    { full_name: 'warpy-ai/site', private: false, description: 'the ttyl website' },
    { full_name: 'warpy-ai/clippy', private: true, description: 'ttyl app' },
    { full_name: 'lucas/ttyl-notes', private: false },
    { full_name: 'other/app', private: false },
  ]
  const names = (q: string) => searchRepos(repos, q).map((r) => r.full_name)

  test('name prefix first, then name, owner and description', () => {
    expect(names('ttyl')).toEqual(['lucas/ttyl-notes', 'warpy-ai/site', 'warpy-ai/clippy'])
    expect(names('warpy')).toEqual(['warpy-ai/site', 'warpy-ai/clippy'])
    expect(names('warpy cli')).toEqual(['warpy-ai/clippy'])
    expect(names('')).toHaveLength(4)
    expect(names('zzz')).toEqual([])
  })
})

describe('sources', () => {
  const folder = {
    kind: 'folder' as const,
    path: '~/code/acme',
    repos: ['api', 'web', 'infra'].map((n) => ({ path: `~/code/acme/${n}`, label: n, submodules: [] })),
    folders: [],
  }

  test('a lone checkout is a plain repository, a folder is a source', () => {
    expect(choiceOf({ ...folder, kind: 'repo', path: '~/code/app' })).toEqual({ kind: 'local', path: '~/code/app' })
    const c = choiceOf(folder)
    expect(c.kind).toBe('source')
    expect(repoKey(c)).toBe('source:~/code/acme')
  })

  test('counts ticked repos and sends only sources, with their unticks', () => {
    const c = { ...(choiceOf(folder) as Extract<RepoChoice, { kind: 'source' }>), excluded: ['~/code/acme/web'] }
    expect(sourceCount(c)).toEqual({ on: 2, all: 3 })
    expect(sourcesOf([{ kind: 'local', path: '~/x' }, c])).toEqual([{ kind: 'folder', path: '~/code/acme', excluded: ['~/code/acme/web'] }])
  })

  test('what a source held does not count as a change, unticking does', () => {
    const bare: RepoChoice = { kind: 'source', source: 'folder', path: '~/code/acme', excluded: [] }
    const looked = choiceOf(folder)
    expect(sameChoices([bare], [looked])).toBe(true)
    expect(sameChoices([bare], [{ ...bare, excluded: ['~/code/acme/api'] }])).toBe(false)
  })
})
