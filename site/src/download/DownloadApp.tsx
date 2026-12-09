// The download page at /download/: every file of the latest GitHub release,
// grouped by system, with the one-line way in for the terminal and a link on
// to the docs' installation guide.

import { BookOpen, Download, Monitor, Terminal } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Mark } from '@/components/brand.tsx'
import { Footer, Nav, REPO } from '@/components/chrome.tsx'
import { href, t, tx } from '@/i18n.ts'

const RELEASES = `${REPO}/releases`
const API = 'https://api.github.com/repos/warpy-ai/ttyl/releases/latest'

type Release = { tag: string; files: Map<string, string> }

/** The latest release's files by name, or null while it loads or if GitHub can't be reached. */
function useRelease(): Release | null {
  const [release, setRelease] = useState<Release | null>(null)
  useEffect(() => {
    let live = true
    fetch(API)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((j: { tag_name: string; assets: { name: string; browser_download_url: string }[] }) => {
        if (live) setRelease({ tag: j.tag_name, files: new Map(j.assets.map((a) => [a.name, a.browser_download_url])) })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return release
}

/** The first file whose name ends with `suffix` (the version sits in the middle), else the releases page. */
function pick(release: Release | null, suffix: string): string {
  if (release) for (const [name, url] of release.files) if (name.startsWith('ttyl_') && name.endsWith(suffix)) return url
  return RELEASES
}

function cliFor(release: Release | null, target: string): string {
  if (release) for (const [name, url] of release.files) if (name.startsWith('ttyl-cli_') && name.includes(target)) return url
  return RELEASES
}

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="mt-14">
      <h2 className="flex items-center gap-2.5 border-b border-line pb-3 font-display text-[20px] font-semibold tracking-[-0.01em]">
        <span className="text-dim" aria-hidden>
          {icon}
        </span>
        {title}
      </h2>
      <div className="mt-5">{children}</div>
    </section>
  )
}

function File({ name, kind, to }: { name: string; kind: string; to: string }) {
  return (
    <a href={to} className="group flex items-center gap-4 rounded-xl border border-line bg-fill/40 p-4 transition-colors hover:border-[var(--tint-1)]">
      <Mark size={28} />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-ink">{name}</span>
        <span className="block font-mono text-[12.5px] text-faint">{kind}</span>
      </span>
      <Download size={16} className="text-faint transition-colors group-hover:text-ink" aria-hidden />
    </a>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-4 text-[14px] leading-[1.6] text-dim">{children}</p>
}

const link = 'text-ink underline decoration-line underline-offset-4 hover:decoration-ink'

export function DownloadApp() {
  const release = useRelease()

  useEffect(() => {
    document.title = t('Download ttyl for macOS, Windows and Linux')
  }, [])

  return (
    <div className="min-h-screen">
      <Nav base="/" />
      <main className="mx-auto max-w-[720px] px-5 pt-16 pb-24 sm:px-8 sm:pt-24">
        <h1 className="flex items-center justify-center gap-4 font-display text-[40px] leading-none font-semibold tracking-[-0.04em] sm:text-[52px]">
          <Mark size={52} />
          {t('Download ttyl')}
        </h1>
        <p className="mt-5 text-center font-mono text-[13px] text-faint">
          {release ? (
            <a href={`${REPO}/releases/tag/${release.tag}`} className="hover:text-ink">
              {release.tag} ↗
            </a>
          ) : (
            <a href={RELEASES} className="hover:text-ink">
              {t('Latest release')} ↗
            </a>
          )}
        </p>

        <div className="mx-auto mt-8 flex max-w-md items-center justify-center gap-3 rounded-xl border border-line bg-fill/40 px-4 py-3 text-center text-[14px] text-dim">
          <BookOpen size={16} className="shrink-0" aria-hidden />
          <span>
            {tx('New here? The {guide} covers setup, requirements and first run.', {
              guide: <a className={link} href={href('/docs/installation/')}>{t('installation guide')}</a>,
            })}
          </span>
        </div>

        <Section icon={<Monitor size={18} />} title="macOS">
          <div className="grid gap-3 sm:grid-cols-2">
            <File name={t('Apple Silicon (arm64)')} kind=".dmg" to={pick(release, '_aarch64.dmg')} />
            <File name="Intel (x64)" kind=".dmg" to={pick(release, '_x64.dmg')} />
          </div>
          <Note>
            {tx('macOS 13 or later. Beta builds are not notarized yet: the first time, right-click ttyl in Applications and choose Open. {details}', {
              details: <a className={link} href={href('/docs/installation/')}>{t('Details')}</a>,
            })}
          </Note>
        </Section>

        <Section icon={<Monitor size={18} />} title="Windows">
          <div className="grid gap-3 sm:grid-cols-2">
            <File name="Windows 10, 11 (x64)" kind=".exe" to={pick(release, '_x64-setup.exe')} />
            <File name="Windows 11 (arm64)" kind=".exe" to={pick(release, '_arm64-setup.exe')} />
          </div>
          <Note>{t('Installs for your user only, no administrator. The installer is not signed yet, so SmartScreen warns the first time: choose More info, then Run anyway.')}</Note>
        </Section>

        <Section icon={<Monitor size={18} />} title="Linux">
          <div className="grid gap-3 sm:grid-cols-2">
            <File name="Debian, Ubuntu (x86_64)" kind=".deb" to={pick(release, '_amd64.deb')} />
            <File name="x86_64" kind="AppImage" to={pick(release, '_x86_64.AppImage')} />
          </div>
          <Note>
            {tx('On ARM? Download the {deb} or the {appimage}.', {
              deb: <a className={link} href={pick(release, '_arm64.deb')}>arm64 .deb</a>,
              appimage: <a className={link} href={pick(release, '_aarch64.AppImage')}>aarch64 AppImage</a>,
            })}
          </Note>
        </Section>

        <Section icon={<Terminal size={18} />} title={t('Command line')}>
          <p className="text-[14px] leading-[1.6] text-dim">
            {t('The ttyl and ttyld tools on their own, for scripts, other agents and Linux machines without the desktop app.')}
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <File name="macOS (Apple Silicon)" kind=".tar.gz" to={cliFor(release, 'aarch64-apple-darwin')} />
            <File name="macOS (Intel)" kind=".tar.gz" to={cliFor(release, 'x86_64-apple-darwin')} />
            <File name="Linux (x86_64)" kind=".tar.gz" to={cliFor(release, 'x86_64-unknown-linux-gnu')} />
            <File name="Linux (aarch64)" kind=".tar.gz" to={cliFor(release, 'aarch64-unknown-linux-gnu')} />
            <File name="Windows (x64)" kind=".zip" to={cliFor(release, 'x86_64-pc-windows-msvc')} />
            <File name="Windows (arm64)" kind=".zip" to={cliFor(release, 'aarch64-pc-windows-msvc')} />
          </div>
          <Note>
            {tx('After installing, run {cmd} to check your setup.', {
              cmd: <code className="rounded bg-fill px-1.5 py-0.5 font-mono text-[13px] text-ink">ttyl doctor</code>,
            })}
          </Note>
        </Section>

        <p className="mt-16 text-center text-[14px] text-faint">
          {tx('All builds and checksums are on the {page}.', { page: <a className={link} href={RELEASES}>{t('GitHub releases page')} ↗</a> })}
        </p>
      </main>
      <Footer />
    </div>
  )
}
