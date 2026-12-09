/**
 * Builds an example value from a JSON Schema, as a starting point for a
 * workflow payload. It follows `$ref`s, takes the first member of a union and
 * fills primitives with placeholder values.
 */
import { Predicate, type Schema } from "effect"

type Json = Schema.Json

const field = (schema: unknown, key: string): unknown => Predicate.isObject(schema) ? (schema as any)[key] : undefined

export const payloadTemplate = (root: Json): Json => {
  if (root === null) return null
  const definitions = { ...(field(root, "$defs") as object), ...(field(root, "definitions") as object) } as Record<
    string,
    unknown
  >

  const build = (schema: unknown, depth: number): Json => {
    if (!Predicate.isObject(schema) || depth > 8) return null
    const ref = field(schema, "$ref")
    if (Predicate.isString(ref)) return build(definitions[ref.slice(ref.lastIndexOf("/") + 1)], depth + 1)
    if ("const" in schema) return schema.const as Json
    if ("default" in schema) return schema.default as Json
    const options = field(schema, "enum")
    if (Array.isArray(options) && options.length > 0) return options[0] as Json
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      const members = field(schema, key)
      if (Array.isArray(members) && members.length > 0) return build(members[0], depth + 1)
    }
    const type = field(schema, "type")
    switch (Array.isArray(type) ? type[0] : type) {
      case "string":
        return ""
      case "integer":
      case "number":
        return 0
      case "boolean":
        return false
      case "null":
        return null
      case "array": {
        const items = field(schema, "items")
        return items === undefined ? [] : [build(items, depth + 1)]
      }
      case "object": {
        const properties = field(schema, "properties")
        if (!Predicate.isObject(properties)) return {}
        return Object.fromEntries(
          Object.entries(properties).map(([key, value]) => [key, build(value, depth + 1)])
        )
      }
      default:
        return null
    }
  }

  return build(root, 0)
}
