/**
 * Fork addition: reading statistics (see store/listeners/readingStats.ts).
 *
 * Pages per day for the last week (or month), each day's bar stacked by book.
 * Tapping a book in the list shows that book alone; tapping it again, or
 * "All books", goes back to all of them.
 */
import { skipToken } from "@reduxjs/toolkit/query"
import { useMemo, useState } from "react"
import { Pressable, View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"

import { Button } from "@/components/ui/button"
import { Text } from "@/components/ui/text"
import { useGetBookQuery } from "@/store/localApi"
import { dayKey, useReadingStats } from "@/store/listeners/readingStats"
import { type UUID } from "@/uuid"

const RANGES = [
  { id: "week", label: "Week", days: 7 },
  { id: "month", label: "Month", days: 30 },
] as const
type RangeId = (typeof RANGES)[number]["id"]

const COLORS = [
  "#f97316",
  "#3b82f6",
  "#22c55e",
  "#eab308",
  "#a855f7",
  "#ec4899",
  "#14b8a6",
]
const OTHER = "other"
const OTHER_COLOR = "#71717a"
const CHART_HEIGHT = 180
const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"]

function formatPages(pages: number) {
  return pages >= 10 || pages === 0 ? Math.round(pages).toString() : pages.toFixed(1)
}

function BookTitle({ uuid }: { uuid: string }) {
  const { data: book } = useGetBookQuery(
    uuid === OTHER ? skipToken : { uuid: uuid as UUID },
  )
  return (
    <Text className="flex-1 text-sm" numberOfLines={1}>
      {uuid === OTHER ? "Other books" : (book?.title ?? "Removed book")}
    </Text>
  )
}

export default function StatsPage() {
  const stats = useReadingStats()
  const [rangeId, setRangeId] = useState<RangeId>("week")
  const [selected, setSelected] = useState<string | null>(null)
  const range = RANGES.find((r) => r.id === rangeId) ?? RANGES[0]

  const { days, books, colorOf } = useMemo(() => {
    const today = new Date()
    today.setHours(12, 0, 0, 0)
    const days = Array.from({ length: range.days }, (_, i) => {
      const date = new Date(today)
      date.setDate(today.getDate() - (range.days - 1 - i))
      return { date, pages: stats?.days[dayKey(date)] ?? {} }
    })

    // Books by pages in the range; beyond the palette they share "Other".
    const totals = new Map<string, number>()
    for (const day of days) {
      for (const [uuid, pages] of Object.entries(day.pages)) {
        totals.set(uuid, (totals.get(uuid) ?? 0) + pages)
      }
    }
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1])
    const named = ranked.slice(0, COLORS.length)
    const rest = ranked.slice(COLORS.length)
    const books = named.map(([uuid, pages]) => ({ uuid, pages }))
    if (rest.length) {
      books.push({ uuid: OTHER, pages: rest.reduce((sum, [, p]) => sum + p, 0) })
    }
    const colors = new Map(named.map(([uuid], i) => [uuid, COLORS[i]!]))
    const colorOf = (uuid: string) => colors.get(uuid) ?? OTHER_COLOR
    return { days, books, colorOf }
  }, [stats, range.days])

  const keyOf = (uuid: string) =>
    books.some((b) => b.uuid === uuid) ? uuid : OTHER

  const bars = days.map(({ date, pages }) => {
    const segments = new Map<string, number>()
    for (const [uuid, p] of Object.entries(pages)) {
      const key = keyOf(uuid)
      if (selected && key !== selected) continue
      segments.set(key, (segments.get(key) ?? 0) + p)
    }
    const total = [...segments.values()].reduce((a, b) => a + b, 0)
    // Stack in the order of the list below, biggest book at the bottom.
    const ordered = books
      .map((b) => ({ uuid: b.uuid, pages: segments.get(b.uuid) ?? 0 }))
      .filter((s) => s.pages > 0)
    return { date, total, segments: ordered }
  })
  const max = Math.max(1, ...bars.map((b) => b.total))
  const total = bars.reduce((sum, b) => sum + b.total, 0)

  return (
    <ScrollView contentContainerClassName="px-safe-or-4 gap-5 pb-safe-or-8 pt-4">
      <View className="flex-row gap-2">
        {RANGES.map((r) => (
          <Button
            key={r.id}
            size="sm"
            variant={r.id === rangeId ? "default" : "secondary"}
            onPress={() => {
              setRangeId(r.id)
            }}
          >
            <Text>{r.label}</Text>
          </Button>
        ))}
      </View>

      <View>
        <Text className="text-3xl font-bold">{formatPages(total)} pages</Text>
        <Text variant="muted">
          {selected ? "this book, " : ""}last {range.days} days ·{" "}
          {formatPages(total / range.days)} a day on average
        </Text>
      </View>

      <View
        className="flex-row items-end gap-1"
        style={{ height: CHART_HEIGHT }}
        accessibilityLabel={`Pages per day, last ${range.days} days`}
      >
        {bars.map((bar) => (
          <View key={bar.date.toISOString()} className="flex-1 items-center">
            {range.days <= 7 && bar.total > 0 ? (
              <Text className="mb-1 text-xs">{formatPages(bar.total)}</Text>
            ) : null}
            <View
              className="w-full flex-col-reverse overflow-hidden rounded-sm"
              style={{ height: Math.max(2, (bar.total / max) * (CHART_HEIGHT - 20)) }}
            >
              {bar.segments.length === 0 ? (
                <View className="bg-muted flex-1" />
              ) : (
                bar.segments.map((s) => (
                  <View
                    key={s.uuid}
                    style={{
                      flex: s.pages,
                      backgroundColor: colorOf(s.uuid),
                    }}
                  />
                ))
              )}
            </View>
          </View>
        ))}
      </View>
      <View className="-mt-3 flex-row gap-1">
        {bars.map((bar, i) => (
          <Text
            key={bar.date.toISOString()}
            variant="muted"
            className="flex-1 text-center text-xs"
          >
            {range.days <= 7
              ? WEEKDAYS[bar.date.getDay()]
              : i % 5 === 4 || i === bars.length - 1
                ? String(bar.date.getDate())
                : ""}
          </Text>
        ))}
      </View>

      <View className="gap-1">
        {selected ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onPress={() => {
              setSelected(null)
            }}
          >
            <Text>All books</Text>
          </Button>
        ) : null}
        {books.length === 0 ? (
          <Text variant="muted">
            Nothing recorded in this period yet. Pages are counted from this
            version on, while you read or listen to ebooks and read-alongs.
          </Text>
        ) : (
          books.map((book) => (
            <Pressable
              key={book.uuid}
              accessibilityRole="button"
              accessibilityState={{ selected: selected === book.uuid }}
              className="active:bg-secondary flex-row items-center gap-3 rounded-md px-2 py-3"
              style={{
                opacity: selected && selected !== book.uuid ? 0.4 : 1,
              }}
              onPress={() => {
                setSelected(selected === book.uuid ? null : book.uuid)
              }}
            >
              <View
                className="h-3 w-3 rounded-full"
                style={{ backgroundColor: colorOf(book.uuid) }}
              />
              <BookTitle uuid={book.uuid} />
              <Text className="text-sm">{formatPages(book.pages)} p.</Text>
            </Pressable>
          ))
        )}
      </View>
    </ScrollView>
  )
}
