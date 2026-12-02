// Pictures posts place with a fenced block: ```figure <name>```.

import type { ReactNode } from 'react'
import { Quadrant } from './quadrant.tsx'
import { CrewReplay } from './replay.tsx'

export const FIGURES: Record<string, () => ReactNode> = {
  'where-ttyl-sits': () => <Quadrant />,
  'crew-replay': () => <CrewReplay />,
}
