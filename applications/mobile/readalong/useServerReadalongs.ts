/**
 * Fork addition: read-alongs kept on the readalong server that are not on
 * this phone yet, for showing them in the library Kindle-style (cover with a
 * download badge; tap to download).
 */
import { useCallback, useEffect, useState } from "react"

import { logger } from "@/logger"

import {
  type Job,
  type ServerConfig,
  downloadResult,
  listJobs,
  loadConfig,
  loadDownloaded,
  rememberDownloaded,
} from "./client"

export type ServerBook = Job & { coverUrl: string }

let downloading: string | null = null

export function useServerReadalongs() {
  const [config, setConfig] = useState<ServerConfig | null>(null)
  const [books, setBooks] = useState<ServerBook[]>([])
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** Refresh the list; resolves to an error message, or null. */
  const sync = useCallback(async (): Promise<string | null> => {
    setSyncing(true)
    try {
      const cfg = await loadConfig()
      setConfig(cfg)
      if (!cfg) {
        setBooks([])
        return null
      }
      const [jobs, downloaded] = await Promise.all([
        listJobs(cfg),
        loadDownloaded(),
      ])
      setBooks(
        jobs
          .filter((job) => job.state === "done" && !downloaded.includes(job.id))
          .map((job) => ({ ...job, coverUrl: `${cfg.url}/jobs/${job.id}/cover` })),
      )
      setError(null)
      return null
    } catch (e) {
      logger.warn("Failed to list the read-alongs on the server")
      logger.warn(e)
      const message = e instanceof Error ? e.message : String(e)
      setError(message)
      return message
    } finally {
      setSyncing(false)
    }
  }, [])

  useEffect(() => {
    void sync()
  }, [sync])

  /**
   * Download one server read-along; returns its local file uri, or null if
   * another download is already running.
   */
  const download = useCallback(
    async (book: ServerBook, onProgress: (fraction: number) => void) => {
      if (!config || downloading) return null
      downloading = book.id
      try {
        const uri = await downloadResult(config, book.id, onProgress)
        await rememberDownloaded(book.id)
        setBooks((current) => current.filter((b) => b.id !== book.id))
        return uri
      } finally {
        downloading = null
      }
    },
    [config],
  )

  return { config, books, syncing, error, sync, download }
}
