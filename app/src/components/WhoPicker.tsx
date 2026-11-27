// "Who can use it": every profile, or only the ones picked. Shared by the
// Apps and Skills tabs. `who` undefined means every profile.

import { toggleProfile, whoText } from '../lib/apps.ts'

export function WhoPicker({
  id,
  profiles,
  who,
  setWho,
  busy,
}: {
  id: string
  profiles: string[]
  who: string[] | undefined
  setWho: (who: string[] | undefined) => void
  busy?: boolean
}) {
  return (
    <fieldset className="app-who">
      <legend>Who can use it</legend>
      <label className={`app-opt${who === undefined ? ' on' : ''}`}>
        <input type="radio" name={`who-${id}`} checked={who === undefined} onChange={() => setWho(undefined)} />
        <span>
          <span>Every profile</span>
          <small className="dim">
            {profiles.length ? `${profiles.join(', ')}, and any you add later` : 'Including profiles you add later'}
          </small>
        </span>
      </label>
      <label className={`app-opt${who !== undefined ? ' on' : ''}`}>
        <input
          type="radio"
          name={`who-${id}`}
          checked={who !== undefined}
          onChange={() => setWho(who ?? (profiles.includes('default') ? ['default'] : profiles.slice(0, 1)))}
        />
        <span>
          <span>Only some profiles</span>
          <small className="dim">{who ? whoText(who) : 'Pick the profiles whose mates get it'}</small>
        </span>
      </label>
      {who !== undefined && (
        <div className="app-profiles">
          {profiles.map((p) => (
            <button
              key={p}
              type="button"
              className={`chip${who.includes(p) ? ' on' : ''}`}
              aria-pressed={who.includes(p)}
              disabled={busy || (who.length === 1 && who.includes(p))}
              onClick={() => setWho(toggleProfile(who, p, profiles))}
            >
              {p}
            </button>
          ))}
        </div>
      )}
    </fieldset>
  )
}
