// Fork addition: the pinned "Last position" entry on top of the bookmarks
// (see store/listeners/lastPosition.ts).
import { skipToken } from "@reduxjs/toolkit/query"
import { History } from "lucide-react-native"
import { View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { getHrefChapterTitle, positionToPageCount } from "@/links"
import { getAudiobookLocatorDetails } from "@/modules/readium"
import { bookmarkPressed } from "@/store/actions"
import { useAppDispatch } from "@/store/appState"
import {
  getLastPositionStatus,
  useLastPosition,
} from "@/store/listeners/lastPosition"
import {
  useGetBookPositionsQuery,
  useGetBookQuery,
} from "@/store/localApi"
import { formatTime } from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

interface Props {
  bookUuid: UUID
  format: "readaloud" | "ebook" | "audiobook" | null | undefined
  onClose?: (() => void) | undefined
}

export function LastPositionItem({ bookUuid, format, onClose }: Props) {
  const dispatch = useAppDispatch()
  const lastPosition = useLastPosition(bookUuid)
  const { data: book } = useGetBookQuery({ uuid: bookUuid })
  const { data: positions } = useGetBookPositionsQuery(
    format === "readaloud" || format === "ebook"
      ? { bookUuid, format }
      : skipToken,
  )

  if (!lastPosition) {
    // Always visible, so it is clear the feature is there and why it is empty.
    return (
      <View className="border-border my-0.5 flex-row items-center gap-3 rounded-md border px-3 py-3">
        <Icon as={History} size={20} />
        <View className="flex-1">
          <Text className="text-xs uppercase">Last position</Text>
          <Text className="mt-1 text-sm">
            Not set yet: it is set after 30 s of uninterrupted listening.
          </Text>
          <Text variant="muted" className="mt-1 text-xs">
            Status: {getLastPositionStatus()}
          </Text>
        </View>
      </View>
    )
  }
  const { locator } = lastPosition

  let title: string
  let detail: string
  if (format === "audiobook") {
    const details = getAudiobookLocatorDetails(
      locator,
      book?.audiobook?.manifest,
    )
    title = details.title ?? "Untitled chapter"
    detail = `Timestamp ${formatTime(details.timestamp)}`
  } else {
    const toc =
      format === "readaloud"
        ? book?.readaloud?.epubManifest?.toc
        : book?.ebook?.manifest?.toc
    title =
      (toc ? getHrefChapterTitle(locator.href, toc) : null) ??
      locator.title ??
      "Untitled chapter"
    const chapterPositions = (positions ?? []).filter(
      (position) => position.href === locator.href,
    )
    const index = chapterPositions.findIndex(
      (position) =>
        (position.locations?.progression ?? 0) >=
        (locator.locations?.progression ?? 0),
    )
    detail = positions
      ? `Page ${positionToPageCount(Math.max(index, 0) + 1)}`
      : ""
  }
  const percent = locator.locations?.totalProgression
  if (percent !== undefined) {
    detail = `${detail}${detail ? " · " : ""}${Math.round(percent * 100)}%`
  }

  return (
    <View className="bg-background py-0.5">
      <Button
        accessibilityLabel={`Last position: ${title}`}
        onPress={() => {
          dispatch(
            bookmarkPressed({
              bookUuid,
              locator,
              timestamp: Date.now(),
              currentLocator: book?.position?.locator,
            }),
          )
          onClose?.()
        }}
        variant="ghost"
        className="active:bg-secondary border-border h-auto flex-row items-center justify-start gap-3 rounded-md border px-3 py-3 sm:h-auto"
      >
        <Icon as={History} size={20} />
        <View className="flex-1">
          <Text className="text-xs uppercase">Last position</Text>
          <Text className="mt-1 text-sm font-bold">{title}</Text>
          {detail ? <Text className="mt-1 text-xs">{detail}</Text> : null}
        </View>
      </Button>
    </View>
  )
}
