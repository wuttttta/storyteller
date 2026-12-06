import { skipToken } from "@reduxjs/toolkit/query"
import { router } from "expo-router"
import { Gauge, MinusCircle, PlusCircle } from "lucide-react-native"

import { Group } from "@/components/ui/Group"
import { Stack } from "@/components/ui/Stack"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Slider } from "@/components/ui/slider"
import { Text } from "@/components/ui/text"
import { useAppSelector } from "@/store/appState"
import {
  useGetBookPreferencesQuery,
  useUpdateBookPreferenceMutation,
} from "@/store/localApi"
import {
  getCurrentlyPlayingBookUuid,
  getPlaybackRate,
} from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

const speedPresets = [
  0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4,
]

function roundSpeed(speed: number) {
  return Math.min(4, Math.max(0.5, Math.round(speed * 10) / 10))
}

function SpeedControl({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (speed: number) => void
}) {
  return (
    <Stack className="w-full gap-3 px-1">
      <Group className="items-center justify-between">
        <Text>{label}</Text>
        <Text>{value}x</Text>
      </Group>
      <Group className="items-center gap-4">
        <Button
          accessibilityLabel={`Decrease ${label.toLowerCase()} speed`}
          variant="ghost"
          size="icon"
          className="rounded-full"
          onPress={() => {
            onChange(roundSpeed(value - 0.1))
          }}
        >
          <Icon as={MinusCircle} size={16} />
        </Button>
        <Slider
          accessibilityLabel={`${label} speed`}
          className="grow"
          value={value}
          step={0.1}
          start={0.5}
          stop={4}
          onValueChange={(newValue) => {
            onChange(roundSpeed(newValue ?? 1))
          }}
        />
        <Button
          accessibilityLabel={`Increase ${label.toLowerCase()} speed`}
          variant="ghost"
          size="icon"
          className="rounded-full"
          onPress={() => {
            onChange(roundSpeed(value + 0.1))
          }}
        >
          <Icon as={PlusCircle} size={16} />
        </Button>
      </Group>
      <Group className="flex-wrap gap-2">
        {speedPresets.map((speed) => (
          <Button
            accessibilityLabel={`Set ${label.toLowerCase()} speed to ${speed}x`}
            className="h-8 min-w-10 rounded-full px-2"
            variant="secondary"
            key={speed}
            onPress={() => {
              onChange(speed)
            }}
          >
            <Text maxFontSizeMultiplier={1.5} className="text-[10px]">
              {speed}
            </Text>
          </Button>
        ))}
      </Group>
    </Stack>
  )
}

export function SpeedMenuContent({
  bookUuid,
}: {
  bookUuid?: UUID | undefined
}) {
  const { data: bookPreferences } = useGetBookPreferencesQuery(
    bookUuid
      ? {
          uuid: bookUuid,
        }
      : skipToken,
  )
  // Fork: one speed for listening and read-along. Upstream keeps a separate
  // "Readaloud" speed (used while reading) that silently mirrors the listening
  // one until it is touched, which made two sliders that sometimes moved
  // together. Both preferences are now always written with the same value.
  const speed = bookPreferences?.audio?.speed ?? 1

  const [updateBookPreference] = useUpdateBookPreferenceMutation()

  if (!bookUuid) return null

  return (
    <Stack className="items-center gap-5 p-5">
      <SpeedControl
        label="Speed"
        value={speed}
        onChange={(speed) => {
          updateBookPreference({
            bookUuid,
            name: "audio",
            value: {
              ...bookPreferences?.audio,
              speed,
              readaloudSpeed: speed,
            },
          })
        }}
      />
    </Stack>
  )
}

export function SpeedItem() {
  const bookUuid = useAppSelector(getCurrentlyPlayingBookUuid)
  const currentSpeed = useAppSelector(getPlaybackRate)

  if (!bookUuid) return null

  return (
    <Button
      accessibilityLabel={`Playback speed, ${currentSpeed}x`}
      variant="ghost"
      size="icon"
      className="h-10 w-12 sm:h-9 sm:w-11"
      onPress={() => {
        router.push({
          pathname: "/speed-menu",
          params: { uuid: bookUuid },
        })
      }}
    >
      {currentSpeed === 1 ? (
        <Icon as={Gauge} size={24} />
      ) : (
        <Text
          numberOfLines={1}
          minimumFontScale={1}
          maxFontSizeMultiplier={1}
          className="px-2 text-xs font-bold"
        >
          {currentSpeed}x
        </Text>
      )}
    </Button>
  )
}
