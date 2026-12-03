// The home page (docs/designs/landing.html): the product on the first
// screen, then one claim per section, each shown in the app's own UI.

import { Footer, Nav } from '@/components/chrome.tsx'
import { Agents, StatusAndKeys } from '@/home/crew.tsx'
import { Hero } from '@/home/hero.tsx'
import { Cta, Features, Questions } from '@/home/more.tsx'
import { IPhoneAndCli } from '@/home/reach.tsx'
import { Artifacts, Projects } from '@/home/work.tsx'
import '@/home/home.css'

export function App() {
  return (
    <div className="home min-h-screen overflow-x-clip">
      <Nav />
      <main className="page" id="top">
        <Hero />
        <Agents />
        <StatusAndKeys />
        <Projects />
        <Artifacts />
        <IPhoneAndCli />
        <Features />
        <Questions />
        <Cta />
      </main>
      <Footer />
    </div>
  )
}
