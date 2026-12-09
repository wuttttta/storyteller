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
import { useEffect, useMemo, useState } from "react"
import { Pressable, View, useWindowDimensions } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { type BookWithRelations } from "@/database/books"
import { useDownloadedFormats } from "@/hooks/useDownloadedFormats"

import { BookThumbnail, BookThumbnailImage } from "./BookThumbnail"
import { calculateBookGridLayout } from "./bookGridLayout"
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

export function LibraryView({
  books,
  layout,
}: {
  books: BookWithRelations[]
  layout: LibraryLayout
}) {
  const dimensions = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const sorted = useMemo(() => sortLibrary(books), [books])
  const { thumbnailWidth } = calculateBookGridLayout(
    dimensions.width - insets.left - insets.right,
  )

  if (layout === "list") {
    return (
      <View className="pr-safe-or-4 gap-1">
        {sorted.map((book) => (
          <BookRow key={book.uuid} book={book} />
        ))}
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
    </View>
  )
}
