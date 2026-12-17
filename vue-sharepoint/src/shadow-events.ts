import { on as delegate, off as remove } from 'evtd/es/index.js'
import { sharePointRoot } from './host'

type Options = boolean | AddEventListenerOptions
const outside = {
  clickoutside: new WeakMap<EventTarget, Map<EventListener, AbortController>>(),
  mousemoveoutside: new WeakMap<EventTarget, Map<EventListener, AbortController>>(),
}

// Keep Naive UI's document listeners local to the embedded app. The two
// synthetic outside events also bind to document internally in evtd.
export function on(type: string, target: EventTarget, handler: EventListener, options?: Options) {
  const root = sharePointRoot()
  if (!root) return delegate(type, target, handler, typeof options === 'boolean' ? { capture: options } : options)
  if (type !== 'clickoutside' && type !== 'mousemoveoutside') {
    return (target === document ? root : target).addEventListener(type, handler, options)
  }
  const listeners = outside[type].get(target) ?? new Map<EventListener, AbortController>()
  outside[type].set(target, listeners)
  if (listeners.has(handler)) return
  const controller = new AbortController()
  listeners.set(handler, controller)
  const capture = typeof options === 'boolean' ? options : options?.capture
  const listen = (name: string, fn: EventListener) =>
    root.addEventListener(name, fn, { capture, signal: controller.signal })
  let pressedOutside = type === 'mousemoveoutside'
  const start = (e: Event) => { pressedOutside = !e.composedPath().includes(target) }
  const finish = (e: Event) => {
    if (pressedOutside && !e.composedPath().includes(target)) handler(e)
  }
  if (type === 'clickoutside') {
    listen('mousedown', start)
    listen('touchstart', start)
    listen('mouseup', finish)
    listen('touchend', finish)
  } else {
    listen('mousemove', finish)
    listen('touchstart', finish)
  }
}

export function off(type: string, target: EventTarget, handler: EventListener, options?: Options) {
  const root = sharePointRoot()
  if (!root) return remove(type, target, handler, typeof options === 'boolean' ? { capture: options } : options)
  if (type === 'clickoutside' || type === 'mousemoveoutside') {
    const listeners = outside[type].get(target)
    listeners?.get(handler)?.abort()
    listeners?.delete(handler)
    return
  }
  const source = target === document ? root : target
  source.removeEventListener(type, handler, options)
}
