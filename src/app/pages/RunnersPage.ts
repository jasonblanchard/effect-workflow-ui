/**
 * The cluster's runners, read from runner storage: their health, heartbeat
 * and how many shards each holds.
 */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Head } from "effect/ui"
import { Html } from "effect/ui/html"
import { Badge, BadgeDot } from "#ui/badge"
import { Card, CardContent } from "#ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "#ui/empty"
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "#ui/table"
import type { Runners } from "../../api/Domain.ts"
import { WatchRunners } from "../client.ts"
import { causeMessage, ErrorState, LiveDot, Loading, Mono, PageHeader, Stat } from "../components/views.ts"
import { ago } from "../format.ts"

export const RunnersPage = Html.component({
  name: "RunnersPage",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { runners: { query: WatchRunners, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Runners")],
  view: (h) => {
    const now = h.props.now

    const content = (data: Runners) =>
      h.div.class("flex flex-col gap-4").children(
        Card(h, { size: "sm" }).children(
          CardContent(h).children(
            h.dl.class("m-0 grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4").children(
              Stat(h, { label: "Runners", value: String(data.runners.length) }),
              Stat(h, {
                label: "Healthy",
                value: `${data.runners.filter((runner) => runner.healthy).length} of ${data.runners.length}`
              }),
              Stat(h, { label: "Shards assigned", value: data.totalShards.toLocaleString() }),
              Stat(h, { label: "Pending messages", value: data.unprocessedMessages.toLocaleString() })
            )
          )
        ),
        data.runners.length === 0
          ? Empty(h, { variant: "outline" }).children(
            EmptyHeader(h).children(
              EmptyTitle(h).children("No runners registered"),
              EmptyDescription(h).children(
                "Runners appear here when the cluster uses SQL runner storage. In-memory runner storage isn't visible."
              )
            )
          )
          : h.div.class("overflow-hidden rounded-lg border bg-card").children(
            TableContainer(h).children(
              Table(h).children(
                TableHeader(h).children(
                  TableRow(h).children(
                    TableHead(h).children("Address"),
                    TableHead(h).children("Health"),
                    TableHead(h).children("Machine id"),
                    TableHead(h).children("Shard groups"),
                    TableHead(h).children("Weight"),
                    TableHead(h, { class: "w-64" }).children("Shards"),
                    TableHead(h).children("Last heartbeat")
                  )
                ),
                TableBody(h).children(data.runners.map((runner) => {
                  const share = data.totalShards === 0 ? 0 : runner.shards / data.totalShards
                  return TableRow(h).key(runner.address).children(
                    TableCell(h).children(Mono(h, { class: "font-medium" }).children(runner.address)),
                    TableCell(h).children(
                      Badge(h, { variant: runner.healthy ? "success" : "destructive" }).children(
                        BadgeDot(h),
                        runner.healthy ? "Healthy" : "Unhealthy"
                      )
                    ),
                    TableCell(h, { class: "tabular-nums" }).children(String(runner.machineId)),
                    TableCell(h).children(runner.groups.join(", ") || "—"),
                    TableCell(h, { class: "tabular-nums" }).children(String(runner.weight)),
                    TableCell(h).children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("h-1.5 flex-1 overflow-hidden rounded-full bg-muted").children(
                          h.div.class("h-full rounded-full bg-brand").style({ width: `${share * 100}%` })
                        ),
                        h.span.class("w-20 text-right text-xs text-muted-foreground tabular-nums").children(
                          `${runner.shards} · ${Math.round(share * 100)}%`
                        )
                      )
                    ),
                    TableCell(h, { class: "text-muted-foreground tabular-nums" }).children(
                      runner.lastHeartbeat === null || now === 0 ? "—" : ago(runner.lastHeartbeat, now)
                    )
                  )
                }))
              )
            )
          )
      )

    return h.div.class("flex flex-col gap-6").children(
      PageHeader(h, {
        title: "Runners",
        description: "The machines that own shards and execute workflows.",
        actions: [AsyncResult.isSuccess(h.queries.runners) && LiveDot(h, !h.queries.runners.waiting)]
      }),
      AsyncResult.match(h.queries.runners, {
        onInitial: () => Loading(h, "Loading runners"),
        onFailure: ({ cause }) => ErrorState(h, { title: "Couldn't load runners", description: causeMessage(cause) }),
        onSuccess: ({ value }) => content(value)
      })
    )
  }
})
