import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// Project-home input while a mate and the Captain panel are open: the POST's two lines reach the
// already-mounted Captain transcript through `router_chat`, and the mate tile comes back when
// the mate's avatar is chosen (it is hidden by design while the explicit home is open).

const subs = new Set<any>()
let root: Root
const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const $ = (sel: string) => document.querySelector(sel)
const mod0 = () => act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', metaKey: true, bubbles: true, cancelable: true })))

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/?crew' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const { setPlatformForTests } = await import('../lib/keys.ts')
  setPlatformForTests('mac')
  const { createDemoBridge } = await import('../lib/demo.ts')
  const { Window } = await import('./Window.tsx')
  const shell = createDemoBridge()
  const listen = shell.onEvent
  shell.onEvent = cb => { subs.add(cb); const off = listen(cb); return () => {subs.delete(cb);off()} }
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(createElement(Window, { shell, sheet: null })))
  await settle(400)
})

afterAll(async () => {
  await act(async () => root.unmount())
  GlobalRegistrator.unregister()
})

test('project submit then panel transcripts', async()=>{
 const key = async(key:string, code:string, metaKey=true)=>{await act(async()=>void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown',{key,code,metaKey,bubbles:true,cancelable:true})));await settle()}
 await key('1','Digit1')
 if (!$('[data-box]')) {
   await key('p','KeyP')
   await act(async()=>document.querySelectorAll<HTMLButtonElement>('.home-face')[1]!.click())
   await settle(180)
 }
 const box=$('[data-box]')!
 const id=(box as HTMLElement).dataset.box
 const emit=async(tag:string)=>{await act(async()=>{for(const cb of subs){cb({type:'message',message:{id:tag,mate_id:id,role:'mate',text:tag,created_at:Date.now()}});cb({type:'router_chat',workspace:1,message:{id:tag,role:'router',text:tag,created_at:Date.now(),tasks:[]}})}});await settle()}
 if (!$('.router-panel')) await mod0()
 await emit('before-probe')
 const check=(tag:string)=>{expect(box.querySelector('.messages')?.textContent).toContain(tag);expect($('.router-panel')?.textContent).toContain(tag)}
 check('before-probe')
 await key('p','KeyP')
 const field=$('.home-ask textarea') as HTMLTextAreaElement
 await act(async()=>field.focus())
 const props=Object.entries(field).find(([k])=>k.startsWith('__reactProps$'))![1]
 await act(async()=>props.onChange({target:{value:'panel probe'},currentTarget:field}))
 await act(async()=>document.querySelector<HTMLButtonElement>('.home-ask-send')!.click());await settle(1200); 
 expect($('.home-captain-text')?.textContent).toContain('Got it.')
 expect($('.router-panel')?.textContent).toContain('panel probe')
 expect($('.router-panel')?.textContent).toContain('Got it.')
 
 await emit('during-probe')
 check('during-probe')
 await act(async()=>document.querySelector<HTMLButtonElement>('.home-face[title="Captain"]')!.click())
 await settle()
 await act(async()=>document.querySelectorAll<HTMLButtonElement>('.home-face')[1]!.click())
 await settle()
 expect((box.closest('.tile') as HTMLElement | null)?.style.visibility).not.toBe('hidden')
 check('before-probe');check('during-probe')
 await emit('after-probe');check('after-probe')
}, 30_000)
