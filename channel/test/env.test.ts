import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEnvFile, splitPaths } from '../src/env.ts'

const ENV = { mateId: 'c_1', secret: 's', hubUrl: 'ws://127.0.0.1:7777' }

function envFile(mode: number): string {
  const path = join(mkdtempSync(join(tmpdir(), 'ttyl-env-')), 'env')
  writeFileSync(path, 'TTYL_ID=c_1\nTTYL_SECRET=s\nTTYL_HUB_URL=ws://127.0.0.1:7777\n')
  chmodSync(path, mode)
  return path
}

describe('readEnvFile', () => {
  test('refuses a file others can read', () => {
    expect(() => readEnvFile(envFile(0o644), 'linux')).toThrow('readable only by its owner')
    expect(readEnvFile(envFile(0o600), 'linux')).toEqual(ENV)
  })

  test('reads the file on Windows, whose stat reports mode 666 for every file', () => {
    expect(readEnvFile(envFile(0o666), 'win32')).toEqual(ENV)
  })
})

describe('splitPaths', () => {
  test('splits on ; on Windows, whose folders start with a drive letter', () => {
    expect(splitPaths('C:\\a;D:\\b', 'win32')).toEqual(['C:\\a', 'D:\\b'])
  })

  test('splits on : elsewhere and drops empty entries', () => {
    expect(splitPaths('/a::/b', 'darwin')).toEqual(['/a', '/b'])
    expect(splitPaths(undefined, 'linux')).toEqual([])
  })
})
