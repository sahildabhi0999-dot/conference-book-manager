"use client"

import * as React from "react"
import { LayoutGridIcon, ListIcon } from "lucide-react"

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export type ViewMode = "list" | "grid"

/** List or grid, remembered per page in this browser (it falls back to `initial` when storage is unavailable). */
function useViewMode(key: string, initial: ViewMode = "list"): [ViewMode, (mode: ViewMode) => void] {
  const storageKey = `cbm:view:${key}`
  const [mode, setMode] = React.useState<ViewMode>(initial)
  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey)
      if (saved === "list" || saved === "grid") setMode(saved)
    } catch {
      /* private window or blocked storage: keep the default */
    }
  }, [storageKey])
  const choose = React.useCallback(
    (next: ViewMode) => {
      setMode(next)
      try {
        window.localStorage.setItem(storageKey, next)
      } catch {
        /* ignore */
      }
    },
    [storageKey]
  )
  return [mode, choose]
}

/** The list / grid switch shown above a collection. */
function ViewToggle({ value, onChange, label = "View" }: { value: ViewMode; onChange: (mode: ViewMode) => void; label?: string }) {
  return (
    <ToggleGroup
      aria-label={label}
      className="shrink-0"
      onValueChange={(next) => (next === "list" || next === "grid" ? onChange(next) : undefined)}
      size="sm"
      spacing={0}
      type="single"
      value={value}
      variant="outline"
    >
      <ToggleGroupItem aria-label="List view" title="List view" value="list">
        <ListIcon aria-hidden="true" />
        <span className="max-sm:sr-only">List</span>
      </ToggleGroupItem>
      <ToggleGroupItem aria-label="Grid view" title="Grid view" value="grid">
        <LayoutGridIcon aria-hidden="true" />
        <span className="max-sm:sr-only">Grid</span>
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

export { useViewMode, ViewToggle }
