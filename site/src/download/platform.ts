// Client-side OS & CPU architecture detection using User-Agent Client Hints
// with userAgent + WebGL renderer fallback for Apple Silicon vs Intel Mac.

import { useEffect, useState } from 'react'
import { t } from '@/i18n.ts'

export type Os = 'macos' | 'linux' | 'windows' | 'unknown'
export type Arch = 'arm64' | 'x64' | 'unknown'

export interface DetectedPlatform {
  os: Os
  arch: Arch
}

interface NavigatorUAData {
  platform?: string
  mobile?: boolean
  getHighEntropyValues?: (hints: string[]) => Promise<{
    platform?: string
    architecture?: string
    bitness?: string
  }>
}

function getUAData(): NavigatorUAData | undefined {
  if (typeof navigator === 'undefined') return undefined
  return (navigator as Navigator & { userAgentData?: NavigatorUAData }).userAgentData
}

function detectMacArchFromWebGL(): Arch {
  if (typeof document === 'undefined') return 'unknown'
  try {
    const canvas = document.createElement('canvas')
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null
    if (!gl) return 'unknown'
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '') : ''
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    if (/intel|amd|radeon|nvidia/i.test(renderer)) return 'x64'
    if (/apple/i.test(renderer)) return 'arm64'
  } catch {
    /* WebGL disabled or blocked */
  }
  return 'unknown'
}

function mapPlatformHint(raw: string): Os {
  const s = raw.toLowerCase()
  if (s.includes('mac')) return 'macos'
  if (s.includes('win')) return 'windows'
  if (s.includes('linux') && !s.includes('android')) return 'linux'
  return 'unknown'
}

function mapArchHint(raw: string): Arch {
  const s = raw.toLowerCase()
  if (s === 'arm' || s.includes('arm64') || s.includes('aarch64')) return 'arm64'
  if (s === 'x86' || s.includes('x86_64') || s.includes('x64') || s.includes('amd64')) return 'x64'
  return 'unknown'
}

export function detectPlatformSync(): DetectedPlatform {
  if (typeof navigator === 'undefined') return { os: 'unknown', arch: 'unknown' }

  const uaData = getUAData()
  const ua = navigator.userAgent || ''
  const plat = navigator.platform || ''

  if (uaData?.mobile || /iphone|ipod|ipad|android/i.test(ua)) {
    return { os: 'unknown', arch: 'unknown' }
  }

  let os: Os = uaData?.platform ? mapPlatformHint(uaData.platform) : 'unknown'
  if (os === 'unknown') {
    if (/mac/i.test(plat) || /macintosh|mac os x/i.test(ua)) os = 'macos'
    else if (/win/i.test(plat) || /windows/i.test(ua)) os = 'windows'
    else if ((/linux|x11/i.test(plat) || /linux/i.test(ua)) && !/android/i.test(ua)) os = 'linux'
  }

  let arch: Arch = 'unknown'
  if (os === 'macos') {
    arch = detectMacArchFromWebGL()
  } else if (os === 'windows') {
    if (/arm64|aarch64/i.test(ua)) arch = 'arm64'
    else if (/win64|wow64|x64|x86_64|amd64/i.test(ua)) arch = 'x64'
  } else if (os === 'linux') {
    if (/aarch64|arm64/i.test(ua) || /aarch64|arm/i.test(plat)) arch = 'arm64'
    else if (/x86_64|amd64|x64/i.test(ua) || /x86_64|x64/i.test(plat)) arch = 'x64'
  }

  return { os, arch }
}

export async function detectPlatform(): Promise<DetectedPlatform> {
  const base = detectPlatformSync()
  const uaData = getUAData()
  if (!uaData?.getHighEntropyValues) return base

  try {
    const hints = await uaData.getHighEntropyValues(['platform', 'architecture'])
    const os = hints.platform ? mapPlatformHint(hints.platform) : base.os
    const hintArch = hints.architecture ? mapArchHint(hints.architecture) : 'unknown'
    const arch = hintArch !== 'unknown' ? hintArch : os === 'macos' ? base.arch : 'unknown'
    return { os, arch }
  } catch {
    return base
  }
}

export function useDetectedPlatform(): DetectedPlatform {
  const [detected, setDetected] = useState<DetectedPlatform>(() => detectPlatformSync())

  useEffect(() => {
    let cancelled = false
    detectPlatform().then((next) => {
      if (cancelled) return
      setDetected((prev) => (prev.os === next.os && prev.arch === next.arch ? prev : next))
    })
    return () => {
      cancelled = true
    }
  }, [])

  return detected
}

export function downloadCtaLabel(os: Os): string {
  switch (os) {
    case 'macos':
      return t('Download for macOS')
    case 'linux':
      return t('Download for Linux')
    case 'windows':
      return t('Download for Windows')
    default:
      return t('Download ttyl')
  }
}
