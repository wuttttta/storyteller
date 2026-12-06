/**
 * Fork addition: "Last position", the furthest point listened to in each book.
 *
 * It is shown pinned on top of the bookmarks and only ever moves forward, so
 * an accidental tap, page turn, search or chapter jump can never lose it.
 *
 * It advances only after 30 s of uninterrupted listening: right after any
 * jump (forward or back) the clock starts again, so jumping ahead and
 * listening for a few seconds does not move it.
 */
import AsyncStorage from "@react-native-async-storage/async-storage"
import { useEffect, useState } from "react"

import { logger } from "@/logger"
import {
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"

export type LastPosition = {
  locator: ReadiumLocator
  /** Seconds into the whole audio, across tracks. */
  audioSeconds: number
  updatedAt: number
}

/** Uninterrupted listening needed before the mark moves. */
const MIN_RUN_MS = 30_000
/** Checkpoints further apart than this are not one run. */
const MAX_GAP_MS = 20_000
/** Fastest playback speed allowed for, plus slack, to tell play from a jump. */
const MAX_SPEED = 4
const SLACK_SECONDS = 10

function key(bookUuid: UUID) {
  return `fork.lastPosition.${bookUuid}`
}

export async function getLastPosition(
  bookUuid: UUID,
): Promise<LastPosition | null> {
  try {
    const raw = await AsyncStorage.getItem(key(bookUuid))
    return raw ? (JSON.parse(raw) as LastPosition) : null
  } catch (e) {
    logger.warn("Failed to read the last position")
    logger.warn(e)
    return null
  }
}

export function useLastPosition(bookUuid: UUID | undefined) {
  const [lastPosition, setLastPosition] = useState<LastPosition | null>(null)
  useEffect(() => {
    if (!bookUuid) return
    let live = true
    void getLastPosition(bookUuid).then((value) => {
      if (live) setLastPosition(value)
    })
    return () => {
      live = false
    }
  }, [bookUuid])
  return lastPosition
}

export function audioSecondsOf(
  tracks: StorytellerTrack[],
  track: StorytellerTrack,
  position: number,
) {
  let seconds = 0
  for (const t of tracks) {
    if (t.relativeUri === track.relativeUri) return seconds + position
    seconds += t.duration
  }
  return null
}

/**
 * What the last playback checkpoint did, shown while a book has no last
 * position yet, so a screenshot tells why it is still empty.
 */
let status = "no audio checkpoint yet in this session"
export function setLastPositionStatus(value: string) {
  status = value
}
export function getLastPositionStatus() {
  return status
}

let run: {
  bookUuid: UUID
  audioSeconds: number
  at: number
  startedAt: number
} | null = null

/** Called on every playback checkpoint (every ~5 s while audio plays). */
export async function recordListening(
  bookUuid: UUID,
  locator: ReadiumLocator,
  audioSeconds: number,
) {
  const now = Date.now()
  const continuous =
    run !== null &&
    run.bookUuid === bookUuid &&
    now - run.at <= MAX_GAP_MS &&
    audioSeconds >= run.audioSeconds &&
    audioSeconds - run.audioSeconds <=
      ((now - run.at) / 1000) * MAX_SPEED + SLACK_SECONDS
  const startedAt = continuous && run ? run.startedAt : now
  run = { bookUuid, audioSeconds, at: now, startedAt }
  if (now - startedAt < MIN_RUN_MS) {
    status = `listening for ${Math.round((now - startedAt) / 1000)} s of ${MIN_RUN_MS / 1000} s`
    return
  }

  const stored = await getLastPosition(bookUuid)
  if (stored && stored.audioSeconds >= audioSeconds) return
  const next: LastPosition = { locator, audioSeconds, updatedAt: now }
  await AsyncStorage.setItem(key(bookUuid), JSON.stringify(next))
  status = "saved"
}
