/**
 * The list of workflow executions, pushed live by the server. The filters are
 * the route's search, so this page keeps no state of its own.
 */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { cn } from "#lib/cn"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "#ui/empty"
import { Input, inputVariants } from "#ui/input"
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "#ui/table"
import { type Execution, ExecutionRef, ExecutionStatus, type Overview } from "../../api/Domain.ts"
import { WatchOverview, WatchWorkflows } from "../client.ts"
import { StartWorkflow } from "../components/StartWorkflow.ts"
import { causeMessage, ErrorState, LiveDot, Loading, Mono, PageHeader, StatusBadge, statusLabel } from "../components/views.ts"
import { ago, duration, shortId } from "../format.ts"
import { AppRoute } from "../routes.ts"

const ExecutionsRoute = AppRoute.subset(["Executions"])
const Navigation = Router.navigable(AppRoute)

export const ExecutionsPageMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { text: Schema.String },
  SelectedWorkflow: { name: Schema.String },
  ToggledRootsOnly: { checked: Schema.Boolean },
  StartedWorkflow: { execution: ExecutionRef }
})

// How many executions the list follows. The status counts cover all of them.
const limit = 500

const statuses = ExecutionStatus.literals

export const ExecutionsPage = Html.component({
  name: "ExecutionsPage",
  props: Schema.Struct({ route: ExecutionsRoute, now: Schema.Number }),
  model: Schema.Struct({}),
  message: ExecutionsPageMessage,
  queries: {
    overview: { query: WatchOverview, args: () => ({ limit }) },
    workflows: { query: WatchWorkflows, args: () => ({}) }
  }
}).make({
  init: () => ({}),
  update: {
    UpdatedSearch: ($, { text }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { q: text || undefined }).pipe(Command.asNoop)),
    SelectedWorkflow: ($, { name }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { workflow: name || undefined }).pipe(Command.asNoop)),
    ToggledRootsOnly: ($, { checked }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { roots: checked ? "1" : undefined }).pipe(Command.asNoop)),
    StartedWorkflow: ($, { execution }) =>
      $.run(Navigation.Execution.push({ params: execution }).pipe(Command.asNoop))
  },
  head: () => [Head.title("Executions")],
  view: (h) => {
    const { now, route } = h.props
    const search = route.search
    const registered = AsyncResult.isSuccess(h.queries.workflows)
      ? h.queries.workflows.value.filter((workflow) => workflow.registered)
      : []
    const names = AsyncResult.isSuccess(h.queries.workflows)
      ? h.queries.workflows.value.map((workflow) => workflow.name)
      : []

    const matches = (execution: Execution) => {
      if (search.status !== undefined && execution.status !== search.status) return false
      if (search.workflow !== undefined && execution.workflowName !== search.workflow) return false
      if (search.roots === "1" && execution.parent !== null) return false
      if (search.q !== undefined) {
        const q = search.q.toLowerCase()
        return execution.executionId.toLowerCase().includes(q) || execution.workflowName.toLowerCase().includes(q)
      }
      return true
    }

    const statusChip = (label: string, count: number, status: ExecutionStatus | undefined) => {
      const active = search.status === status
      return h.a
        .key(status ?? "all")
        .attr("href", AppRoute.Executions.href({ search: { ...search, status } }))
        .attr("aria-current", active ? "true" : undefined)
        .class(cn(
          "flex min-w-28 flex-col gap-0.5 rounded-lg border px-3.5 py-2.5 text-foreground no-underline transition-colors",
          active ? "border-brand bg-brand-wash" : "bg-card hover:bg-accent"
        ))
        .children(
          h.span.class("text-xs text-muted-foreground").children(label),
          h.span.class("text-lg leading-tight font-semibold tabular-nums").children(count.toLocaleString())
        )
    }

    const row = (execution: Execution) =>
      TableRow(h).key(`${execution.workflowName}/${execution.executionId}`).children(
        TableCell(h).children(StatusBadge(h, execution.status)),
        TableCell(h).children(
          h.a
            .attr("href", AppRoute.Execution.href({ params: execution }))
            .class("font-medium text-foreground underline decoration-transparent underline-offset-4 hover:decoration-current")
            .children(execution.workflowName)
        ),
        TableCell(h).children(
          h.a
            .attr("href", AppRoute.Execution.href({ params: execution }))
            .attr("title", execution.executionId)
            .class("text-muted-foreground no-underline hover:text-foreground")
            .children(Mono(h).children(shortId(execution.executionId)))
        ),
        TableCell(h).children(
          execution.parent === null
            ? h.span.class("text-muted-foreground").children("—")
            : h.a
              .attr("href", AppRoute.Execution.href({ params: execution.parent }))
              .class("text-muted-foreground no-underline hover:text-foreground")
              .children("↳ ", execution.parent.workflowName)
        ),
        TableCell(h, { class: "max-w-56 truncate text-muted-foreground" }).children(
          execution.runningActivities.length > 0
            ? execution.runningActivities.join(", ")
            : execution.status === "Suspended"
            ? "waiting"
            : "—"
        ),
        TableCell(h, { class: "text-muted-foreground tabular-nums" }).children(
          now === 0 ? "" : ago(execution.startedAt, now)
        ),
        TableCell(h, { class: "text-right text-muted-foreground tabular-nums" }).children(
          execution.endedAt !== null
            ? duration(execution.endedAt - execution.startedAt)
            : now === 0
            ? ""
            : duration(now - execution.startedAt)
        )
      )

    const list = (overview: Overview) => {
      const shown = overview.executions.filter(matches)
      const inFlight = overview.counts.Running + overview.counts.Suspended + overview.counts.SuspendedOnFailure
      return h.div.class("flex flex-col gap-4").children(
        h.nav.attr("aria-label", "Filter by status").class("flex flex-wrap gap-2").children(
          statusChip("All", overview.total, undefined),
          statuses.map((status) => statusChip(statusLabel(status), overview.counts[status], status))
        ),
        h.div.class("flex flex-wrap items-center gap-2").children(
          Input(h, {
            class: "w-64",
            props: { value: search.q ?? "" },
            onUpdate: ({ value }) => ExecutionsPageMessage.UpdatedSearch({ text: value })
          }).attrs({ type: "search", placeholder: "Filter by workflow or execution id", "aria-label": "Search" }),
          h.select
            .class(inputVariants({ class: "w-52" }))
            .attr("aria-label", "Workflow")
            .value(search.workflow ?? "")
            .on("change", ({ value }) => ExecutionsPageMessage.SelectedWorkflow({ name: value }))
            .children(
              h.option.attr("value", "").children("All workflows"),
              names.map((name) => h.option.key(name).attr("value", name).children(name))
            ),
          h.label.class("flex items-center gap-1.5 text-[13px] text-muted-foreground select-none").children(
            h.input.attr("type", "checkbox").checked(search.roots === "1")
              .on("change", ({ checked }) => ExecutionsPageMessage.ToggledRootsOnly({ checked })),
            "Top-level only"
          ),
          h.span.class("ml-auto text-xs text-muted-foreground tabular-nums").children(
            `${shown.length.toLocaleString()} shown · ${inFlight.toLocaleString()} in flight`
          )
        ),
        shown.length === 0
          ? Empty(h, { variant: "outline" }).children(
            EmptyHeader(h).children(
              EmptyTitle(h).children(overview.total === 0 ? "No executions yet" : "No executions match"),
              EmptyDescription(h).children(
                overview.total === 0
                  ? "Executions appear here as soon as a workflow starts."
                  : overview.total > overview.executions.length
                  ? `Filters apply to the ${overview.executions.length} newest executions.`
                  : "Try clearing a filter."
              )
            )
          )
          : h.div.class("overflow-hidden rounded-lg border bg-card").children(
            TableContainer(h).children(
              Table(h).children(
                TableHeader(h).children(
                  TableRow(h).children(
                    TableHead(h, { class: "w-32" }).children("Status"),
                    TableHead(h).children("Workflow"),
                    TableHead(h).children("Execution"),
                    TableHead(h).children("Parent"),
                    TableHead(h).children("Activity"),
                    TableHead(h).children("Started"),
                    TableHead(h, { class: "text-right" }).children("Duration")
                  )
                ),
                TableBody(h).children(shown.map(row))
              )
            )
          )
      )
    }

    return h.div.class("flex flex-col gap-6").children(
      PageHeader(h, {
        title: "Executions",
        description: "Workflow executions in the cluster's message storage, newest first.",
        actions: [
          AsyncResult.isSuccess(h.queries.overview) && LiveDot(h, !h.queries.overview.waiting),
          StartWorkflow(h, {
            props: { workflows: registered, workflowName: search.workflow, label: "Start workflow" },
            onEmit: { Started: ({ execution }) => ExecutionsPageMessage.StartedWorkflow({ execution }) }
          })
        ]
      }),
      AsyncResult.match(h.queries.overview, {
        onInitial: () => Loading(h, "Loading executions"),
        onFailure: ({ cause }) =>
          ErrorState(h, { title: "Couldn't load executions", description: causeMessage(cause) }),
        onSuccess: ({ value }) => list(value)
      })
    )
  }
})
