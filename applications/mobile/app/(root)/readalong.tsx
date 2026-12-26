/**
 * "Create read-along": pick an EPUB and its audiobook, send them to the
 * readalong server (this fork's readalong/server), wait while it syncs text
 * and audio, then import the finished read-along EPUB into the library.
 */
import * as DocumentPicker from "expo-document-picker"
import { useKeepAwake } from "expo-keep-awake"
import { useRouter } from "expo-router"
import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, View } from "react-native"
import { KeyboardAwareScrollView } from "react-native-keyboard-controller"
import { useDispatch } from "react-redux"

import { ScreenBackButton } from "@/components/ScreenBackButton"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { usesSystemHeader } from "@/lib/nativeChrome"
import { cn } from "@/lib/utils"
import {
  type BackgroundState,
  DEFAULT_SERVER_URL,
  type Job,
  LANGUAGES,
  type PickedFile,
  type ServerConfig,
  cancelBackgroundJob,
  cleanCache,
  createJob,
  deleteJob,
  deletePicked,
  downloadResult,
  formatBytes,
  getJob,
  importFinishedReadalong,
  loadActiveJob,
  loadConfig,
  readBackgroundState,
  rememberDownloaded,
  saveConfig,
  setActiveJob,
  startBackgroundJob,
} from "@/readalong/client"
import { bookImported } from "@/store/actions"

type Status =
  | { kind: "idle" }
  | { kind: "background"; state: BackgroundState }
  | { kind: "server"; job: Job }
  | { kind: "downloading"; progress: number }
  | { kind: "error"; message: string }

const POLL_MS = 5000

function percent(fraction: number) {
  return `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`
}

function toPicked(asset: DocumentPicker.DocumentPickerAsset): PickedFile {
  return { uri: asset.uri, name: asset.name, size: asset.size ?? null }
}

function KeepAwake() {
  useKeepAwake()
  return null
}

function ProgressBar({ fraction }: { fraction: number }) {
  return (
    <View className="bg-secondary h-2 w-full overflow-hidden rounded-full">
      <View
        className="bg-primary h-2 rounded-full"
        style={{ width: percent(fraction) as `${number}%` }}
      />
    </View>
  )
}

function serverStatusText(job: Job) {
  switch (job.state) {
    case "uploading":
      return "Waiting for files"
    case "queued":
      return job.queuePosition && job.queuePosition > 1
        ? `Waiting for ${job.queuePosition - 1} other book(s) to finish`
        : "Starting…"
    case "running":
      return job.phase === "analysing audio"
        ? `Listening to the audiobook · ${percent(job.progress)}`
        : job.phase === "marking up text"
          ? "Reading the book"
          : "Matching sentences to the audio"
    case "done":
      return "Done"
    case "failed":
      return "Failed"
  }
}

export default function ReadalongPage() {
  const router = useRouter()
  const dispatch = useDispatch()

  const [config, setConfig] = useState<ServerConfig | null>(null)
  const [editingServer, setEditingServer] = useState(false)
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_URL)
  const [token, setToken] = useState("")
  const [savingServer, setSavingServer] = useState(false)

  const [epub, setEpub] = useState<PickedFile | null>(null)
  const [audio, setAudio] = useState<PickedFile[]>([])
  const [language, setLanguage] = useState("en")
  const [status, setStatus] = useState<Status>({ kind: "idle" })
  const [loaded, setLoaded] = useState(false)

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const finish = useCallback(
    async (cfg: ServerConfig, job: Job) => {
      setStatus({ kind: "downloading", progress: 0 })
      const uri = await downloadResult(cfg, job.id, (progress) => {
        if (alive.current) setStatus({ kind: "downloading", progress })
      })
      await setActiveJob(null)
      await rememberDownloaded(job.id)
      dispatch(bookImported({ url: uri, from: "home" }))
      router.replace("/")
    },
    [dispatch, router],
  )

  /** Poll the server until the job is done or failed. */
  const follow = useCallback(
    async (cfg: ServerConfig, id: string) => {
      for (;;) {
        if (!alive.current) return
        const job = await getJob(cfg, id)
        if (!alive.current) return
        if (job.state === "done") return finish(cfg, job)
        if (job.state === "failed") {
          await deleteJob(cfg, id)
          await setActiveJob(null)
          setStatus({
            kind: "error",
            message: job.error ?? "The server could not create the read-along.",
          })
          return
        }
        setStatus({ kind: "server", job })
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
    },
    [finish],
  )

  /** Show what the background worker is doing until it finishes. */
  const watchBackground = useCallback(async () => {
    for (;;) {
      if (!alive.current) return
      const imported = await importFinishedReadalong((url) => {
        dispatch(bookImported({ url, from: "home" }))
      })
      if (imported) {
        if (alive.current) router.replace("/")
        return
      }
      const state = await readBackgroundState()
      if (!alive.current) return
      if (!state) {
        setStatus({ kind: "idle" })
        return
      }
      if (state.phase === "failed") {
        await cancelBackgroundJob(null)
        setStatus({
          kind: "error",
          message: state.error ?? "The read-along could not be created.",
        })
        return
      }
      setStatus({ kind: "background", state })
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }, [dispatch, router])

  const fail = useCallback((e: unknown) => {
    if (!alive.current) return
    setStatus({
      kind: "error",
      message: e instanceof Error ? e.message : String(e),
    })
  }, [])

  // Load the server settings and resume a job left running on the server.
  useEffect(() => {
    void (async () => {
      const cfg = await loadConfig()
      setConfig(cfg)
      if (cfg) setServerUrl(cfg.url)
      setLoaded(true)
      if (await readBackgroundState()) {
        await watchBackground()
        return
      }
      // A job started by an older version, followed from the app.
      const active = await loadActiveJob()
      if (cfg && active) {
        try {
          await follow(cfg, active)
        } catch (e) {
          if (e instanceof Error && /No such job/.test(e.message)) {
            await setActiveJob(null)
            setStatus({ kind: "idle" })
          } else {
            fail(e)
          }
        }
      }
    })()
  }, [follow, fail, watchBackground])

  async function onSaveServer() {
    setSavingServer(true)
    try {
      const saved = await saveConfig({ url: serverUrl, token })
      setConfig(saved)
      setToken("")
      setEditingServer(false)
    } catch (e) {
      Alert.alert(
        "Could not connect",
        e instanceof Error ? e.message : String(e),
      )
    } finally {
      setSavingServer(false)
    }
  }

  async function pickEpub() {
    const result = await DocumentPicker.getDocumentAsync({
      type: ["application/epub+zip", "application/octet-stream"],
      copyToCacheDirectory: true,
    })
    const asset = result.canceled ? undefined : result.assets[0]
    if (!asset) return
    if (!asset.name.toLowerCase().endsWith(".epub")) {
      Alert.alert("Not an EPUB", `${asset.name} is not an .epub file.`)
      return
    }
    if (epub) await deletePicked([epub])
    setEpub(toPicked(asset))
  }

  async function pickAudio() {
    const result = await DocumentPicker.getDocumentAsync({
      type: ["audio/*", "video/mp4", "application/octet-stream"],
      multiple: true,
      copyToCacheDirectory: true,
    })
    if (result.canceled || !result.assets.length) return
    await deletePicked(audio)
    const files = result.assets
      .map(toPicked)
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }),
      )
    setAudio(files)
  }

  async function onCreate() {
    if (!config || !epub || !audio.length) return
    let jobId: string | null = null
    try {
      await cleanCache()
      const title = epub.name.replace(/\.epub$/i, "")
      const job = await createJob(config, title)
      jobId = job.id
      await setActiveJob(job.id)
      // From here a background worker does the rest, with a notification:
      // the app can be closed (see ReadalongWorker.kt).
      await startBackgroundJob(config, job, language, title, epub, audio)
      jobId = null
      setEpub(null)
      setAudio([])
      await watchBackground()
    } catch (e) {
      if (jobId) {
        await deleteJob(config, jobId)
        await setActiveJob(null)
      }
      fail(e)
    }
  }

  async function onCancel() {
    await cancelBackgroundJob(config)
    const active = await loadActiveJob()
    if (config && active) await deleteJob(config, active)
    await setActiveJob(null)
    router.replace("/")
  }

  const busy = status.kind === "server" || status.kind === "downloading"
  const audioBytes = audio.reduce((sum, f) => sum + (f.size ?? 0), 0)
  const showServerForm = loaded && (!config || editingServer)

  return (
    <KeyboardAwareScrollView
      contentContainerClassName={cn(
        "items-stretch px-safe-or-8",
        !usesSystemHeader && "pt-safe",
      )}
      contentInsetAdjustmentBehavior={usesSystemHeader ? "automatic" : "never"}
    >
      <ScreenBackButton fallback="/" />
      {busy && <KeepAwake />}
      <View className="gap-5 pb-8">
        <Text variant="muted">
          Pick a book and its audiobook. The server listens to the audiobook,
          finds where each sentence is read, and sends back a book that plays
          with the text highlighted.
        </Text>

        {showServerForm && (
          <View className="gap-3">
            <Text variant="large">Server</Text>
            <Input
              accessibilityLabel="Read-along server address"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={serverUrl}
              onChangeText={setServerUrl}
            />
            <Input
              accessibilityLabel="Access token"
              placeholder="Access token"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              value={token}
              onChangeText={setToken}
            />
            <Button
              size="flex"
              disabled={savingServer || !token.trim()}
              onPress={onSaveServer}
            >
              <Text>{savingServer ? "Connecting…" : "Save"}</Text>
            </Button>
          </View>
        )}

        {config && !editingServer && status.kind === "idle" && (
          <View className="gap-5">
            <View className="gap-2">
              <Text variant="large">Book</Text>
              <Button variant="secondary" size="flex" onPress={pickEpub}>
                <Text numberOfLines={1}>
                  {epub ? epub.name : "Choose EPUB"}
                </Text>
              </Button>
            </View>

            <View className="gap-2">
              <Text variant="large">Audiobook</Text>
              <Button variant="secondary" size="flex" onPress={pickAudio}>
                <Text numberOfLines={1}>
                  {audio.length
                    ? `${audio.length} file${audio.length > 1 ? "s" : ""} · ${formatBytes(audioBytes)}`
                    : "Choose audio files"}
                </Text>
              </Button>
              {audio.length > 1 && (
                <Text variant="muted" numberOfLines={2}>
                  {audio[0]!.name} … {audio.at(-1)!.name}
                </Text>
              )}
            </View>

            <View className="gap-2">
              <Text variant="large">Language of the audiobook</Text>
              <View className="flex-row flex-wrap gap-2">
                {LANGUAGES.map((l) => (
                  <Button
                    key={l.code}
                    size="sm"
                    variant={language === l.code ? "default" : "outline"}
                    onPress={() => setLanguage(l.code)}
                  >
                    <Text>{l.name}</Text>
                  </Button>
                ))}
              </View>
            </View>

            <Button
              size="flex"
              disabled={!epub || !audio.length}
              onPress={() => void onCreate()}
            >
              <Text>Create read-along</Text>
            </Button>

            <Button
              variant="secondary"
              size="flex"
              onPress={() => router.push("/readalong-library")}
            >
              <Text>My read-alongs on the server</Text>
            </Button>

            <Button
              variant="ghost"
              size="flex"
              onPress={() => setEditingServer(true)}
            >
              <Text>Server settings</Text>
            </Button>
          </View>
        )}

        {status.kind === "background" && (
          <View className="gap-3">
            <Text>
              {status.state.text ?? "Working…"}
              {status.state.progress !== undefined &&
              status.state.phase !== "server"
                ? ` · ${percent(status.state.progress)}`
                : ""}
            </Text>
            <ProgressBar fraction={status.state.progress ?? 0} />
            <Text variant="muted">
              You can close the app: this continues in the background with a
              notification, and the read-along is added to your library the
              next time you open Storyteller.
            </Text>
            <Button variant="ghost" size="flex" onPress={() => void onCancel()}>
              <Text>Cancel</Text>
            </Button>
          </View>
        )}

        {status.kind === "server" && (
          <View className="gap-3">
            <Text>{serverStatusText(status.job)}</Text>
            <ProgressBar fraction={status.job.progress} />
            <Text variant="muted">
              {status.job.audioSeconds
                ? `${Math.round(status.job.audioSeconds / 3600 * 10) / 10} h of audio. `
                : ""}
              You can leave this screen: the server keeps working, and coming
              back here picks it up again.
            </Text>
            <Button variant="ghost" size="flex" onPress={() => void onCancel()}>
              <Text>Cancel</Text>
            </Button>
          </View>
        )}

        {status.kind === "downloading" && (
          <View className="gap-3">
            <Text>Downloading the read-along · {percent(status.progress)}</Text>
            <ProgressBar fraction={status.progress} />
          </View>
        )}

        {status.kind === "error" && (
          <View className="gap-3">
            <Text variant="large">Something went wrong</Text>
            <Text selectable>{status.message}</Text>
            <Button size="flex" onPress={() => setStatus({ kind: "idle" })}>
              <Text>Try again</Text>
            </Button>
          </View>
        )}
      </View>
    </KeyboardAwareScrollView>
  )
}
