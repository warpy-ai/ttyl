// Dedicated /download/ (and /pt-BR/download/) page with OS & arch detection,
// real inline OS icons, and live latest-release asset links from warpy-ai/ttyl.

import { ArrowUpRight, Download, ShieldCheck, Terminal } from 'lucide-react'
import { useEffect } from 'react'
import { Footer, Nav } from '@/components/chrome.tsx'
import { href, locale, t } from '@/i18n.ts'
import { AppleIcon, LinuxIcon, OsIcon, WindowsIcon } from './os-icons.tsx'
import { useDetectedPlatform, type Arch, type Os } from './platform.ts'
import {
  ASSET_PATTERNS,
  formatBytes,
  matchAsset,
  RELEASES_LATEST_URL,
  RELEASES_PAGE_URL,
  useLatestRelease,
  type ReleaseInfo,
  type ResolvedAsset,
} from './releases.ts'

interface DownloadItem {
  id: string
  label: string
  hint: string
  pattern: RegExp
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

function osDisplayName(os: Exclude<Os, 'unknown'>): string {
  if (os === 'macos') return 'macOS'
  if (os === 'linux') return 'Linux'
  return 'Windows'
}

interface Recommendation {
  os: Exclude<Os, 'unknown'>
  subtitle: string
  primaryLabel: string
  primaryAsset: ResolvedAsset
  primaryFallbackName: string
  secondaryLabel: string
  secondaryAsset: ResolvedAsset
}

function buildRecommendation(os: Exclude<Os, 'unknown'>, arch: Arch, release: ReleaseInfo | null): Recommendation {
  if (os === 'macos') {
    const isIntel = arch === 'x64'
    return {
      os,
      subtitle: isIntel ? t('Intel Mac (.dmg)') : t('Apple Silicon (.dmg)'),
      primaryLabel: isIntel ? t('Download for macOS (Intel)') : t('Download for macOS (Apple Silicon)'),
      primaryAsset: matchAsset(release, isIntel ? ASSET_PATTERNS.macX64 : ASSET_PATTERNS.macArm64),
      primaryFallbackName: isIntel ? 'x64.dmg' : 'aarch64.dmg',
      secondaryLabel: isIntel ? t('Apple Silicon (.dmg)') : t('Intel Mac (.dmg)'),
      secondaryAsset: matchAsset(release, isIntel ? ASSET_PATTERNS.macArm64 : ASSET_PATTERNS.macX64),
    }
  }
  if (os === 'linux') {
    const isArm = arch === 'arm64'
    return {
      os,
      subtitle: isArm ? t('Linux ARM64 (AppImage & .deb)') : t('Linux x86_64 (AppImage, .deb & Arch)'),
      primaryLabel: isArm ? t('Download AppImage (ARM64)') : t('Download AppImage (x86_64)'),
      primaryAsset: matchAsset(release, isArm ? ASSET_PATTERNS.linuxArm64AppImage : ASSET_PATTERNS.linuxX64AppImage),
      primaryFallbackName: isArm ? 'aarch64.AppImage' : 'x86_64.AppImage',
      secondaryLabel: isArm ? t('Debian / Ubuntu (.deb)') : t('Debian / Ubuntu (.deb)'),
      secondaryAsset: matchAsset(release, isArm ? ASSET_PATTERNS.linuxArm64Deb : ASSET_PATTERNS.linuxX64Deb),
    }
  }
  const isArm = arch === 'arm64'
  return {
    os,
    subtitle: isArm ? t('Windows ARM64 installer (.exe)') : t('Windows x64 installer (.exe)'),
    primaryLabel: isArm ? t('Download for Windows (ARM64)') : t('Download for Windows (x64)'),
    primaryAsset: matchAsset(release, isArm ? ASSET_PATTERNS.winArm64 : ASSET_PATTERNS.winX64),
    primaryFallbackName: isArm ? 'arm64-setup.exe' : 'x64-setup.exe',
    secondaryLabel: isArm ? t('Windows x64 (.exe)') : t('Windows ARM64 (.exe)'),
    secondaryAsset: matchAsset(release, isArm ? ASSET_PATTERNS.winX64 : ASSET_PATTERNS.winArm64),
  }
}

function AssetRow({ item, release }: { item: DownloadItem; release: ReleaseInfo | null }) {
  const asset = matchAsset(release, item.pattern)
  return (
    <a
      href={asset.url}
      className="group flex items-center justify-between gap-3 rounded-xl border border-line px-3.5 py-2.5 transition-colors hover:border-edge hover:bg-fill/60"
    >
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-ink transition-colors group-hover:text-[var(--tint-1)]">{item.label}</div>
        <div className="truncate font-mono text-[11.5px] text-faint">{asset.filename ?? item.hint}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2 font-mono text-[11.5px] text-faint group-hover:text-ink">
        {asset.size !== null && <span>{formatBytes(asset.size)}</span>}
        <Download size={14} aria-hidden />
      </div>
    </a>
  )
}

export function DownloadApp() {
  const { os, arch } = useDetectedPlatform()
  const { status, release } = useLatestRelease()

  useEffect(() => {
    document.title = t('Download ttyl')
    document.querySelector('meta[name="description"]')?.setAttribute(
      'content',
      t('Download ttyl for macOS, Linux and Windows, plus standalone CLI binaries and SHA256 checksums.'),
    )
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', `https://www.ttyl.sh${href('/download/')}`)
  }, [])

  const macItems: DownloadItem[] = [
    { id: 'mac-arm64', label: t('Apple Silicon'), hint: 'aarch64.dmg', pattern: ASSET_PATTERNS.macArm64 },
    { id: 'mac-x64', label: t('Intel'), hint: 'x64.dmg', pattern: ASSET_PATTERNS.macX64 },
  ]

  const linuxItems: DownloadItem[] = [
    { id: 'linux-x64-appimage', label: t('AppImage (x86_64)'), hint: 'x86_64.AppImage', pattern: ASSET_PATTERNS.linuxX64AppImage },
    { id: 'linux-x64-deb', label: t('Debian / Ubuntu (x64)'), hint: 'amd64.deb', pattern: ASSET_PATTERNS.linuxX64Deb },
    { id: 'linux-arm64-appimage', label: t('AppImage (ARM64)'), hint: 'aarch64.AppImage', pattern: ASSET_PATTERNS.linuxArm64AppImage },
    { id: 'linux-arm64-deb', label: t('Debian / Ubuntu (ARM64)'), hint: 'arm64.deb', pattern: ASSET_PATTERNS.linuxArm64Deb },
    { id: 'linux-arch', label: t('Arch Linux (x86_64)'), hint: 'x86_64.pkg.tar.zst', pattern: ASSET_PATTERNS.linuxArchX64 },
  ]

  const windowsItems: DownloadItem[] = [
    { id: 'win-x64', label: t('Installer (x64)'), hint: 'x64-setup.exe', pattern: ASSET_PATTERNS.winX64 },
    { id: 'win-arm64', label: t('Installer (ARM64)'), hint: 'arm64-setup.exe', pattern: ASSET_PATTERNS.winArm64 },
  ]

  const cliItems: DownloadItem[] = [
    { id: 'cli-mac-arm64', label: t('macOS · Apple Silicon'), hint: 'aarch64-apple-darwin.tar.gz', pattern: ASSET_PATTERNS.cliMacArm64 },
    { id: 'cli-mac-x64', label: t('macOS · Intel'), hint: 'x86_64-apple-darwin.tar.gz', pattern: ASSET_PATTERNS.cliMacX64 },
    { id: 'cli-linux-x64', label: t('Linux · x86_64'), hint: 'x86_64-unknown-linux-gnu.tar.gz', pattern: ASSET_PATTERNS.cliLinuxX64 },
    { id: 'cli-linux-arm64', label: t('Linux · ARM64'), hint: 'aarch64-unknown-linux-gnu.tar.gz', pattern: ASSET_PATTERNS.cliLinuxArm64 },
    { id: 'cli-win-x64', label: t('Windows · x64'), hint: 'x86_64-pc-windows-msvc.zip', pattern: ASSET_PATTERNS.cliWinX64 },
    { id: 'cli-win-arm64', label: t('Windows · ARM64'), hint: 'aarch64-pc-windows-msvc.zip', pattern: ASSET_PATTERNS.cliWinArm64 },
  ]

  const checksums = matchAsset(release, ASSET_PATTERNS.checksums)
  const published = formatDate(release?.publishedAt ?? null)
  const rec = os !== 'unknown' ? buildRecommendation(os, arch, release) : null

  return (
    <div className="min-h-screen">
      <Nav base="/" />

      <main className="mx-auto max-w-5xl px-5 pt-14 pb-24 sm:px-8 sm:pt-20">
        <div className="flex flex-wrap items-center gap-3 font-mono text-[12px] tracking-wide text-dim uppercase">
          <span>{t('(download) latest release')}</span>
          <a
            href={release?.htmlUrl || RELEASES_LATEST_URL}
            className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-fill/50 px-3 py-1 normal-case text-ink transition-colors hover:border-edge"
          >
            <span>{release ? release.tagName : status === 'loading' ? t('Checking latest release…') : t('Latest on GitHub')}</span>
            {published && <span className="text-faint">· {published}</span>}
            <ArrowUpRight size={13} className="text-faint" aria-hidden />
          </a>
        </div>

        <h1 className="mt-5 font-display text-[44px] leading-[1.02] font-semibold tracking-[-0.04em] sm:text-[62px]">
          {t('Download')}{' '}
          <span className="font-serif font-normal tracking-[-0.03em] text-[var(--tint-1)] italic">ttyl.</span>
        </h1>
        <p className="mt-4 max-w-2xl text-[17.5px] leading-[1.6] text-dim">
          {t('Run Claude Code, Codex, Gemini CLI and other coding agents side by side on macOS, Linux and Windows. Free and open source under Apache 2.0.')}
        </p>

        {/* Recommended card */}
        {rec ? (
          <section
            aria-label={t('Recommended download')}
            className="mt-10 rounded-2xl border border-edge bg-fill/40 p-6 sm:p-8"
          >
            <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-line bg-bg text-ink">
                  <OsIcon os={rec.os} size={26} />
                </div>
                <div>
                  <div className="inline-flex items-center gap-2 font-mono text-[11.5px] tracking-wide text-[var(--tint-1)] uppercase">
                    <span>{t('Recommended for your {os}', { os: osDisplayName(rec.os) })}</span>
                  </div>
                  <h2 className="mt-1 font-display text-[24px] leading-tight font-semibold tracking-[-0.02em] text-ink sm:text-[28px]">
                    {osDisplayName(rec.os)}
                  </h2>
                  <p className="mt-1 text-[14.5px] text-dim">{rec.subtitle}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-faint">
                    <span>{rec.primaryAsset.filename ?? rec.primaryFallbackName}</span>
                    {rec.primaryAsset.size !== null && (
                      <>
                        <span aria-hidden>·</span>
                        <span>{formatBytes(rec.primaryAsset.size)}</span>
                      </>
                    )}
                    {release && (
                      <>
                        <span aria-hidden>·</span>
                        <span>{release.tagName}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-2.5 sm:items-end">
                <a className="btn-a w-full sm:w-auto" href={rec.primaryAsset.url}>
                  <Download size={16} aria-hidden />
                  {rec.primaryLabel}
                </a>
                <a className="btn-b sm w-full sm:w-auto" href={rec.secondaryAsset.url}>
                  {rec.secondaryLabel}
                </a>
              </div>
            </div>
          </section>
        ) : (
          <section
            aria-label={t('Choose your platform')}
            className="mt-10 rounded-2xl border border-edge bg-fill/40 p-6 sm:p-7"
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
                  {t('Choose your platform below')}
                </h2>
                <p className="mt-1 text-[14.5px] text-dim">
                  {t('Desktop builds are available for macOS, Linux and Windows.')}
                </p>
              </div>
              <a className="btn-a sm w-full sm:w-auto" href={release?.htmlUrl || RELEASES_LATEST_URL}>
                <Download size={15} aria-hidden />
                {t('Open latest release')}
              </a>
            </div>
          </section>
        )}

        {status === 'fallback' && (
          <p className="mt-3 font-mono text-[12px] text-faint">
            {t('Could not load direct file links from the GitHub API right now — download buttons open the latest GitHub release.')}
          </p>
        )}

        {/* All desktop platforms */}
        <section className="mt-14" aria-labelledby="all-platforms">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="all-platforms" className="font-mono text-[12px] tracking-wide text-dim uppercase">
              {t('All desktop platforms')}
            </h2>
            <a href={href('/docs/installation/')} className="font-mono text-[12px] text-faint hover:text-ink">
              {t('Installation docs →')}
            </a>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {/* macOS */}
            <div
              className={`flex flex-col rounded-2xl border p-5 ${
                os === 'macos' ? 'border-edge bg-fill/30' : 'border-line bg-bg'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-fill text-ink">
                  <AppleIcon size={19} />
                </div>
                <div>
                  <h3 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-ink">macOS</h3>
                  <p className="text-[12.5px] text-faint">{t('macOS 13+ · .dmg')}</p>
                </div>
              </div>
              <div className="mt-4 flex flex-col gap-2">
                {macItems.map((item) => (
                  <AssetRow key={item.id} item={item} release={release} />
                ))}
              </div>
            </div>

            {/* Linux */}
            <div
              className={`flex flex-col rounded-2xl border p-5 ${
                os === 'linux' ? 'border-edge bg-fill/30' : 'border-line bg-bg'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-fill text-ink">
                  <LinuxIcon size={20} />
                </div>
                <div>
                  <h3 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-ink">Linux</h3>
                  <p className="text-[12.5px] text-faint">{t('AppImage, .deb & Arch')}</p>
                </div>
              </div>
              <div className="mt-4 flex flex-col gap-2">
                {linuxItems.map((item) => (
                  <AssetRow key={item.id} item={item} release={release} />
                ))}
              </div>
            </div>

            {/* Windows */}
            <div
              className={`flex flex-col rounded-2xl border p-5 ${
                os === 'windows' ? 'border-edge bg-fill/30' : 'border-line bg-bg'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-fill text-ink">
                  <WindowsIcon size={17} />
                </div>
                <div>
                  <h3 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-ink">Windows</h3>
                  <p className="text-[12.5px] text-faint">{t('Windows 10/11 · .exe')}</p>
                </div>
              </div>
              <div className="mt-4 flex flex-col gap-2">
                {windowsItems.map((item) => (
                  <AssetRow key={item.id} item={item} release={release} />
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* CLI binaries */}
        <section className="mt-14" aria-labelledby="cli-binaries">
          <div className="flex items-center gap-2 font-mono text-[12px] tracking-wide text-dim uppercase">
            <Terminal size={13} aria-hidden />
            <h2 id="cli-binaries">{t('CLI & headless daemon')}</h2>
          </div>
          <p className="mt-2 max-w-2xl text-[14.5px] text-dim">
            {t('Standalone ttyl and ttyld binaries for scripts, CI, and remote Linux or macOS hosts.')}
          </p>
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {cliItems.map((item) => (
              <AssetRow key={item.id} item={item} release={release} />
            ))}
          </div>
        </section>

        {/* Checksums & GitHub links */}
        <section className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-6">
          <a
            href={checksums.url}
            className="inline-flex items-center gap-2 font-mono text-[12.5px] text-dim transition-colors hover:text-ink"
          >
            <ShieldCheck size={15} aria-hidden />
            <span>{checksums.filename ?? 'SHA256SUMS.txt'}</span>
            {checksums.size !== null && <span className="text-faint">({formatBytes(checksums.size)})</span>}
          </a>

          <div className="flex flex-wrap items-center gap-5 font-mono text-[12.5px] text-faint">
            <a href={release?.htmlUrl || RELEASES_LATEST_URL} className="inline-flex items-center gap-1 hover:text-ink">
              {t('Release notes')} <ArrowUpRight size={13} aria-hidden />
            </a>
            <a href={RELEASES_PAGE_URL} className="inline-flex items-center gap-1 hover:text-ink">
              {t('All releases on GitHub')} <ArrowUpRight size={13} aria-hidden />
            </a>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  )
}
