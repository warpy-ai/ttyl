// From Rare UI (https://rareui.com). Copyright (c) 2026 Swami Malode. See app/THIRD_PARTY.md.
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
