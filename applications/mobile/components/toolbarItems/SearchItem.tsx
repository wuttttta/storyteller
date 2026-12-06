// Fork addition: opens the in-book search (app/(root)/book-search.tsx).
import { router } from "expo-router"
import { Search } from "lucide-react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { useAppSelector } from "@/store/appState"
import { getCurrentlyPlayingBookUuid } from "@/store/selectors/bookshelfSelectors"

export function SearchItem() {
  const bookUuid = useAppSelector(getCurrentlyPlayingBookUuid)

  return (
    <Button
      accessibilityLabel="Search in this book"
      variant="ghost"
      size="icon"
      disabled={!bookUuid}
      onPress={() => {
        if (!bookUuid) return
        router.push({ pathname: "/book-search", params: { uuid: bookUuid } })
      }}
    >
      <Icon as={Search} size={24} />
    </Button>
  )
}
