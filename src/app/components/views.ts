/**
 * Stateless view functions shared by the pages.
 */
import { Cause, type Schema } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { cn } from "#lib/cn"
import { Badge, BadgeDot, type BadgeVariant } from "#ui/badge"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "#ui/empty"
import { Spinner } from "#ui/spinner"
import type { ActivityStatus, ExecutionStatus } from "../../api/Domain.ts"
import { json } from "../format.ts"

const statusLook: Record<ExecutionStatus, { label: string; variant: BadgeVariant; pulse?: boolean; class?: string }> = {
  Running: { label: "Running", variant: "outline", pulse: true, class: "border-transparent bg-sky-500/12 text-sky-700 dark:text-sky-300" },
  Suspended: { label: "Suspended", variant: "secondary" },
  SuspendedOnFailure: { label: "Failing", variant: "warning" },
  Succeeded: { label: "Succeeded", variant: "success" },
  Failed: { label: "Failed", variant: "destructive" },
  Interrupted: { label: "Interrupted", variant: "outline" }
}

export const statusLabel = (status: ExecutionStatus): string => statusLook[status].label

export const StatusBadge = <M>(h: Html.H<M>, status: ExecutionStatus | ActivityStatus) => {
  const look = statusLook[status]
  return Badge(h, { variant: look.variant, class: look.class }).children(
    BadgeDot(h, { class: look.pulse === true ? "animate-pulse" : undefined }),
    look.label
  )
}

/** The fill of a Gantt bar for a status. */
export const statusBar: Record<ExecutionStatus, string> = {
  Running: "bg-sky-500 animate-pulse",
  Suspended: "bg-muted-foreground/40 bg-[repeating-linear-gradient(135deg,transparent_0_4px,var(--background)_4px_6px)]",
  SuspendedOnFailure: "bg-warning",
  Succeeded: "bg-success",
  Failed: "bg-destructive",
  Interrupted: "bg-muted-foreground/60"
}

export const PageHeader = <M, C extends View.Children<M> = []>(h: Html.H<M>, options: {
  readonly title: string
  readonly description: string
  readonly actions?: C
}) =>
  h.header.class("flex flex-wrap items-end justify-between gap-4").children(
    h.div.class("min-w-0").children(
      h.h1.class("m-0 text-xl font-semibold tracking-tight").children(options.title),
      h.p.class("m-0 mt-1 text-[13px] text-muted-foreground").children(options.description)
    ),
    h.div.class("flex items-center gap-2").children(options.actions ?? [])
  )

export const Loading = <M>(h: Html.H<M>, label: string) =>
  h.div.class("flex items-center justify-center gap-2 py-16 text-[13px] text-muted-foreground").children(
    Spinner(h, { size: "sm", decorative: true }),
    label
  )

export const ErrorState = <M>(h: Html.H<M>, options: { readonly title: string; readonly description: string }) =>
  Empty(h, { variant: "outline" }).attr("role", "alert").children(
    EmptyHeader(h).children(
      EmptyTitle(h).children(options.title),
      EmptyDescription(h).children(options.description)
    )
  )

/** What a failed query says, whether it is a declared error or a transport one. */
export const errorMessage = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const tagged = error as { readonly _tag?: string; readonly message?: unknown; readonly kind?: unknown }
    if (tagged._tag === "UiRpcError") return "The workflow UI server can't be reached."
    if (typeof tagged.message === "string" && tagged.message !== "") return tagged.message
    if (typeof tagged._tag === "string") return tagged._tag
  }
  return String(error)
}

/** The message of a failed query result, from its cause. */
export const causeMessage = (cause: Cause.Cause<unknown>): string => {
  const reason = cause.reasons[0]
  if (reason === undefined) return "Unknown error"
  return errorMessage(Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : "Interrupted")
}

export const Mono = <M>(h: Html.H<M>, options: { readonly class?: string | undefined } = {}) =>
  h.span.class(cn("font-mono text-xs", options.class))

export const JsonBlock = <M>(h: Html.H<M>, value: Schema.Json, options: { readonly class?: string | undefined } = {}) =>
  h.pre.class(cn(
    "m-0 max-h-80 overflow-auto rounded-md border bg-muted/50 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words",
    options.class
  )).children(json(value))

export const Stat = <M>(h: Html.H<M>, options: { readonly label: string; readonly value: string }) =>
  h.div.class("flex min-w-0 flex-col gap-0.5").children(
    h.dt.class("text-xs text-muted-foreground").children(options.label),
    h.dd.class("m-0 truncate text-[13px] font-medium").children(options.value)
  )

export const LiveDot = <M>(h: Html.H<M>, live: boolean) =>
  h.span.class("inline-flex items-center gap-1.5 text-xs text-muted-foreground").children(
    h.span.class(cn("size-1.5 rounded-full", live ? "animate-pulse bg-success" : "bg-warning")).attr(
      "aria-hidden",
      "true"
    ),
    live ? "Live" : "Reconnecting…"
  )
