import { useSyncExternalStore } from 'react'
import type { RoomStage } from './roomStage'

// One RoomStage is shared by every way of showing her (ROOM-18): the room view
// and the Full, Compact and Only-her views draw the same room and the same
// model, so only one VRM is ever loaded. HerRoom owns the stage and puts its
// canvas into whichever slot is on screen; the avatar feeds it her face.

interface Shared {
  slot: HTMLElement | null
  stage: RoomStage | null
  ready: boolean
  // Seeing the room through her eyes; kept here so a new stage takes it up.
  eyes: boolean
  // Third person, first person (her eyes) or god (the free camera).
  cam: CamMode
}

export type CamMode = 'third' | 'first' | 'god'

let now: Shared = { slot: null, stage: null, ready: false, eyes: false, cam: 'third' }
const subs = new Set<() => void>()

function set(next: Partial<Shared>) {
  now = { ...now, ...next }
  subs.forEach((f) => f())
}

// The element the room's canvas should sit in; null when it is leaving.
export const setRoomSlot = (slot: HTMLElement | null) => set({ slot })
export const setRoomStage = (stage: RoomStage | null) => {
  if (stage) {
    stage.setCam(now.cam)
    // The F and Escape keys change it from inside the stage.
    stage.onCam = (cam) => set({ cam, eyes: cam === 'first' })
  }
  set({ stage, ready: false })
}
export const setRoomCam = (cam: CamMode) => {
  now.stage?.setCam(cam)
  set({ cam, eyes: cam === 'first' })
}
export const setRoomEyes = (eyes: boolean) => setRoomCam(eyes ? 'first' : 'third')
export const setRoomReady = (ready: boolean) => set({ ready })
export const roomShared = () => now

export function onRoomShared(f: () => void) {
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}

export function useRoomShared(): Shared {
  return useSyncExternalStore(onRoomShared, roomShared)
}
