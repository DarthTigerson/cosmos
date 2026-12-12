// Whether she is speaking aloud right now, shared. The Speaker in speech.ts
// knows when playback starts and ends (its onState); Avatar.tsx puts that
// here, and anything else that wants to move with her voice (her body in the
// room) subscribes. Nobody else decides this.
let speaking = false
const listeners = new Set<(on: boolean) => void>()

export const herSpeaking = () => speaking

export function setHerSpeaking(on: boolean) {
  if (on === speaking) return
  speaking = on
  listeners.forEach((fn) => fn(on))
}

export function onHerSpeaking(fn: (on: boolean) => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
