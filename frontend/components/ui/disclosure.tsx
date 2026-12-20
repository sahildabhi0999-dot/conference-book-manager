"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

/** A heading that shows or hides the details under it (shadcn collapsible), in place of <details>. */
function Disclosure({ label, children, className, defaultOpen = false }: { label: React.ReactNode; children: React.ReactNode; className?: string; defaultOpen?: boolean }) {
  return (
    <Collapsible className={cn("group/disclosure", className)} defaultOpen={defaultOpen}>
      <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1.5 py-1 text-left font-sans text-[14px] font-semibold text-outline-foreground hover:text-brand-hover">
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 transition-transform group-data-[state=open]/disclosure:rotate-90" />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

export { Disclosure }
