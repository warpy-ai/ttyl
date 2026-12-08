// Fetches the latest warpy-ai/ttyl release from GitHub's API client-side.
// If /releases/latest has 0 assets (e.g. CI is still uploading), falls back to
// /releases?per_page=5 and picks the newest release that has assets.
// If the API fails or rate-limits, every link falls back to GitHub's latest release page.

import { useEffect, useState } from 'react'

export const RELEASES_PAGE_URL = 'https://github.com/warpy-ai/ttyl/releases'
export const RELEASES_LATEST_URL = 'https://github.com/warpy-ai/ttyl/releases/latest'

const API_LATEST = 'https://api.github.com/repos/warpy-ai/ttyl/releases/latest'
const API_LIST = 'https://api.github.com/repos/warpy-ai/ttyl/releases?per_page=5'

export interface ReleaseAsset {
  name: string
  browser_download_url: string
  size: number
}

export interface ReleaseInfo {
  tagName: string
  htmlUrl: string
  publishedAt: string | null
  assets: ReleaseAsset[]
}

export interface ReleaseState {
  status: 'loading' | 'ready' | 'fallback'
  release: ReleaseInfo | null
}

interface GitHubReleaseResponse {
  tag_name?: string
  html_url?: string
  published_at?: string | null
  draft?: boolean
  assets?: Array<{
    name?: string
    browser_download_url?: string
    size?: number
  }>
}

function toReleaseInfo(raw: GitHubReleaseResponse): ReleaseInfo | null {
  if (!raw.tag_name || !Array.isArray(raw.assets)) return null
  const assets: ReleaseAsset[] = raw.assets
    .filter((a): a is ReleaseAsset => typeof a.name === 'string' && typeof a.browser_download_url === 'string' && typeof a.size === 'number')
  if (assets.length === 0) return null
  return {
    tagName: raw.tag_name,
    htmlUrl: raw.html_url || RELEASES_LATEST_URL,
    publishedAt: raw.published_at ?? null,
    assets,
  }
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

export async function fetchLatestRelease(signal: AbortSignal): Promise<ReleaseInfo | null> {
  const latest = await fetchJson<GitHubReleaseResponse>(API_LATEST, signal)
  if (latest) {
    const parsed = toReleaseInfo(latest)
    if (parsed) return parsed
  }

  const list = await fetchJson<GitHubReleaseResponse[]>(API_LIST, signal)
  if (Array.isArray(list)) {
    for (const item of list) {
      if (item.draft) continue
      const parsed = toReleaseInfo(item)
      if (parsed) return parsed
    }
  }

  return null
}

export function useLatestRelease(): ReleaseState {
  const [state, setState] = useState<ReleaseState>({ status: 'loading', release: null })

  useEffect(() => {
    const controller = new AbortController()
    fetchLatestRelease(controller.signal).then((release) => {
      if (controller.signal.aborted) return
      setState(release ? { status: 'ready', release } : { status: 'fallback', release: null })
    })
    return () => controller.abort()
  }, [])

  return state
}

export interface ResolvedAsset {
  url: string
  filename: string | null
  size: number | null
  resolved: boolean
}

export function matchAsset(release: ReleaseInfo | null, pattern: RegExp): ResolvedAsset {
  const asset = release?.assets.find((a) => pattern.test(a.name))
  if (asset) {
    return {
      url: asset.browser_download_url,
      filename: asset.name,
      size: asset.size,
      resolved: true,
    }
  }
  return {
    url: release?.htmlUrl || RELEASES_LATEST_URL,
    filename: null,
    size: null,
    resolved: false,
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export const ASSET_PATTERNS = {
  macArm64: /_aarch64\.dmg$/i,
  macX64: /_x64\.dmg$/i,
  linuxX64AppImage: /_x86_64\.AppImage$/i,
  linuxX64Deb: /_amd64\.deb$/i,
  linuxArm64AppImage: /_aarch64\.AppImage$/i,
  linuxArm64Deb: /_arm64\.deb$/i,
  linuxArchX64: /x86_64\.pkg\.tar\.zst$/i,
  winX64: /_x64-setup\.exe$/i,
  winArm64: /_arm64-setup\.exe$/i,
  cliMacArm64: /^ttyl-cli_.*_aarch64-apple-darwin\.tar\.gz$/i,
  cliMacX64: /^ttyl-cli_.*_x86_64-apple-darwin\.tar\.gz$/i,
  cliLinuxX64: /^ttyl-cli_.*_x86_64-unknown-linux-gnu\.tar\.gz$/i,
  cliLinuxArm64: /^ttyl-cli_.*_aarch64-unknown-linux-gnu\.tar\.gz$/i,
  cliWinX64: /^ttyl-cli_.*_x86_64-pc-windows-msvc\.zip$/i,
  cliWinArm64: /^ttyl-cli_.*_aarch64-pc-windows-msvc\.zip$/i,
  checksums: /^SHA256SUMS\.txt$/i,
} as const
