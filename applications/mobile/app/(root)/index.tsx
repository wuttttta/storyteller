import * as DocumentPicker from "expo-document-picker"
import { Link, useRouter } from "expo-router"
import { StatusBar } from "expo-status-bar"
import {
  CloudDownload,
  EllipsisVertical,
  LayoutGrid,
  List,
} from "lucide-react-native"
import { useCallback, useEffect, useRef } from "react"
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  TouchableOpacity,
  View,
} from "react-native"

import {
  LibraryView,
  type ServerDownload,
  useLibraryLayout,
} from "@/components/LibraryView"
import { MiniPlayerWidget } from "@/components/MiniPlayerWidget"
import { Group } from "@/components/ui/Group"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Menu } from "@/components/ui/menu"
import { Text } from "@/components/ui/text"
import { type BookWithRelations } from "@/database/books"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useListAllServerBooks } from "@/hooks/useListAllServerBooks"
import { useServerReadalongs } from "@/readalong/useServerReadalongs"
import { bookImported } from "@/store/actions"
import { useAppDispatch } from "@/store/appState"
import { useListBooksQuery as useListLocalBooksQuery } from "@/store/localApi"

const EMPTY_BOOKS: BookWithRelations[] = []

async function pickBookFile() {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["application/epub+zip", "application/epub"],
    copyToCacheDirectory: true,
  })

  if (result.canceled || !result.assets[0]) return null

  return result.assets[0].uri
}

export default function Home() {
  const router = useRouter()
  const dispatch = useAppDispatch()

  const { isLoading, refetch } = useListAllServerBooks()
  const { data: liveBooks = EMPTY_BOOKS } = useListLocalBooksQuery()
  const [layout, setLayout] = useLibraryLayout()
  // Fork: read-alongs on the readalong server that are not on this phone,
  // shown in the library with a download badge (Kindle-style).
  const server = useServerReadalongs()
  const { download: serverDownload, sync: serverSync } = server
  const onServerDownload: ServerDownload = useCallback(
    async (book, onProgress) => {
      const uri = await serverDownload(book, onProgress)
      if (!uri) return false
      dispatch(bookImported({ url: uri, from: "home" }))
      return true
    },
    [dispatch, serverDownload],
  )

  const staleBooksRef = useRef<BookWithRelations[]>(liveBooks)

  const isFocused = useIsFocused()
  const books = isFocused ? liveBooks : staleBooksRef.current

  useEffect(() => {
    if (isFocused) {
      staleBooksRef.current = liveBooks
    }
  }, [isFocused, liveBooks])

  // Back on the home screen (e.g. after connecting the read-along server or
  // creating a read-along): check the server again.
  useEffect(() => {
    if (isFocused) void serverSync()
  }, [isFocused, serverSync])

  const scrollViewRef = useRef<ScrollViewInstance>(null)

  return (
    <View className="pt-safe flex-1 items-center gap-2 bg-transparent">
      <StatusBar verticalBarBehaviorIOS="disabled" />
      <Group className="pr-safe-or-2 pl-safe-or-4 items-center gap-2">
        <TouchableOpacity
          accessibilityLabel="Scroll to top"
          accessibilityRole="button"
          onPress={() => {
            scrollViewRef.current?.scrollTo({ y: 0, animated: true })
          }}
        >
          <Image
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            source={require("../../assets/Storyteller_Logo.png")}
            className="h-12 w-12"
          />
        </TouchableOpacity>
        <Link href="/search" asChild>
          <Pressable className="grow" accessibilityLabel="Search books">
            <Input
              className="min-h-8 text-sm opacity-100"
              editable={false}
              focusable={false}
              pointerEvents="none"
              placeholder="Search"
            />
          </Pressable>
        </Link>
        {server.config ? (
          <Button
            variant="ghost"
            size="icon"
            accessibilityLabel="Check the read-along server for books"
            disabled={server.syncing}
            onPress={() => {
              void serverSync().then((error) => {
                if (error) Alert.alert("Could not reach the server", error)
              })
            }}
          >
            {server.syncing ? (
              <ActivityIndicator />
            ) : (
              <Icon as={CloudDownload} size={24} className="text-primary" />
            )}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          accessibilityLabel={
            layout === "grid" ? "Show books as a list" : "Show books as a grid"
          }
          onPress={() => {
            setLayout(layout === "grid" ? "list" : "grid")
          }}
        >
          <Icon
            as={layout === "grid" ? List : LayoutGrid}
            size={24}
            className="text-primary"
          />
        </Button>
        <Menu
          actions={[
            {
              id: "import-book",
              title: "Import book",
              onPress: async () => {
                const uri = await pickBookFile()
                if (uri) dispatch(bookImported({ url: uri, from: "home" }))
              },
            },
            {
              id: "stats",
              title: "Statistics",
              onPress: () => router.push("/stats"),
            },
            {
              id: "readalong-library",
              title: "My read-alongs",
              onPress: () => router.push("/readalong-library"),
            },
            {
              id: "create-readalong",
              title: "Create read-along",
              onPress: () => router.push("/readalong"),
            },
            {
              id: "settings",
              title: "Settings",
              onPress: () => router.push("/settings"),
            },
          ]}
        >
          <Button
            variant="ghost"
            size="icon"
            accessibilityLabel="Open home menu"
          >
            <Icon as={EllipsisVertical} size={24} className="text-primary" />
          </Button>
        </Menu>
      </Group>
      <ScrollView
        className="pl-safe-or-6 pr-safe w-full"
        contentContainerClassName="gap-4"
        ref={scrollViewRef}
        refreshControl={
          <RefreshControl
            refreshing={isLoading}
            onRefresh={() => {
              refetch()
              void serverSync()
            }}
          />
        }
      >
        {/* Fork: the whole library once, as a grid or a list, instead of
            upstream's shelves that repeated the same books. */}
        <LibraryView
          books={books}
          layout={layout}
          serverBooks={server.books}
          serverToken={server.config?.token}
          onServerDownload={onServerDownload}
        />
        {/* Fork: without a read-along server connected, say how to connect
            it (its books then appear here); upstream pointed to a full
            Storyteller server, which this fork's users don't run. */}
        {!server.config && (
          <View className="bg-border mr-5 gap-3 rounded p-4">
            <Text>
              {books.length === 0
                ? "No books yet. Connect your read-along server to see your read-alongs here, or import an EPUB from the menu."
                : "Connect your read-along server to see your read-alongs from it here."}
            </Text>
            <Button size="flex" onPress={() => router.push("/readalong")}>
              <Text>Connect read-along server</Text>
            </Button>
          </View>
        )}
        {server.config && books.length === 0 && server.books.length === 0 && (
          <View className="bg-border mr-5 gap-3 rounded p-4">
            <Text>
              No books yet, and none on your read-along server. Create one
              from the menu (Create read-along), or import an EPUB.
            </Text>
          </View>
        )}
        {/* Spacer for the miniplayer */}
        <View className="h-40 w-full" />
      </ScrollView>
      <MiniPlayerWidget />
    </View>
  )
}
