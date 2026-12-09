/**
 * The root: holds the route and the clock, draws the shell and picks the page.
 */
import { Clock, Effect, Schema, Stream } from "effect"
import { Component, Head, Router, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { cn } from "#lib/cn"
import { buttonVariants } from "#ui/button"
import { ClientLive } from "./client.ts"
import { ExecutionPage } from "./pages/ExecutionPage.ts"
import { ExecutionsPage } from "./pages/ExecutionsPage.ts"
import { RunnersPage } from "./pages/RunnersPage.ts"
import { WorkflowsPage } from "./pages/WorkflowsPage.ts"
import { AppRoute } from "./routes.ts"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  Ticked: { now: Schema.Number }
})

const icons = {
  executions: "M4 6h16M4 12h16M4 18h10",
  workflows: "M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3v6M6 3a2 2 0 1 0 0 .01M18 21a2 2 0 1 0 0-.01",
  runners: "M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01"
} as const

const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  // `now` drives every relative time and running duration. It is 0 until the
  // first tick, which pages treat as "not known yet".
  model: Schema.Struct({ route: AppRoute, now: Schema.Number }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route, now: 0 }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    Ticked: ($, { now }) => $.evolve({ now })
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make(
      "clock",
      Stream.tick("1 second").pipe(
        Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, (now) => AppMessage.Ticked({ now })))
      )
    )
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Effect Workflows`), HtmlHead.lang("en")],
  view: (h, { now, route }) => {
    const link = (label: string, href: string, icon: string, active: boolean) =>
      h.a
        .attr("href", href)
        .attr("aria-current", active ? "page" : undefined)
        .class(cn(
          buttonVariants({ variant: "ghost" }),
          "w-full justify-start gap-2.5 px-2.5 text-muted-foreground",
          active && "bg-accent text-foreground"
        ))
        .children(
          h.el("svg")
            .attrs({
              viewBox: "0 0 24 24",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.75",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "aria-hidden": "true"
            })
            .children(h.el("path").attr("d", icon)),
          label
        )

    return h.div.class("flex min-h-screen bg-background text-foreground").children(
      h.aside.class("sticky top-0 flex h-screen w-56 shrink-0 flex-col gap-6 border-r bg-card px-3 py-5").children(
        h.a.attr("href", AppRoute.Executions.href()).class("flex items-center gap-2.5 px-2.5 text-foreground no-underline")
          .children(
            h.span.class(
              "grid size-7 place-items-center rounded-md bg-primary text-[13px] font-semibold text-primary-foreground"
            ).attr("aria-hidden", "true").children("W"),
            h.span.class("flex flex-col leading-tight").children(
              h.span.class("text-[13px] font-semibold").children("Effect Workflows"),
              h.span.class("text-[11px] text-muted-foreground").children("Cluster console")
            )
          ),
        h.nav.attr("aria-label", "Main").class("flex flex-col gap-0.5").children(
          link(
            "Executions",
            AppRoute.Executions.href(),
            icons.executions,
            route._tag === "Executions" || route._tag === "Execution"
          ),
          link("Workflows", AppRoute.Workflows.href(), icons.workflows, route._tag === "Workflows"),
          link("Runners", AppRoute.Runners.href(), icons.runners, route._tag === "Runners")
        )
      ),
      h.main.class("min-w-0 flex-1 px-8 py-7").children(
        h.div.class("mx-auto max-w-6xl").children(
          AppRoute.match(route, {
            Executions: (route) => ExecutionsPage(h, { key: AppRoute.printPath(route), props: { route, now } }),
            Execution: (route) =>
              ExecutionPage(h, {
                key: AppRoute.printPath(route),
                props: { workflowName: route.params.workflowName, executionId: route.params.executionId, now }
              }),
            Workflows: (route) => WorkflowsPage(h, { key: AppRoute.printPath(route), props: { now } }),
            Runners: (route) => RunnersPage(h, { key: AppRoute.printPath(route), props: { now } }),
            NotFound: () =>
              h.section.class("flex flex-col items-center gap-3 py-24 text-center").children(
                h.h1.class("m-0 text-xl font-semibold").children("Page not found"),
                h.a.attr("href", AppRoute.Executions.href()).class(buttonVariants({ variant: "outline" })).children(
                  "Back to executions"
                )
              )
          })
        )
      )
    )
  }
})

// The pages share one RPC client and one query cache, so the root provides
// them. Only the platform `HttpClient` and the Router are left for the entry.
export const App = AppNoDeps.pipe(Component.provide(ClientLive))
