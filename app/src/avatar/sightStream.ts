// The user's camera stream, shared. sight.ts opens the one and only
// getUserMedia and puts the stream here; anything else that wants to show
// the picture (her TV in the room) subscribes instead of opening the camera
// a second time. Nobody but sight.ts stops the tracks.
let current: MediaStream | null = null
const listeners = new Set<(stream: MediaStream | null) => void>()

export const sightStream = () => current

// Setting null only clears when the stream going away is still the current
// one, so a late stop of an old camera cannot hide a new one.
export function setSightStream(stream: MediaStream | null, from?: MediaStream) {
  if (!stream && from && current !== from) return
  current = stream
  listeners.forEach((fn) => fn(current))
}

export function onSightStream(fn: (stream: MediaStream | null) => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
