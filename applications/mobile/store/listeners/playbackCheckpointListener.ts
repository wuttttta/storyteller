/**
 * Fork addition: save the reading position every few seconds while audio
 * plays, whether the app is on screen or not.
 *
 * Upstream saves the position on each new sentence only while the app is in
 * the foreground (clipChanged is detached in the background), and otherwise
 * only when playback pauses. Killing the app during background playback (a
 * swipe from recents, a crash, an app update) therefore lost everything since
 * the app left the screen; plain audiobooks lost it even in the foreground.
 *
 * The native player keeps emitting positionChanged while it plays, also in
 * the background, so that drives a throttled checkpoint here.
 */
import { createAction } from "@reduxjs/toolkit"

import { logger } from "@/logger"
import { Storyteller } from "@/modules/readium"
import { type AppStore } from "@/store/appState"
import { localApi } from "@/store/localApi"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getIsPlaying,
} from "@/store/selectors/bookshelfSelectors"

import { startAppListening } from "./listenerMiddleware"
import {
  audioSecondsOf,
  recordListening,
  setLastPositionStatus,
} from "./lastPosition"
import { getLocatorFromTrackPosition } from "./syncListeners"

const CHECKPOINT_INTERVAL_MS = 5_000

export const playbackCheckpoint = createAction("fork/playbackCheckpoint")

startAppListening({
  actionCreator: playbackCheckpoint,
  effect: async (_action, listenerApi) => {
    // One checkpoint at a time; ticks that arrive meanwhile are dropped.
    listenerApi.unsubscribe()
    try {
      const state = listenerApi.getState()
      if (!getIsPlaying(state)) return
      const bookUuid = getCurrentlyPlayingBookUuid(state)
      const format = getCurrentlyPlayingFormat(state)
      if (!bookUuid || !format) return

      const track = await Storyteller.getCurrentTrack()
      if (!track) return
      const position = await Storyteller.getPosition()

      const locator = await getLocatorFromTrackPosition(
        bookUuid,
        format,
        track,
        position,
      )
      if (!locator) {
        setLastPositionStatus(`no text position for ${format} audio`)
        return
      }

      // The furthest point listened to, pinned on top of the bookmarks.
      try {
        // If the track list is unavailable, order by track index instead: a
        // track is never 10^6 s long, so index * 10^6 + position still sorts
        // and stays continuous within a track.
        const audioSeconds =
          audioSecondsOf(await Storyteller.getTracks(), track, position) ??
          (await Storyteller.getCurrentTrackIndex()) * 1_000_000 + position
        await recordListening(bookUuid, locator, audioSeconds)
      } catch (e) {
        setLastPositionStatus(
          `error: ${e instanceof Error ? e.message : String(e)}`,
        )
        logger.warn("Failed to update the last position")
        logger.warn(e)
      }

      await listenerApi
        .dispatch(
          localApi.endpoints.updatePosition.initiate(
            { bookUuid, locator, timestamp: Date.now() },
            { track: false },
          ),
        )
        .unwrap()
    } catch (e) {
      setLastPositionStatus(
        `checkpoint error: ${e instanceof Error ? e.message : String(e)}`,
      )
      logger.warn("Failed to save a playback checkpoint")
      logger.warn(e)
    } finally {
      listenerApi.subscribe()
    }
  },
})

export function addPlaybackCheckpoints(store: AppStore) {
  let last = 0
  Storyteller.addListener("positionChanged", () => {
    const now = Date.now()
    if (now - last < CHECKPOINT_INTERVAL_MS) return
    last = now
    store.dispatch(playbackCheckpoint())
  })
}
