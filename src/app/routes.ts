import { Schema } from "effect"
import { Route } from "effect/ui"
import { ExecutionStatus } from "../api/Domain.ts"

export const AppRoute = Route.union({
  // The filters live in the URL, so a filtered list can be linked and reloaded.
  Executions: Route.make("/", {
    search: {
      status: Schema.optional(ExecutionStatus),
      workflow: Schema.optional(Schema.String),
      q: Schema.optional(Schema.String),
      roots: Schema.optional(Schema.Literal("1"))
    }
  }),
  Execution: Route.make("/executions/:workflowName/:executionId", {
    params: { workflowName: Schema.String, executionId: Schema.String }
  }),
  Workflows: Route.make("/workflows"),
  Runners: Route.make("/runners"),
  NotFound: Route.make("/*")
})

export type AppRoute = typeof AppRoute.Type
