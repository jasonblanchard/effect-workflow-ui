# effect-workflow-ui

A console for [Effect workflows](https://effect.website/docs/v4/api/effect/workflow/Workflow) running on
`ClusterWorkflowEngine`. It reads the cluster's SQL message storage directly and controls workflows through
`WorkflowEngine`.

- **Executions**: every execution with live status, running activities, parent and duration; filter by status,
  workflow or id.
- **Execution detail**: the whole tree of nested workflows drawn as a timeline with each activity attempt, plus
  input, result, activities and event history. Interrupt or resume from here.
- **Workflows**: definitions registered with the server (payload, success and error schemas) and workflows only
  seen in storage. Start one with a JSON payload.
- **Runners**: registered runners, health, heartbeat and shard ownership.

Built with Effect v4 (`effect@4.2`), Effect UI (`effect/ui`) and [effectcn](https://www.effectcn.com) components.

## Try the demo

```sh
pnpm install
pnpm build   # builds the UI into dist/ui
pnpm demo    # a SQLite-backed runner, demo workflows, traffic, and the UI on http://localhost:3939
```

For UI development, run `pnpm demo` and `pnpm dev:ui` (Vite on http://localhost:5199, proxying `/rpc`), or
`pnpm dev` for both. Set `DEMO_TRAFFIC=false` to stop the demo from placing orders.

## Add it to your workflow process

`WorkflowUi.layer` needs the cluster's `SqlClient`, a `WorkflowEngine` and an `HttpServer`:

```ts
import { NodeHttpServer } from "@effect/platform-node"
import { Layer } from "effect"
import { createServer } from "node:http"
import * as WorkflowUi from "./src/server/WorkflowUi.ts"

const UiLive = WorkflowUi.layer({
  workflows: [OrderFulfillment, SendEmail], // can be started, interrupted, resumed; schemas shown
  prefix: "cluster",                        // storage table prefix (default)
  pollInterval: "1 second"                  // how often the live streams read storage (default)
}).pipe(Layer.provide(NodeHttpServer.layer(createServer, { port: 3939 })))

// provide it the same WorkflowEngine and SqlClient layers as your workflows
```

See [src/demo/main.ts](src/demo/main.ts). The process doesn't have to run the workflows: a client-only cluster
member with access to the database can host the UI.

## How it works

`ClusterWorkflowEngine` stores each execution as an entity `Workflow/<name>` with the execution id as entity id.
[WorkflowStorage.ts](src/server/WorkflowStorage.ts) derives everything from `<prefix>_messages` and
`<prefix>_replies`:

| Request tag | Meaning |
| --- | --- |
| `run` | The execution. Its reply is `Complete` or `Suspended`; no reply means it is running. The payload carries the parent reference, which gives the tree. |
| `activity` | One activity attempt and its result. |
| `deferred` | A completed `DurableDeferred`, a fired clock, or the interrupt signal. |
| `resume` | A wake-up after a child workflow finished. |

Durable clocks are requests to `Workflow/-/DurableClock`; runners come from `<prefix>_runners` and
`<prefix>_locks`. The server exposes this over RPC ([src/api/Rpcs.ts](src/api/Rpcs.ts)); the `Watch*` RPCs are
streams that re-read storage on an interval and emit only on change, which the UI consumes as stream queries.

## Limits

- No auth. Don't expose the port.
- Reads depend on `ClusterWorkflowEngine`'s storage layout in `effect@4.2.1`, which is marked unstable.
- Tested against SQLite. The queries are written to also run on Postgres and MySQL; MSSQL isn't supported.
- The list follows the 500 newest executions (status counts cover all). Filters apply to those.
- Workflows not passed to `WorkflowUi.layer` can be watched but not started, interrupted or resumed.
- Suspended workflows waiting on a `DurableDeferred` can't be completed from the UI yet.
