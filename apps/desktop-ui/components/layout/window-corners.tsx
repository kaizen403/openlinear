"use client"

import { useEffect } from "react"

export function WindowCorners() {
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return

    let disposed = false
    let unlisten: (() => void) | undefined

    const sync = async () => {
      const { invoke } = await import("@tauri-apps/api/core")
      const filled = await invoke<boolean>("macos_window_filled")
      if (!disposed) {
        document.documentElement.dataset.openlinearWindowFilled = filled ? "true" : "false"
      }
    }

    const setup = async () => {
      await sync()
      const { getCurrentWindow } = await import("@tauri-apps/api/window")
      const stop = await getCurrentWindow().onResized(() => {
        void sync()
      })
      if (disposed) stop()
      else unlisten = stop
    }

    setup().catch((error: unknown) => {
      console.warn("[WindowCorners] window state unavailable:", error)
    })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  return null
}
