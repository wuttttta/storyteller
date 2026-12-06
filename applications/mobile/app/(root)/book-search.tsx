/**
 * Fork addition: search the text of the open book. Tapping a result jumps the
 * reader there and, for read-alongs, seeks the audio to that sentence (same
 * path as a table-of-contents entry, so "return to previous position" works).
 */
import { useLocalSearchParams, useRouter } from "expo-router"
import { X } from "lucide-react-native"
import { useRef, useState } from "react"
import { ActivityIndicator, FlatList, Pressable, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import ReadiumModule from "@/modules/readium/src/ReadiumModule"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { useAppDispatch } from "@/store/appState"
import { useGetBookQuery } from "@/store/localApi"
import { navItemPressed } from "@/store/actions"
import { type UUID } from "@/uuid"

const LIMIT = 200

type State =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "done"; query: string; results: ReadiumLocator[] }
  | { kind: "error"; message: string }

function clean(text: string | undefined) {
  return (text ?? "").replace(/\s+/g, " ")
}

export default function BookSearchPage() {
  const router = useRouter()
  const dispatch = useAppDispatch()
  const { uuid } = useLocalSearchParams<{ uuid: UUID }>()
  const { data: book } = useGetBookQuery({ uuid })
  const [query, setQuery] = useState("")
  const [state, setState] = useState<State>({ kind: "idle" })
  const searchId = useRef(0)
  const insets = useSafeAreaInsets()

  async function runSearch() {
    const q = query.trim()
    if (!q) return
    const id = ++searchId.current
    setState({ kind: "searching" })
    try {
      const results = await ReadiumModule.searchBook(uuid, q, LIMIT)
      if (id !== searchId.current) return
      setState({ kind: "done", query: q, results })
    } catch (e) {
      if (id !== searchId.current) return
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }

  function open(locator: ReadiumLocator) {
    dispatch(
      navItemPressed({
        bookUuid: uuid,
        locator,
        timestamp: Date.now(),
        currentLocator: book?.position?.locator,
      }),
    )
    router.back()
  }

  return (
    <View
      className="bg-background flex-1"
      style={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom }}
    >
      <View className="mx-safe-or-4 mb-2 flex-row items-center gap-2">
        <Input
          className="flex-1"
          accessibilityLabel="Search in this book"
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          maxFontSizeMultiplier={2}
          placeholder="Search in this book"
          returnKeyType="search"
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => void runSearch()}
        />
        <Button
          accessibilityLabel="Close search"
          variant="ghost"
          size="icon"
          onPress={() => router.back()}
        >
          <Icon as={X} size={24} />
        </Button>
      </View>

      {state.kind === "searching" && (
        <View className="items-center p-6">
          <ActivityIndicator />
        </View>
      )}

      {state.kind === "error" && (
        <Text className="mx-safe-or-4 p-2" selectable>
          {state.message}
        </Text>
      )}

      {state.kind === "done" && (
        <FlatList
          data={state.results}
          keyExtractor={(_, i) => String(i)}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <Text variant="muted" className="mx-safe-or-4 mb-2 px-2">
              {state.results.length === 0
                ? `No matches for “${state.query}”`
                : state.results.length >= LIMIT
                  ? `First ${LIMIT} matches`
                  : `${state.results.length} match${state.results.length === 1 ? "" : "es"}`}
            </Text>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              className="mx-safe-or-4 active:bg-secondary rounded-md px-2 py-3"
              onPress={() => open(item)}
            >
              {item.title ? (
                <Text variant="muted" className="mb-1 text-xs" numberOfLines={1}>
                  {item.title}
                </Text>
              ) : null}
              <Text className="text-sm" numberOfLines={3}>
                {clean(item.text?.before)}
                <Text className="text-sm font-bold">
                  {clean(item.text?.highlight)}
                </Text>
                {clean(item.text?.after)}
              </Text>
            </Pressable>
          )}
        />
      )}
    </View>
  )
}
