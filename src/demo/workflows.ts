/**
 * Demo workflows: an order pipeline with nested child workflows, retried
 * activities, a durable sleep and a human approval step.
 */
import { Effect, Layer, Random, Schema } from "effect"
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow"

export class PaymentDeclined extends Schema.TaggedError<PaymentDeclined>()("PaymentDeclined", {
  orderId: Schema.String,
  reason: Schema.String
}) {}

export class CarrierUnavailable extends Schema.TaggedError<CarrierUnavailable>()("CarrierUnavailable", {
  carrier: Schema.String
}) {}

const work = (min: number, max: number) =>
  Effect.flatMap(Random.nextIntBetween(min, max), (ms) => Effect.sleep(ms))

// --- SendEmail -------------------------------------------------------------

export const SendEmail = Workflow.make("SendEmail", {
  payload: {
    id: Schema.String,
    to: Schema.String,
    template: Schema.Literals(["receipt", "shipped", "approval-needed"])
  },
  success: Schema.Struct({ messageId: Schema.String }),
  idempotencyKey: ({ id }) => id
})

const SendEmailLive = SendEmail.toLayer(Effect.fn("SendEmail")(function*(payload) {
  yield* Activity.make({ name: "RenderTemplate", execute: work(300, 1200) })
  const messageId = yield* Activity.make({
    name: "DeliverMessage",
    success: Schema.String,
    execute: work(500, 2500).pipe(Effect.as(`msg_${payload.id}`))
  })
  return { messageId }
}))

// --- ChargePayment ---------------------------------------------------------

export const ChargePayment = Workflow.make("ChargePayment", {
  payload: {
    orderId: Schema.String,
    amountCents: Schema.Int
  },
  success: Schema.Struct({ chargeId: Schema.String }),
  error: PaymentDeclined,
  idempotencyKey: ({ orderId }) => orderId
})

const ChargePaymentLive = ChargePayment.toLayer(Effect.fn("ChargePayment")(function*(payload) {
  yield* Activity.make({ name: "FraudCheck", execute: work(800, 2500) })
  const chargeId = yield* Activity.make({
    name: "CapturePayment",
    success: Schema.String,
    error: PaymentDeclined,
    execute: Effect.gen(function*() {
      yield* work(800, 3000)
      // Declines roughly one order in eight.
      if (payload.amountCents % 8 === 7) {
        return yield* new PaymentDeclined({ orderId: payload.orderId, reason: "insufficient funds" })
      }
      return `ch_${payload.orderId}`
    })
  })
  return { chargeId }
}))

// --- ShipOrder -------------------------------------------------------------

export const ShipOrder = Workflow.make("ShipOrder", {
  payload: {
    orderId: Schema.String,
    email: Schema.String,
    carrier: Schema.Literals(["ups", "fedex", "dhl"])
  },
  success: Schema.Struct({ trackingNumber: Schema.String }),
  error: CarrierUnavailable,
  idempotencyKey: ({ orderId }) => orderId
})

const ShipOrderLive = ShipOrder.toLayer(Effect.fn("ShipOrder")(function*(payload) {
  yield* Activity.make({ name: "PickAndPack", execute: work(1500, 5000) })
  const trackingNumber = yield* Activity.make({
    name: "BookCarrier",
    success: Schema.String,
    error: CarrierUnavailable,
    execute: Effect.gen(function*() {
      const attempt = yield* Activity.CurrentAttempt
      yield* work(500, 2000)
      // The first booking attempt fails about half the time.
      if (attempt === 1 && (yield* Random.nextBoolean)) {
        return yield* new CarrierUnavailable({ carrier: payload.carrier })
      }
      return `1Z${payload.orderId.toUpperCase()}`
    })
  }).pipe(Activity.retry({ times: 3 }))
  // Long enough to be scheduled as a durable clock: the workflow suspends.
  yield* DurableClock.sleep({ name: "CarrierPickupWindow", duration: "20 seconds", inMemoryThreshold: "1 second" })
  yield* SendEmail.execute({ id: `${payload.orderId}-shipped`, to: payload.email, template: "shipped" })
  return { trackingNumber }
}))

// --- OrderFulfillment ------------------------------------------------------

export const ManagerApproval = DurableDeferred.make("ManagerApproval", {
  success: Schema.Struct({ approvedBy: Schema.String })
})

export const OrderFulfillment = Workflow.make("OrderFulfillment", {
  payload: {
    orderId: Schema.String,
    email: Schema.String,
    amountCents: Schema.Int,
    carrier: Schema.Literals(["ups", "fedex", "dhl"]),
    requiresApproval: Schema.Boolean
  },
  success: Schema.Struct({
    chargeId: Schema.String,
    trackingNumber: Schema.String
  }),
  error: Schema.Union([PaymentDeclined, CarrierUnavailable]),
  idempotencyKey: ({ orderId }) => orderId
})

const OrderFulfillmentLive = OrderFulfillment.toLayer(Effect.fn("OrderFulfillment")(function*(payload) {
  yield* Activity.make({ name: "ReserveInventory", execute: work(500, 2000) })

  if (payload.requiresApproval) {
    yield* SendEmail.execute({
      id: `${payload.orderId}-approval`,
      to: "manager@example.com",
      template: "approval-needed"
    })
    // Suspends until someone completes the deferred.
    yield* DurableDeferred.await(ManagerApproval)
  }

  const { chargeId } = yield* ChargePayment.execute({
    orderId: payload.orderId,
    amountCents: payload.amountCents
  })

  // The receipt goes out while the order ships.
  const [{ trackingNumber }] = yield* Effect.all([
    ShipOrder.execute({ orderId: payload.orderId, email: payload.email, carrier: payload.carrier }),
    SendEmail.execute({ id: `${payload.orderId}-receipt`, to: payload.email, template: "receipt" })
  ], { concurrency: "unbounded" })

  return { chargeId, trackingNumber }
}))

export const workflows = [OrderFulfillment, ChargePayment, ShipOrder, SendEmail] as const

export const WorkflowsLive = Layer.mergeAll(
  OrderFulfillmentLive,
  ChargePaymentLive,
  ShipOrderLive,
  SendEmailLive
)
