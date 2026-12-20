"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button, type ButtonProps } from "@/components/ui/button"

type ConfirmOptions = {
  title?: React.ReactNode
  description?: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** "destructive" paints the confirm button red (for removing or deleting). */
  tone?: "default" | "destructive"
}

/**
 * Asks before going ahead, in a shadcn alert dialog.
 *   const [confirm, confirmDialog] = useConfirm()
 *   if (!(await confirm({ description: "…" }))) return
 * and render {confirmDialog} once in the component.
 */
function useConfirm(): [(options?: ConfirmOptions) => Promise<boolean>, React.ReactNode] {
  const [request, setRequest] = React.useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null)
  // Focus goes back to whatever asked (usually the Save button), since this dialog has no trigger of its own.
  const returnFocus = React.useRef<HTMLElement | null>(null)
  const confirm = React.useCallback((options: ConfirmOptions = {}) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return new Promise<boolean>((resolve) => setRequest({ ...options, resolve }))
  }, [])
  const settle = (ok: boolean) => {
    request?.resolve(ok)
    setRequest(null)
  }
  const dialog = (
    <AlertDialog open={request !== null} onOpenChange={(open) => (open ? undefined : settle(false))}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          const target = returnFocus.current
          if (target && target.isConnected) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{request?.title ?? "Are you sure?"}</AlertDialogTitle>
          <AlertDialogDescription>{request?.description ?? "Your changes will be saved."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="outline" onClick={() => settle(false)}>
            {request?.cancelLabel ?? "Cancel"}
          </AlertDialogCancel>
          <AlertDialogAction variant={request?.tone === "destructive" ? "destructive" : "brand"} onClick={() => settle(true)}>
            {request?.confirmLabel ?? "Yes, save"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return [confirm, dialog]
}

type SaveButtonProps = Omit<ButtonProps, "onClick" | "type"> & {
  /** What happens after "Yes, save". Leave out to submit the button's form instead. */
  onSave?: () => unknown
  /** The question's explanation, e.g. "The front matter will be saved and used in the next book you create." */
  confirmDescription?: React.ReactNode
  confirmTitle?: React.ReactNode
  confirmLabel?: string
  /** Checks run before the question; return false (after showing the problems) to stop there. */
  validate?: () => boolean
}

/**
 * Every save button: asks "Are you sure?" first, then saves.
 * Inside a <form> without onSave, it checks the form and then submits it, so the form's own onSubmit runs.
 */
function SaveButton({ onSave, confirmDescription, confirmTitle, confirmLabel, validate, children = "Save", ...props }: SaveButtonProps) {
  const [confirm, confirmDialog] = useConfirm()
  const ref = React.useRef<HTMLButtonElement>(null)
  const ask = async () => {
    const form = ref.current?.form ?? null
    if (!onSave && form && !form.reportValidity()) return
    if (validate && !validate()) return
    const ok = await confirm({ title: confirmTitle, description: confirmDescription, confirmLabel })
    if (!ok) return
    if (onSave) await onSave()
    else form?.requestSubmit()
  }
  return (
    <>
      <Button ref={ref} type="button" data-save-button="" onClick={() => void ask()} {...props}>
        {children}
      </Button>
      {confirmDialog}
    </>
  )
}

/** The row of form buttons, always at the bottom of the form; it stays in view while a long form scrolls. */
function FormActions({ className, sticky = true, ...props }: React.ComponentProps<"div"> & { sticky?: boolean }) {
  return (
    <div
      data-slot="form-actions"
      className={cn(
        "mt-6 flex flex-wrap items-center justify-end gap-2.5 border-t border-border pt-4",
        sticky && "sticky bottom-0 z-20 rounded-b-[inherit] bg-card/95 pb-4 backdrop-blur-sm",
        className
      )}
      {...props}
    />
  )
}

export { FormActions, SaveButton, useConfirm }
export type { ConfirmOptions }
