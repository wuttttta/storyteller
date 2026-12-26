/**
 * Client for the readalong server (readalong/server in this fork): uploads an
 * EPUB and audiobook files, waits for the server to align them with stalign,
 * and downloads the resulting read-along EPUB (EPUB 3 + Media Overlays).
 */
import * as FileSystem from "expo-file-system/legacy"
import * as SecureStore from "expo-secure-store"
import { PermissionsAndroid, Platform } from "react-native"

import ReadiumModule from "@/modules/readium/src/ReadiumModule"

export const DEFAULT_SERVER_URL = "https://read.varie.lol"

export const LANGUAGES: { code: string; name: string }[] = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "pt", name: "Português" },
  { code: "pl", name: "Polski" },
  { code: "ru", name: "Русский" },
  { code: "ca", name: "Català" },
  { code: "zh", name: "中文" },
  { code: "ja", name: "日本語" },
  { code: "ar", name: "العربية" },
  { code: "is", name: "Íslenska" },
  { code: "fo", name: "Føroyskt" },
  { code: "hy", name: "Հայերեն" },
  { code: "kk", name: "Қазақ" },
  { code: "mt", name: "Malti" },
]

export type JobState = "uploading" | "queued" | "running" | "done" | "failed"

export interface Job {
  id: string
  title: string | null
  state: JobState
  phase: string | null
  progress: number
  error: string | null
  audioSeconds?: number
  resultSize?: number
  queuePosition?: number
  finishedAt?: string
}

export interface ServerConfig {
  url: string
  token: string
}

export interface PickedFile {
  uri: string
  name: string
  size: number | null
}

const URL_KEY = "readalong.serverUrl"
const TOKEN_KEY = "readalong.token"
const ACTIVE_JOB_KEY = "readalong.activeJob"

export async function loadConfig(): Promise<ServerConfig | null> {
  const [url, token] = await Promise.all([
    SecureStore.getItemAsync(URL_KEY),
    SecureStore.getItemAsync(TOKEN_KEY),
  ])
  if (!url || !token) return null
  return { url, token }
}

export async function saveConfig(config: ServerConfig) {
  const url = config.url.trim().replace(/\/+$/, "")
  if (!/^https?:\/\/[^/]+$/.test(url)) {
    throw new Error("The server address should look like https://example.com")
  }
  const token = config.token.trim()
  if (!token) throw new Error("Paste the access token")
  await fetchJson({ url, token }, "/jobs")
  await SecureStore.setItemAsync(URL_KEY, url)
  await SecureStore.setItemAsync(TOKEN_KEY, token)
  return { url, token }
}

export async function loadActiveJob(): Promise<string | null> {
  return SecureStore.getItemAsync(ACTIVE_JOB_KEY)
}

export async function setActiveJob(id: string | null) {
  if (id) await SecureStore.setItemAsync(ACTIVE_JOB_KEY, id)
  else await SecureStore.deleteItemAsync(ACTIVE_JOB_KEY)
}

async function fetchJson<T>(
  config: ServerConfig,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${config.url}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${config.token}`,
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
  } catch {
    throw new Error(`Cannot reach ${config.url}. Check your connection.`)
  }
  const text = await response.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // non-JSON error page from a proxy
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error("The access token is wrong.")
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `Server error ${response.status}`
    throw new Error(message)
  }
  return data as T
}

export function createJob(config: ServerConfig, title: string) {
  return fetchJson<Job>(config, "/jobs", { method: "POST", body: { title } })
}

export async function listJobs(config: ServerConfig) {
  const { jobs } = await fetchJson<{ jobs: Job[] }>(config, "/jobs")
  return jobs
}

// Read-alongs downloaded on this phone, to mark them in "My read-alongs".
const DOWNLOADED_KEY = "readalong.downloaded"

export async function loadDownloaded(): Promise<string[]> {
  try {
    return JSON.parse((await SecureStore.getItemAsync(DOWNLOADED_KEY)) ?? "[]") as string[]
  } catch {
    return []
  }
}

export async function rememberDownloaded(id: string) {
  const ids = await loadDownloaded()
  if (!ids.includes(id)) {
    await SecureStore.setItemAsync(DOWNLOADED_KEY, JSON.stringify([...ids, id]))
  }
}

/** A readable title from the file name the job was created with. */
export function displayTitle(job: Job) {
  return (job.title ?? "Untitled")
    .replace(/_/g, " ")
    .replace(/\s+z[ -]?library.*$/i, "")
    .replace(/[\s,]+$/, "")
    .trim()
}

export function getJob(config: ServerConfig, id: string) {
  return fetchJson<Job>(config, `/jobs/${id}`)
}

export function startJob(config: ServerConfig, id: string, language: string) {
  return fetchJson<Job>(config, `/jobs/${id}/start`, {
    method: "POST",
    body: { language },
  })
}

export async function deleteJob(config: ServerConfig, id: string) {
  try {
    await fetchJson(config, `/jobs/${id}`, { method: "DELETE" })
  } catch {
    // best effort: the server also deletes old jobs on its own
  }
}

/** Upload one file with progress (0..1). */
export async function uploadFile(
  config: ServerConfig,
  path: string,
  file: PickedFile,
  onProgress: (fraction: number) => void,
) {
  const task = FileSystem.createUploadTask(
    `${config.url}${path}`,
    file.uri,
    {
      httpMethod: "PUT",
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/octet-stream",
      },
    },
    ({ totalBytesSent, totalBytesExpectedToSend }) => {
      if (totalBytesExpectedToSend > 0) {
        onProgress(totalBytesSent / totalBytesExpectedToSend)
      }
    },
  )
  const result = await task.uploadAsync()
  if (!result) throw new Error(`Upload of ${file.name} was cancelled`)
  if (result.status < 200 || result.status >= 300) {
    let message = `Upload of ${file.name} failed (${result.status})`
    try {
      const body = JSON.parse(result.body) as { error?: string }
      if (body.error) message = `${file.name}: ${body.error}`
    } catch {
      // keep the generic message
    }
    throw new Error(message)
  }
}

/** Download the finished EPUB into the cache directory; returns its uri. */
export async function downloadResult(
  config: ServerConfig,
  id: string,
  onProgress: (fraction: number) => void,
) {
  const target = `${FileSystem.cacheDirectory}readalong-${id}.epub`
  const download = FileSystem.createDownloadResumable(
    `${config.url}/jobs/${id}/result`,
    target,
    { headers: { Authorization: `Bearer ${config.token}` } },
    ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
      if (totalBytesExpectedToWrite > 0) {
        onProgress(totalBytesWritten / totalBytesExpectedToWrite)
      }
    },
  )
  const result = await download.downloadAsync()
  if (!result || result.status !== 200) {
    await FileSystem.deleteAsync(target, { idempotent: true })
    throw new Error(`Download failed (${result?.status ?? "cancelled"})`)
  }
  return result.uri
}

/** Remove cached copies of picked files and old downloads. */
export async function cleanCache(keep: string[] = []) {
  const dir = FileSystem.cacheDirectory
  if (!dir) return
  const names = await FileSystem.readDirectoryAsync(dir).catch(() => [])
  await Promise.all(
    names
      .filter((n) => n.startsWith("readalong-") && n.endsWith(".epub"))
      .map((n) => `${dir}${n}`)
      .filter((uri) => !keep.includes(uri))
      .map((uri) => FileSystem.deleteAsync(uri, { idempotent: true })),
  )
}

export async function deletePicked(files: PickedFile[]) {
  await Promise.all(
    files.map((f) =>
      FileSystem.deleteAsync(f.uri, { idempotent: true }).catch(() => {}),
    ),
  )
}

export function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

// ----- Background jobs (fork: android ReadalongWorker) ----------------------
//
// The app creates the job, writes the spec below and hands over to a native
// background worker that uploads, waits for the server and downloads the
// result, with a progress notification, so the app does not have to stay
// open. The worker reports through STATE_FILE; the app imports the finished
// read-along the next time it is open (importFinishedReadalong).

const SPEC_FILE = `${FileSystem.documentDirectory}readalong-job.json`
const STATE_FILE = `${FileSystem.documentDirectory}readalong-state.json`

export interface BackgroundState {
  jobId: string
  title?: string
  phase?: "upload" | "server" | "download" | "done" | "failed"
  text?: string
  progress?: number
  error?: string
  resultUri?: string
}

function toPath(uri: string) {
  return decodeURIComponent(uri.replace(/^file:\/\//, ""))
}

async function sizeOf(file: PickedFile) {
  if (file.size) return file.size
  const info = await FileSystem.getInfoAsync(file.uri)
  return info.exists ? info.size : 0
}

export async function startBackgroundJob(
  config: ServerConfig,
  job: Job,
  language: string,
  title: string,
  epub: PickedFile,
  audio: PickedFile[],
) {
  if (Platform.OS === "android" && Number(Platform.Version) >= 33) {
    // Without it the work still runs, only the progress is not shown.
    await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    ).catch(() => undefined)
  }
  const files = await Promise.all(
    [epub, ...audio].map(async (file, i) => ({
      kind: i === 0 ? "epub" : "audio",
      name: file.name,
      path: toPath(file.uri),
      size: await sizeOf(file),
    })),
  )
  const spec = {
    serverUrl: config.url,
    token: config.token,
    jobId: job.id,
    title,
    language,
    files,
  }
  await FileSystem.deleteAsync(STATE_FILE, { idempotent: true })
  await FileSystem.writeAsStringAsync(SPEC_FILE, JSON.stringify(spec))
  ReadiumModule.startReadalongWork()
}

export async function readBackgroundState(): Promise<BackgroundState | null> {
  try {
    const info = await FileSystem.getInfoAsync(STATE_FILE)
    if (!info.exists) {
      const spec = await FileSystem.getInfoAsync(SPEC_FILE)
      if (!spec.exists) return null
      const raw = await FileSystem.readAsStringAsync(SPEC_FILE)
      const { jobId, title } = JSON.parse(raw) as { jobId: string; title: string }
      return { jobId, title, phase: "upload", text: "Starting…" }
    }
    return JSON.parse(
      await FileSystem.readAsStringAsync(STATE_FILE),
    ) as BackgroundState
  } catch {
    return null
  }
}

export async function clearBackgroundState() {
  await FileSystem.deleteAsync(STATE_FILE, { idempotent: true })
  await FileSystem.deleteAsync(SPEC_FILE, { idempotent: true })
}

export async function cancelBackgroundJob(config: ServerConfig | null) {
  ReadiumModule.cancelReadalongWork()
  const state = await readBackgroundState()
  if (config && state) await deleteJob(config, state.jobId)
  await clearBackgroundState()
  await setActiveJob(null)
}

let importing = false

/**
 * If the background worker has finished a read-along, add it to the library.
 * Returns true when it did. Safe to call from several places at once.
 */
export async function importFinishedReadalong(
  onImport: (uri: string) => void,
): Promise<boolean> {
  if (importing) return false
  importing = true
  try {
    const state = await readBackgroundState()
    if (state?.phase !== "done" || !state.resultUri) return false
    const info = await FileSystem.getInfoAsync(state.resultUri)
    await rememberDownloaded(state.jobId)
    await clearBackgroundState()
    await setActiveJob(null)
    if (!info.exists) return false
    onImport(state.resultUri)
    return true
  } finally {
    importing = false
  }
}
