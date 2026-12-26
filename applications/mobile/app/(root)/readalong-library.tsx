/**
 * Fork addition: "My read-alongs", the read-alongs kept on the readalong
 * server. Any of them can be downloaded into the library (again, or on a new
 * phone) or deleted from the server.
 */
import { useKeepAwake } from "expo-keep-awake"
import { useRouter } from "expo-router"
import { useCallback, useEffect, useState } from "react"
import { Alert, RefreshControl, View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"
import { useDispatch } from "react-redux"

import { Button } from "@/components/ui/button"
import { Text } from "@/components/ui/text"
import {
  type Job,
  type ServerConfig,
  deleteJob,
  displayTitle,
  downloadResult,
  formatBytes,
  listJobs,
  loadConfig,
  loadDownloaded,
  rememberDownloaded,
} from "@/readalong/client"
import { bookImported } from "@/store/actions"

function KeepAwake() {
  useKeepAwake()
  return null
}

function formatDate(iso: string | undefined) {
  if (!iso) return ""
  return new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
}

export default function ReadalongLibraryPage() {
  const router = useRouter()
  const dispatch = useDispatch()
  const [config, setConfig] = useState<ServerConfig | null | undefined>()
  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [downloaded, setDownloaded] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [downloading, setDownloading] = useState<{
    id: string
    progress: number
  } | null>(null)

  const refresh = useCallback(async (cfg: ServerConfig) => {
    setRefreshing(true)
    try {
      const [all, ids] = await Promise.all([listJobs(cfg), loadDownloaded()])
      setJobs(all.filter((job) => job.state === "done"))
      setDownloaded(ids)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void loadConfig().then((cfg) => {
      setConfig(cfg)
      if (cfg) void refresh(cfg)
    })
  }, [refresh])

  async function download(job: Job) {
    if (!config || downloading) return
    setDownloading({ id: job.id, progress: 0 })
    try {
      const uri = await downloadResult(config, job.id, (progress) => {
        setDownloading({ id: job.id, progress })
      })
      await rememberDownloaded(job.id)
      dispatch(bookImported({ url: uri, from: "home" }))
      router.replace("/")
    } catch (e) {
      Alert.alert(
        "Download failed",
        e instanceof Error ? e.message : String(e),
      )
    } finally {
      setDownloading(null)
    }
  }

  function remove(job: Job) {
    if (!config) return
    Alert.alert(
      "Delete from the server?",
      `${displayTitle(job)} will be removed from the server. Copies already in your library on any phone stay.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void deleteJob(config, job.id).then(() => refresh(config))
          },
        },
      ],
    )
  }

  if (config === null) {
    return (
      <View className="px-safe-or-6 gap-4 pt-6">
        <Text>
          Set up the read-along server first: home menu → Create read-along.
        </Text>
        <Button size="flex" onPress={() => router.replace("/readalong")}>
          <Text>Open Create read-along</Text>
        </Button>
      </View>
    )
  }

  return (
    <ScrollView
      contentContainerClassName="px-safe-or-6 gap-3 pb-safe-or-8 pt-4"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            if (config) void refresh(config)
          }}
        />
      }
    >
      {downloading && <KeepAwake />}
      <Text variant="muted">
        Read-alongs created on your server. Download any of them into your
        library, again or on another phone.
      </Text>

      {error ? <Text selectable>{error}</Text> : null}

      {jobs && jobs.length === 0 ? (
        <Text variant="muted">
          No read-alongs on the server yet. Ones created from now on stay here.
        </Text>
      ) : null}

      {jobs?.map((job) => {
        const isDownloading = downloading?.id === job.id
        const onPhone = downloaded.includes(job.id)
        return (
          <View key={job.id} className="bg-secondary/40 gap-2 rounded-md p-3">
            <Text className="font-semibold">{displayTitle(job)}</Text>
            <Text variant="muted" className="text-xs">
              {[
                formatDate(job.finishedAt),
                job.audioSeconds
                  ? `${Math.round((job.audioSeconds / 3600) * 10) / 10} h of audio`
                  : "",
                job.resultSize ? formatBytes(job.resultSize) : "",
                onPhone ? "downloaded on this phone" : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {isDownloading ? (
              <Text>
                Downloading · {Math.round((downloading?.progress ?? 0) * 100)}%
                · keep the app open
              </Text>
            ) : (
              <View className="flex-row gap-2">
                <Button
                  size="sm"
                  disabled={!!downloading}
                  onPress={() => void download(job)}
                >
                  <Text>{onPhone ? "Download again" : "Download"}</Text>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!downloading}
                  onPress={() => {
                    remove(job)
                  }}
                >
                  <Text>Delete</Text>
                </Button>
              </View>
            )}
          </View>
        )
      })}
    </ScrollView>
  )
}
