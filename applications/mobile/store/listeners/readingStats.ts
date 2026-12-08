/**
 * Fork addition: reading statistics, pages per book per day.
 *
 * The app keeps only each book's current position, no history, so pages are
 * recorded from here on: every saved position (page turns while reading,
 * sentences while listening, playback checkpoints) that moves a book forward
 * by a normal step adds that many pages to today's count for the book.
 * Text already counted is not counted again, and jumps of more than
 * MAX_STEP_PAGES (table of contents, search, bookmarks) are not counted.
 *
 * Pages are the app's own paperback pages (Readium positions divided by
 * PAPERBACK_PAGE_SCALE), the same pages shown in the bookmarks list. Plain
 * audiobooks have no pages and are not counted.
 */
import AsyncStorage from "@react-native-async-storage/async-storage"
import { useEffect, useState } from "react"
import { AppState } from "react-native"

import { positionToPageCount } from "@/links"
import { logger } from "@/logger"
import { localApi } from "@/store/localApi"
import { getCurrentlyPlayingFormat } from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

const STORAGE_KEY = "fork.readingStats.v1"
const MAX_STEP_PAGES = 20
const KEEP_DAYS = 400
const SAVE_DELAY_MS = 5_000

export type ReadingStats = {
  /** Local date "YYYY-MM-DD" → book uuid → pages. */
  days: Record<string, Record<string, number>>
  /** Book uuid → last seen totalProgression (0..1). */
  last: Record<string, number>
}

let stats: ReadingStats = { days: {}, last: {} }
let loaded: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
const subscribers = new Set<() => void>()
const totalPagesCache = new Map<string, number>()

export function dayKey(date: Date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function load() {
  loaded ??= (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ReadingStats>
        stats = { days: parsed.days ?? {}, last: parsed.last ?? {} }
      }
    } catch (e) {
      logger.warn("Failed to load reading statistics")
      logger.warn(e)
    }
  })()
  return loaded
}

async function save() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  try {
    const cutoff = dayKey(new Date(Date.now() - KEEP_DAYS * 86_400_000))
    for (const day of Object.keys(stats.days)) {
      if (day < cutoff) delete stats.days[day]
    }
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(stats))
  } catch (e) {
    logger.warn("Failed to save reading statistics")
    logger.warn(e)
  }
}

function scheduleSave() {
  saveTimer ??= setTimeout(() => void save(), SAVE_DELAY_MS)
}

AppState.addEventListener("change", (state) => {
  if (state !== "active" && saveTimer) void save()
})

export async function getReadingStats(): Promise<ReadingStats> {
  await load()
  return stats
}

/** Re-renders when pages are recorded. */
export function useReadingStats() {
  const [value, setValue] = useState<ReadingStats | null>(null)
  useEffect(() => {
    let live = true
    const update = () => {
      if (live) setValue({ days: { ...stats.days }, last: stats.last })
    }
    void load().then(update)
    subscribers.add(update)
    return () => {
      live = false
      subscribers.delete(update)
    }
  }, [])
  return value
}

startAppListening({
  matcher: localApi.endpoints.updatePosition.matchFulfilled,
  effect: async (action, listenerApi) => {
    try {
      const { bookUuid, locator } = action.meta.arg.originalArgs
      const progression = locator.locations?.totalProgression
      if (progression === undefined || !Number.isFinite(progression)) return

      const format = getCurrentlyPlayingFormat(listenerApi.getState())
      if (format !== "ebook" && format !== "readaloud") return

      let totalPages = totalPagesCache.get(bookUuid)
      if (totalPages === undefined) {
        const positions = await listenerApi
          .dispatch(
            localApi.endpoints.getBookPositions.initiate(
              { bookUuid, format },
              { subscribe: false },
            ),
          )
          .unwrap()
        if (!positions?.length) return
        totalPages = positionToPageCount(positions.length)
        totalPagesCache.set(bookUuid, totalPages)
      }

      await load()
      // `last` is a high-water mark: small steps back (the reader reporting
      // the top of the page while the audio is further down it, re-reading a
      // paragraph) leave it in place, so the same text is not counted twice;
      // a jump of more than MAX_STEP_PAGES either way moves it uncounted.
      const previous = stats.last[bookUuid]
      const pages =
        previous === undefined ? 0 : (progression - previous) * totalPages
      if (previous === undefined || Math.abs(pages) > MAX_STEP_PAGES) {
        stats.last[bookUuid] = progression
      } else if (pages > 0) {
        stats.last[bookUuid] = progression
        const day = dayKey(new Date())
        const books = (stats.days[day] ??= {})
        books[bookUuid] = (books[bookUuid] ?? 0) + pages
        subscribers.forEach((notify) => {
          notify()
        })
      }
      scheduleSave()
    } catch (e) {
      logger.warn("Failed to record reading statistics")
      logger.warn(e)
    }
  },
})
