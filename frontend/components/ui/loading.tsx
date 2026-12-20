import * as React from "react"

import { cn } from "@/lib/utils"
import { Spinner } from "@/components/ui/spinner"

/** Three dots that pulse in turn, for text such as "Saving…". */
function LoadingDots({ className }: { className?: string }) {
  return (
    <span className={cn("ui-dots inline-flex", className)} aria-hidden="true">
      <span>.</span>
      <span>.</span>
      <span>.</span>
    </span>
  )
}

/** A label with the animated dots: "Uploading" + "…". Screen readers hear the label once. */
function LoadingText({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-baseline", className)}>
      {children}
      <LoadingDots />
    </span>
  )
}

/**
 * The loading state of a page or panel: a spinner and a short line saying what is loading.
 * Pass `inline` inside a sentence or table cell.
 */
function Loading({ label = "Loading", inline = false, className }: { label?: React.ReactNode; inline?: boolean; className?: string }) {
  // A <span> when inline, so it can sit inside a paragraph.
  const Tag = inline ? "span" : "div"
  return (
    <Tag
      role="status"
      aria-live="polite"
      data-slot="loading"
      className={cn(
        "flex items-center gap-2.5 font-sans text-[14.5px] text-muted-foreground",
        inline ? "inline-flex py-0" : "justify-center py-10",
        className
      )}
    >
      <Spinner className={inline ? "size-4 text-brand" : "size-5 text-brand"} aria-hidden="true" role="presentation" aria-label={undefined} />
      <LoadingText>{label}</LoadingText>
    </Tag>
  )
}

export { Loading, LoadingDots, LoadingText }
