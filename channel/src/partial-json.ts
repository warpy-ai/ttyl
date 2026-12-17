// Reading JSON that is still being written (a tool call's input as the model streams it).

const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }

/**
 * The value of a top-level string field in JSON that is still being
 * written, as far as it goes: `{"text": "Hel` gives `Hel`. Null until the
 * field starts. An escape cut off at the end is left out until it is whole.
 */
export function partialJsonString(json: string, key: string): string | null {
  const m = new RegExp(`[{,]\\s*"${key}"\\s*:\\s*"`).exec(json)
  if (!m) return null
  let out = ''
  for (let i = m.index + m[0].length; i < json.length; i++) {
    const c = json[i]
    if (c === '"') break
    if (c !== '\\') {
      out += c
      continue
    }
    const e = json[i + 1]
    if (e === undefined) break
    if (e === 'u') {
      const hex = json.slice(i + 2, i + 6)
      if (hex.length < 4) break
      out += String.fromCharCode(parseInt(hex, 16))
      i += 5
    } else {
      out += ESCAPES[e] ?? e
      i += 1
    }
  }
  return out
}
