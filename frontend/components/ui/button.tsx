import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"
import { Spinner } from "@/components/ui/spinner"

/*
 * shadcn/ui button in the "Poster session" colours (app/ui.css):
 *   default      marigold, the main action on a page ("Upload papers", "Create PDF")
 *   brand        solid peacock ("Sign in", confirming a dialog)
 *   outline      peacock border and label, no fill
 *   subtle       white with a peacock label and a light rule (small actions in lists)
 *   secondary    soft peacock tint
 *   ghost        no fill until hovered
 *   destructive  dark red
 *   link         text only; never underlined (link-destructive in red, link-muted in grey)
 *   stage        toolbars on the dark book-preview stage (stage-on for the selected one)
 * Buttons and button-like links are never underlined. Their display (inline-flex) is set in app/ui.css
 * with no specificity, so a page that hides a button on some screen sizes still can.
 */
const buttonVariants = cva(
  "shrink-0 cursor-pointer gap-2 whitespace-nowrap rounded-button border border-transparent font-sans font-semibold leading-none no-underline transition-colors hover:no-underline focus-visible:no-underline disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:pointer-events-none aria-disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "border-primary bg-primary text-primary-foreground hover:border-primary-hover hover:bg-primary-hover hover:text-primary-foreground",
        brand: "border-brand bg-brand text-brand-foreground hover:border-brand-hover hover:bg-brand-hover hover:text-brand-foreground",
        outline: "border-[1.5px] border-outline-hover-border bg-transparent text-outline-foreground hover:bg-accent hover:text-outline-foreground",
        subtle: "border-outline-border bg-outline text-outline-foreground hover:border-outline-hover-border hover:bg-accent hover:text-outline-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent hover:text-secondary-foreground",
        ghost: "bg-transparent text-outline-foreground hover:bg-accent hover:text-outline-foreground",
        destructive: "border-destructive bg-destructive text-destructive-foreground hover:border-destructive-hover hover:bg-destructive-hover hover:text-destructive-foreground",
        "destructive-ghost": "bg-transparent text-destructive hover:bg-[#fbeaea] hover:text-destructive",
        link: "h-auto border-0 bg-transparent p-0 text-outline-foreground hover:text-brand-hover",
        "link-destructive": "h-auto border-0 bg-transparent p-0 text-destructive hover:text-destructive-hover",
        "link-muted": "h-auto border-0 bg-transparent p-0 font-medium text-muted-foreground hover:text-outline-foreground",
        /* Toolbars on the dark preview stage. */
        stage: "rounded-md border-[#3a5478] bg-transparent text-[#e6edf6] hover:bg-white/10 hover:text-white",
        "stage-on": "rounded-md border-marigold bg-marigold text-peacock-950 hover:bg-[#e0920f]",
      },
      size: {
        default: "min-h-[42px] px-5 py-2 text-[14px] has-[>svg]:px-4",
        xs: "min-h-7 gap-1 px-2.5 py-1 text-[12.5px] [&_svg:not([class*='size-'])]:size-3.5",
        sm: "min-h-9 gap-1.5 px-3.5 py-1.5 text-[13.5px] has-[>svg]:px-3",
        lg: "min-h-12 px-6 py-3 text-[16px] font-bold",
        icon: "size-10 p-0",
        "icon-xs": "size-7 p-0 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-9 p-0",
        "icon-lg": "size-12 p-0",
      },
    },
    compoundVariants: [
      { variant: ["link", "link-destructive", "link-muted"], className: "min-h-0 px-0 py-0" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Shows a spinner in front of the label and disables the button while work is in progress. */
    loading?: boolean
  }

function Button({ className, variant = "default", size = "default", asChild = false, loading = false, disabled, children, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading ? <Spinner aria-hidden="true" role="presentation" aria-label={undefined} /> : null}
          {children}
        </>
      )}
    </Comp>
  )
}

export { Button, buttonVariants }
export type { ButtonProps }
