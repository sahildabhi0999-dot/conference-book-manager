import * as React from "react"
import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex min-h-20 w-full px-3 py-2 leading-normal rounded-control border border-input bg-white font-sans text-[14.5px] text-foreground shadow-xs transition-colors placeholder:text-muted-foreground/75 hover:border-[#9fb6b3] disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
