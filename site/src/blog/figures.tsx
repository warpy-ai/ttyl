// Pictures posts place with a fenced block: ```figure <name>```.

import type { ReactNode } from 'react'
import { Quadrant } from './quadrant.tsx'
import { AssignReplay } from './crew-replays.tsx'
import { ImportFlow, OfferTeam } from './import-widgets.tsx'
import { CrewReplay } from './replay.tsx'
import { RouterFlow } from './router-widget.tsx'

export const FIGURES: Record<string, () => ReactNode> = {
  'where-ttyl-sits': () => <Quadrant />,
  'crew-replay': () => <CrewReplay />,
  'import-flow': () => <ImportFlow />,
  'assign-replay': () => <AssignReplay />,
  'offer-team': () => <OfferTeam />,
  'router-flow': () => <RouterFlow />,
}
