/**
 * A single-process demo: a cluster runner backed by SQLite, a few workflows,
 * a traffic generator and the workflow UI server beside them.
 *
 *   node src/demo/main.ts
 */
import { NodeClusterSocket, NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Config, Effect, Layer, Random, Schedule } from "effect"
import { ClusterWorkflowEngine } from "effect/cluster"
import { createServer } from "node:http"
import * as WorkflowUi from "../server/WorkflowUi.ts"
import { OrderFulfillment, workflows, WorkflowsLive } from "./workflows.ts"

const SqlLive = SqliteClient.layer({ filename: "demo.db" })

const ClusterLive = NodeClusterSocket.layer({ storage: "sql" }).pipe(Layer.provide(SqlLive))

const EngineLive = ClusterWorkflowEngine.layer.pipe(Layer.provideMerge(ClusterLive))

const carriers = ["ups", "fedex", "dhl"] as const

// Starts an order every few seconds so there is always something in flight.
const Traffic = Layer.effectDiscard(
  Effect.gen(function*() {
    const enabled = yield* Config.Boolean("DEMO_TRAFFIC").pipe(Config.withDefault(true))
    if (!enabled) return
    const placeOrder = Effect.gen(function*() {
      const n = yield* Random.nextIntBetween(100_000, 999_999)
      yield* OrderFulfillment.execute({
        orderId: `ord-${n}`,
        email: `customer${n % 97}@example.com`,
        amountCents: n % 50_000,
        carrier: carriers[n % 3]!,
        requiresApproval: n % 5 === 0
      }, { discard: true })
    })
    yield* placeOrder.pipe(
      Effect.repeat(Schedule.spaced("6 seconds")),
      Effect.forkScoped
    )
  })
)

const UiLive = WorkflowUi.layer({ workflows }).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: 3939 }))
)

const Main = Layer.mergeAll(WorkflowsLive, Traffic, UiLive).pipe(
  Layer.provide(EngineLive),
  Layer.provide(SqlLive)
)

Layer.launch(Main).pipe(NodeRuntime.runMain)
