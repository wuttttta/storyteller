/**
 * Fork addition: the home screen shows the library once, as a grid of covers
 * or a list, instead of upstream's shelves ("On this device", "Start
 * reading", "Recently added", …), which repeated the same books.
 *
 * Books are ordered by when they were last read, then by when they were
 * added. The layout choice is remembered.
 */
import AsyncStorage from "@react-native-async-storage/async-storage"
import { useRouter } from "expo-router"
import { CloudDownload } from "lucide-react-native"
import { useEffect, useMemo, useState } from "react"
import { Alert, Image, Pressable, View, useWindowDimensions } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { type BookWithRelations } from "@/database/books"
import { useDownloadedFormats } from "@/hooks/useDownloadedFormats"
import { displayTitle, formatBytes } from "@/readalong/client"
import { type ServerBook } from "@/readalong/useServerReadalongs"

import { BookThumbnail, BookThumbnailImage } from "./BookThumbnail"
import { calculateBookGridLayout } from "./bookGridLayout"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

export type LibraryLayout = "grid" | "list"

const LAYOUT_KEY = "fork.homeLayout"

export function useLibraryLayout() {
  const [layout, setLayout] = useState<LibraryLayout>("grid")
  useEffect(() => {
    void AsyncStorage.getItem(LAYOUT_KEY).then((value) => {
      if (value === "grid" || value === "list") setLayout(value)
    })
  }, [])
  return [
    layout,
    (value: LibraryLayout) => {
      setLayout(value)
      void AsyncStorage.setItem(LAYOUT_KEY, value)
    },
  ] as const
}

export function sortLibrary(books: BookWithRelations[]) {
  return [...books].sort(
    (a, b) =>
      (b.position?.timestamp ?? 0) - (a.position?.timestamp ?? 0) ||
      new Date(b.createdAt).valueOf() - new Date(a.createdAt).valueOf(),
  )
}

function BookRow({ book }: { book: BookWithRelations }) {
  const router = useRouter()
  const downloaded = useDownloadedFormats(book)
  const progress = book.position?.locator.locations?.totalProgression
  const audioOnly =
    !downloaded.includes("ebook") && !downloaded.includes("readaloud")

  function open() {
    if (!downloaded.length) {
      router.push({ pathname: "/book/[uuid]", params: { uuid: book.uuid } })
      return
    }
    router.push({
      pathname: audioOnly ? "/listen/[uuid]" : "/read/[uuid]",
      params: {
        uuid: book.uuid,
        format: audioOnly
          ? "audiobook"
          : downloaded.includes("readaloud")
            ? "readaloud"
            : "ebook",
      },
    })
  }

  return (
    <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${book.title}`}
        accessibilityHint="Long press for book details"
        className="active:bg-secondary flex-row items-center gap-3 rounded-md py-2 pr-2"
        onPress={open}
        onLongPress={() => {
          router.push({ pathname: "/book/[uuid]", params: { uuid: book.uuid } })
        }}
      >
        <BookThumbnailImage book={book} height={72} width={48} showActions={false} />
        <View className="flex-1 gap-0.5">
          <Text className="font-semibold" numberOfLines={2}>
            {book.title}
          </Text>
          <Text variant="muted" numberOfLines={1}>
            {book.authors[0]?.name ?? ""}
          </Text>
          {progress !== undefined ? (
            <View className="mt-1 flex-row items-center gap-2">
              <View className="bg-secondary h-1 flex-1 overflow-hidden rounded-full">
                <View
                  className="bg-primary h-1"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </View>
              <Text variant="muted" className="text-xs">
                {Math.round(progress * 100)}%
              </Text>
            </View>
          ) : null}
        </View>
    </Pressable>
  )
}

/**
 * A read-along that is on the server but not on this phone: its cover with a
 * download badge. Tapping it downloads it into the library.
 */
function ServerBookItem({
  book,
  layout,
  width,
  token,
  onDownload,
}: {
  book: ServerBook
  layout: LibraryLayout
  width: number
  token: string
  onDownload: ServerDownload
}) {
  const [progress, setProgress] = useState<number | null>(null)
  const title = displayTitle(book)
  const coverWidth = layout === "grid" ? width : 48
  const coverHeight = Math.round(coverWidth * (176 / 116))

  async function download() {
    if (progress !== null) return
    setProgress(0)
    try {
      const started = await onDownload(book, setProgress)
      if (!started) {
        Alert.alert("One at a time", "Another book is downloading. Try again when it is done.")
      }
    } catch (e) {
      Alert.alert("Download failed", e instanceof Error ? e.message : String(e))
    } finally {
      setProgress(null)
    }
  }

  const cover = (
    <View
      className="bg-secondary overflow-hidden rounded-md"
      style={{ width: coverWidth, height: coverHeight }}
    >
      <Image
        source={{ uri: book.coverUrl, headers: { Authorization: `Bearer ${token}` } }}
        style={{ width: coverWidth, height: coverHeight, opacity: progress === null ? 0.75 : 0.4 }}
        resizeMode="cover"
      />
      <View className="bg-background/80 absolute right-1 bottom-1 rounded-full p-1">
        <Icon as={CloudDownload} size={layout === "grid" ? 20 : 14} />
      </View>
      {progress !== null ? (
        <View className="absolute right-0 bottom-0 left-0 h-1.5 bg-black/40">
          <View
            className="bg-primary h-1.5"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </View>
      ) : null}
    </View>
  )

  const status =
    progress !== null
      ? `Downloading · ${Math.round(progress * 100)}% · keep the app open`
      : `On the server${book.resultSize ? ` · ${formatBytes(book.resultSize)}` : ""} · tap to download`

  if (layout === "list") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Download ${title}`}
        className="active:bg-secondary flex-row items-center gap-3 rounded-md py-2 pr-2"
        onPress={() => void download()}
      >
        {cover}
        <View className="flex-1 gap-0.5">
          <Text className="font-semibold" numberOfLines={2}>
            {title}
          </Text>
          <Text variant="muted" className="text-xs" numberOfLines={2}>
            {status}
          </Text>
        </View>
      </Pressable>
    )
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Download ${title}`}
      style={{ width }}
      onPress={() => void download()}
    >
      {cover}
      <Text className="mt-1 font-semibold" numberOfLines={2} style={{ maxWidth: width }}>
        {title}
      </Text>
      <Text variant="muted" className="text-xs" numberOfLines={2} style={{ maxWidth: width }}>
        {progress !== null ? `${Math.round(progress * 100)}%` : "Tap to download"}
      </Text>
    </Pressable>
  )
}

export type ServerDownload = (
  book: ServerBook,
  onProgress: (fraction: number) => void,
) => Promise<boolean>

export function LibraryView({
  books,
  layout,
  serverBooks = [],
  serverToken,
  onServerDownload,
}: {
  books: BookWithRelations[]
  layout: LibraryLayout
  serverBooks?: ServerBook[]
  serverToken?: string | undefined
  onServerDownload?: ServerDownload | undefined
}) {
  const dimensions = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const sorted = useMemo(() => sortLibrary(books), [books])
  const { thumbnailWidth } = calculateBookGridLayout(
    dimensions.width - insets.left - insets.right,
  )

  const server =
    serverToken && onServerDownload
      ? serverBooks.map((book) => (
          <ServerBookItem
            key={`server-${book.id}`}
            book={book}
            layout={layout}
            width={thumbnailWidth}
            token={serverToken}
            onDownload={onServerDownload}
          />
        ))
      : []

  if (layout === "list") {
    return (
      <View className="pr-safe-or-4 gap-1">
        {sorted.map((book) => (
          <BookRow key={book.uuid} book={book} />
        ))}
        {server}
      </View>
    )
  }

  return (
    <View className="flex-row flex-wrap gap-x-3 gap-y-4 pr-3">
      {sorted.map((book) => (
        <View key={book.uuid} style={{ width: thumbnailWidth }}>
          <BookThumbnail book={book} width={thumbnailWidth} />
        </View>
      ))}
      {server}
    </View>
  )
}
