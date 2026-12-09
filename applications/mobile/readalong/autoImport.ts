/**
 * Fork addition: when a read-along finished in the background (see
 * ReadalongWorker.kt), add it to the library as soon as the app is open,
 * whichever screen it is on.
 */
import { AppState } from "react-native"

import { logger } from "@/logger"
import { importFinishedReadalong } from "@/readalong/client"
import { bookImported } from "@/store/actions"
import { type AppStore } from "@/store/appState"

export function addReadalongAutoImport(store: AppStore) {
  const check = () => {
    importFinishedReadalong((url) => {
      store.dispatch(bookImported({ url, from: "home" }))
    }).catch((e: unknown) => {
      logger.warn("Failed to import a finished read-along")
      logger.warn(e)
    })
  }
  // Give the app a moment to finish starting up (database, library).
  setTimeout(check, 3000)
  AppState.addEventListener("change", (state) => {
    if (state === "active") check()
  })
}
