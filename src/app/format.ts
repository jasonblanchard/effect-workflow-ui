/** Formatting for times, durations and ids. Pure: the caller passes `now`. */

export const duration = (millis: number): string => {
  if (millis < 0) millis = 0
  if (millis < 1000) return `${Math.round(millis)}ms`
  const seconds = millis / 1000
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${Math.floor(seconds % 60)}s`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export const ago = (at: number, now: number): string => {
  const millis = now - at
  if (millis < 5000) return "just now"
  if (millis < 60_000) return `${Math.floor(millis / 1000)}s ago`
  return `${duration(millis).split(" ")[0]} ago`
}

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hour12: false
})
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false
})

export const time = (at: number): string => timeFormat.format(at)
export const dateTime = (at: number): string => dateFormat.format(at)

export const shortId = (id: string): string => id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id

export const json = (value: unknown): string => JSON.stringify(value, null, 2) ?? "null"
