import type { JsonSchema } from "../../../scripts/generate-schema-types.js";

declare const schema: JsonSchema;

// @ts-expect-error reading a closed construct key must not typecheck — the set is closed by absence
export const read = schema.oneOf;

// @ts-expect-error a literal carrying a closed construct key must not typecheck
export const literal: JsonSchema = { oneOf: [{ type: "string" }] };
