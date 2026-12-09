/**
 * One execution: its status, the tree of workflows it belongs to drawn as a
 * timeline, its activities, input, result and event history. Everything
 * follows the server's stream, so it updates while the workflow runs.
 */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { cn } from "#lib/cn"
import { Button } from "#ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card"
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "#ui/table"
import {
  type Activity,
  type ExecutionDetail,
  isTerminal,
  type TimelineEvent,
  type TreeNode
} from "../../api/Domain.ts"
import { InterruptExecution, ResumeExecution, WatchExecution } from "../client.ts"
import {
  causeMessage,
  ErrorState,
  errorMessage,
  JsonBlock,
  LiveDot,
  Loading,
  Mono,
  Stat,
  statusBar,
  StatusBadge
} from "../components/views.ts"
import { dateTime, duration, shortId, time } from "../format.ts"
import { AppRoute } from "../routes.ts"

export const ExecutionPageMessage = UiSchema.TaggedEnum({
  ClickedInterrupt: {},
  ClickedResume: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String },
  DismissedNotice: {}
})

const eventTone: Record<TimelineEvent["kind"], string> = {
  Started: "bg-brand",
  ActivityStarted: "bg-muted-foreground/50",
  ActivityCompleted: "bg-success",
  ActivityFailed: "bg-destructive",
  ChildStarted: "bg-brand",
  ChildCompleted: "bg-success",
  ClockScheduled: "bg-muted-foreground/50",
  ClockFired: "bg-muted-foreground/50",
  DeferredCompleted: "bg-success",
  InterruptRequested: "bg-warning",
  Suspended: "bg-muted-foreground/50",
  Completed: "bg-success",
  Failed: "bg-destructive",
  Interrupted: "bg-warning"
}

export const ExecutionPage = Html.component({
  name: "ExecutionPage",
  props: Schema.Struct({
    workflowName: Schema.String,
    executionId: Schema.String,
    now: Schema.Number
  }),
  model: Schema.Struct({
    notice: Schema.NullOr(Schema.Struct({ tone: Schema.Literals(["info", "error"]), text: Schema.String }))
  }),
  message: ExecutionPageMessage,
  queries: {
    detail: {
      query: WatchExecution,
      args: ({ props }) => ({ workflowName: props.workflowName, executionId: props.executionId })
    }
  }
}).make({
  init: () => ({ notice: null }),
  update: {
    ClickedInterrupt: ($) =>
      $.evolve({ notice: null }).run(
        InterruptExecution.make({ workflowName: $.props.workflowName, executionId: $.props.executionId }).pipe(
          Command.match({
            onSuccess: () =>
              ExecutionPageMessage.SucceededAction({
                notice: "Interrupt requested. The workflow stops once its runner handles the signal."
              }),
            onFailure: (error) => ExecutionPageMessage.FailedAction({ reason: errorMessage(error) })
          })
        )
      ),
    ClickedResume: ($) =>
      $.evolve({ notice: null }).run(
        ResumeExecution.make({ workflowName: $.props.workflowName, executionId: $.props.executionId }).pipe(
          Command.match({
            onSuccess: () => ExecutionPageMessage.SucceededAction({ notice: "Resume requested." }),
            onFailure: (error) => ExecutionPageMessage.FailedAction({ reason: errorMessage(error) })
          })
        )
      ),
    SucceededAction: ($, { notice }) => $.evolve({ notice: { tone: "info" as const, text: notice } }),
    FailedAction: ($, { reason }) => $.evolve({ notice: { tone: "error" as const, text: reason } }),
    DismissedNotice: ($) => $.evolve({ notice: null })
  },
  head: ({ props }) => [Head.title(`${props.workflowName} · ${shortId(props.executionId)}`)],
  view: (h, model) => {
    const now = h.props.now

    const waitingOn = (detail: ExecutionDetail): string | null => {
      const { execution } = detail
      if (execution.status !== "Suspended" && execution.status !== "SuspendedOnFailure") return null
      if (execution.status === "SuspendedOnFailure") return "Suspended after a failure. Resume to replay it."
      const reasons: Array<string> = []
      for (const clock of detail.clocks) {
        if (!clock.fired) reasons.push(`sleeping until ${time(clock.wakeUp).slice(0, 8)} (${clock.name})`)
      }
      for (const node of detail.tree) {
        if (
          node.parent?.executionId === execution.executionId && node.parent.workflowName === execution.workflowName &&
          !isTerminal(node.status)
        ) reasons.push(`child ${node.workflowName}`)
      }
      return reasons.length > 0 ? `Waiting on ${reasons.join(", ")}` : "Waiting for a signal (durable deferred)"
    }

    // --- The tree as a timeline -------------------------------------------

    const tree = (detail: ExecutionDetail) => {
      const nodes = detail.tree
      const start = Math.min(...nodes.map((node) => node.startedAt))
      const liveEnd = now === 0 ? start : now
      const end = Math.max(
        start + 1000,
        ...nodes.map((node) => node.endedAt ?? liveEnd),
        ...nodes.flatMap((node) => node.activities.map((activity) => activity.endedAt ?? activity.startedAt))
      )
      const span = end - start
      const bar = (from: number, to: number | null, fill: string, label: string) => {
        const left = ((from - start) / span) * 100
        const width = (((to ?? liveEnd) - from) / span) * 100
        return h.div.class("relative h-full").children(
          h.div
            .class(cn("absolute top-1/2 h-2.5 min-w-[3px] -translate-y-1/2 rounded-full", fill))
            .style({ left: `${Math.max(0, left)}%`, width: `${Math.max(0, Math.min(100 - left, width))}%` })
            .attr("title", label)
        )
      }

      const activityRow = (node: TreeNode, activity: Activity) =>
        h.div
          .key(`${node.executionId}/${activity.name}/${activity.attempt}`)
          .class("grid h-7 grid-cols-[minmax(0,20rem)_minmax(0,1fr)_4.5rem] items-center gap-3 px-4 text-xs")
          .children(
            h.div.class("flex min-w-0 items-center gap-1.5 text-muted-foreground")
              .style({ paddingLeft: `${node.depth * 1.25 + 1.5}rem` })
              .children(
                h.span.class("truncate").children(activity.name),
                activity.attempt > 1 &&
                  h.span.class("shrink-0 rounded-sm bg-muted px-1 text-[10px]").children(`attempt ${activity.attempt}`)
              ),
            bar(
              activity.startedAt,
              activity.endedAt ?? (activity.status === "Running" ? null : activity.startedAt),
              cn(statusBar[activity.status], "h-1.5 opacity-80"),
              `${activity.name}: ${activity.status}`
            ),
            h.span.class("text-right text-muted-foreground tabular-nums").children(
              activity.endedAt !== null
                ? duration(activity.endedAt - activity.startedAt)
                : activity.status === "Running" && now !== 0
                ? duration(now - activity.startedAt)
                : "—"
            )
          )

      const nodeRow = (node: TreeNode) => {
        const current = node.executionId === h.props.executionId && node.workflowName === h.props.workflowName
        return h.div.key(`${node.workflowName}/${node.executionId}`).class("border-b last:border-0").children(
          h.div
            .class(cn(
              "grid h-9 grid-cols-[minmax(0,20rem)_minmax(0,1fr)_4.5rem] items-center gap-3 px-4 text-[13px]",
              current && "bg-brand-wash"
            ))
            .children(
              h.div.class("flex min-w-0 items-center gap-2").style({ paddingLeft: `${node.depth * 1.25}rem` }).children(
                node.depth > 0 && h.span.class("text-muted-foreground").attr("aria-hidden", "true").children("↳"),
                h.a
                  .attr("href", AppRoute.Execution.href({ params: node }))
                  .attr("aria-current", current ? "page" : undefined)
                  .class("truncate font-medium text-foreground underline decoration-transparent underline-offset-4 hover:decoration-current")
                  .children(node.workflowName),
                StatusBadge(h, node.status)
              ),
              bar(node.startedAt, node.endedAt, statusBar[node.status], `${node.workflowName}: ${node.status}`),
              h.span.class("text-right text-muted-foreground tabular-nums").children(
                node.endedAt !== null
                  ? duration(node.endedAt - node.startedAt)
                  : now === 0
                  ? ""
                  : duration(now - node.startedAt)
              )
            ),
          node.activities.map((activity) => activityRow(node, activity))
        )
      }

      return Card(h, { class: "gap-0 py-0" }).children(
        h.div
          .class(
            "grid grid-cols-[minmax(0,20rem)_minmax(0,1fr)_4.5rem] items-center gap-3 border-b px-4 py-2.5 text-xs text-muted-foreground"
          )
          .children(
            h.span.class("font-medium text-foreground").children(
              nodes.length > 1 ? `Workflow tree · ${nodes.length} executions` : "Timeline"
            ),
            h.div.class("flex justify-between tabular-nums").children(
              [0, 0.25, 0.5, 0.75, 1].map((fraction) => h.span.key(String(fraction)).children(duration(span * fraction)))
            ),
            h.span.class("text-right").children("Duration")
          ),
        h.div.attr("role", "tree").children(nodes.map(nodeRow))
      )
    }

    // --- Activities and history -------------------------------------------

    const activities = (detail: ExecutionDetail) =>
      Card(h, { class: "gap-0 py-0" }).children(
        CardHeader(h, { class: "border-b py-3" }).children(CardTitle(h, { class: "text-[13px]" }).children("Activities")),
        detail.activities.length === 0
          ? h.p.class("m-0 px-5 py-6 text-[13px] text-muted-foreground").children("This workflow hasn't run an activity.")
          : TableContainer(h).children(
            Table(h, { size: "sm", class: "[&_td:first-child]:pl-5 [&_th:first-child]:pl-5" }).children(
              TableHeader(h).children(
                TableRow(h).children(
                  TableHead(h).children("Activity"),
                  TableHead(h).children("Attempt"),
                  TableHead(h).children("Status"),
                  TableHead(h).children("Started"),
                  TableHead(h).children("Duration"),
                  TableHead(h).children("Result")
                )
              ),
              TableBody(h).children(detail.activities.map((activity) =>
                TableRow(h).key(`${activity.name}/${activity.attempt}`).children(
                  TableCell(h, { class: "font-medium" }).children(activity.name),
                  TableCell(h, { class: "tabular-nums" }).children(String(activity.attempt)),
                  TableCell(h).children(StatusBadge(h, activity.status)),
                  TableCell(h, { class: "text-muted-foreground tabular-nums" }).children(time(activity.startedAt)),
                  TableCell(h, { class: "text-muted-foreground tabular-nums" }).children(
                    activity.endedAt !== null
                      ? duration(activity.endedAt - activity.startedAt)
                      : activity.status === "Running" && now !== 0
                      ? duration(now - activity.startedAt)
                      : "—"
                  ),
                  TableCell(h, { class: "max-w-80 truncate" }).children(
                    activity.result === null
                      ? h.span.class("text-muted-foreground").children("—")
                      : Mono(h).attr("title", JSON.stringify(activity.result)).children(JSON.stringify(activity.result))
                  )
                )
              ))
            )
          )
      )

    const history = (detail: ExecutionDetail) => {
      const start = detail.execution.startedAt
      return Card(h, { class: "gap-0 py-0" }).children(
        CardHeader(h, { class: "border-b py-3" }).children(
          CardTitle(h, { class: "text-[13px]" }).children(`Event history · ${detail.timeline.length}`)
        ),
        h.ol.class("m-0 list-none p-0").children(detail.timeline.map((event, index) =>
          h.li
            .key(`${index}/${event.at}/${event.label}`)
            .class("grid grid-cols-[6.5rem_4rem_1rem_minmax(0,1fr)] items-baseline gap-3 border-b px-5 py-2 text-[13px] last:border-0")
            .children(
              h.time.class("text-xs text-muted-foreground tabular-nums").children(time(event.at)),
              h.span.class("text-right text-xs text-muted-foreground tabular-nums").children(
                `+${duration(event.at - start)}`
              ),
              h.span.class(cn("size-2 self-center rounded-full", eventTone[event.kind])).attr("aria-hidden", "true"),
              h.div.class("min-w-0").children(
                h.span.children(event.label),
                event.detail !== null &&
                  h.span.class("ml-2 font-mono text-xs break-all text-muted-foreground").children(event.detail)
              )
            )
        ))
      )
    }

    const page = (detail: ExecutionDetail, live: boolean) => {
      const { execution } = detail
      const terminal = isTerminal(execution.status)
      const waiting = waitingOn(detail)
      const acting = h.isRunning(InterruptExecution) || h.isRunning(ResumeExecution)
      return h.div.class("flex flex-col gap-5").children(
        h.header.class("flex flex-wrap items-start justify-between gap-4").children(
          h.div.class("flex min-w-0 flex-col gap-1.5").children(
            h.nav.attr("aria-label", "Breadcrumb").class("flex items-center gap-1.5 text-xs text-muted-foreground").children(
              h.a.attr("href", AppRoute.Executions.href()).class("text-muted-foreground no-underline hover:text-foreground")
                .children("Executions"),
              "/",
              h.a
                .attr("href", AppRoute.Executions.href({ search: { workflow: execution.workflowName } }))
                .class("text-muted-foreground no-underline hover:text-foreground")
                .children(execution.workflowName)
            ),
            h.div.class("flex flex-wrap items-center gap-3").children(
              h.h1.class("m-0 text-xl font-semibold tracking-tight").children(execution.workflowName),
              StatusBadge(h, execution.status),
              LiveDot(h, live)
            ),
            Mono(h, { class: "text-muted-foreground select-all" }).children(execution.executionId)
          ),
          h.div.class("flex items-center gap-2").children(
            !terminal && execution.status !== "Running" &&
              Button(h, {
                variant: "outline",
                props: { disabled: !execution.controllable || acting },
                onPress: ExecutionPageMessage.ClickedResume()
              }).children("Resume"),
            !terminal &&
              Button(h, {
                variant: "destructive",
                loading: h.isRunning(InterruptExecution),
                props: { disabled: !execution.controllable || acting },
                onPress: ExecutionPageMessage.ClickedInterrupt()
              }).children("Interrupt")
          )
        ),
        !terminal && !execution.controllable &&
          h.p.class("m-0 rounded-md border bg-muted/50 px-3 py-2 text-xs text-muted-foreground").children(
            `${execution.workflowName} isn't registered with the workflow UI server, so it can be watched but not controlled.`
          ),
        model.notice !== null &&
          h.div
            .attr("role", model.notice.tone === "error" ? "alert" : "status")
            .class(cn(
              "flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-[13px]",
              model.notice.tone === "error"
                ? "border-destructive/30 bg-destructive/10 text-destructive"
                : "bg-brand-wash"
            ))
            .children(
              model.notice.text,
              Button(h, { variant: "ghost", size: "sm", onPress: ExecutionPageMessage.DismissedNotice() })
                .children("Dismiss")
            ),
        Card(h, { size: "sm" }).children(
          CardContent(h).children(
            h.dl.class("m-0 grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4").children(
              Stat(h, { label: "Started", value: dateTime(execution.startedAt) }),
              Stat(h, {
                label: terminal ? "Ended" : "State",
                value: execution.endedAt !== null ? dateTime(execution.endedAt) : waiting ?? "Executing"
              }),
              Stat(h, {
                label: "Duration",
                value: execution.endedAt !== null
                  ? duration(execution.endedAt - execution.startedAt)
                  : now === 0
                  ? "—"
                  : duration(now - execution.startedAt)
              }),
              h.div.class("flex min-w-0 flex-col gap-0.5").children(
                h.dt.class("text-xs text-muted-foreground").children("Parent"),
                h.dd.class("m-0 truncate text-[13px] font-medium").children(
                  execution.parent === null
                    ? "None (top-level)"
                    : h.a
                      .attr("href", AppRoute.Execution.href({ params: execution.parent }))
                      .class("text-foreground underline underline-offset-4")
                      .children(execution.parent.workflowName)
                )
              )
            )
          )
        ),
        tree(detail),
        h.div.class("grid gap-5 lg:grid-cols-2").children(
          Card(h, { size: "sm" }).children(
            CardHeader(h).children(CardTitle(h, { class: "text-[13px]" }).children("Input")),
            CardContent(h).children(JsonBlock(h, detail.payload))
          ),
          Card(h, { size: "sm" }).children(
            CardHeader(h).children(
              CardTitle(h, { class: "text-[13px]" }).children(
                execution.status === "Succeeded" ? "Result" : terminal ? "Failure" : "Result"
              )
            ),
            CardContent(h).children(
              terminal || detail.result !== null
                ? JsonBlock(h, detail.result)
                : h.p.class("m-0 text-[13px] text-muted-foreground").children("The workflow hasn't finished.")
            )
          )
        ),
        activities(detail),
        history(detail)
      )
    }

    return AsyncResult.match(h.queries.detail, {
      onInitial: () => Loading(h, "Loading execution"),
      onFailure: ({ cause }) =>
        h.div.class("flex flex-col gap-4").children(
          ErrorState(h, { title: "Couldn't load this execution", description: causeMessage(cause) }),
          h.a.attr("href", AppRoute.Executions.href()).class("self-center text-[13px] text-foreground underline")
            .children("Back to executions")
        ),
      onSuccess: ({ value, waiting }) => page(value, !waiting)
    })
  }
})
