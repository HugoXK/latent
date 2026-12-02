import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The subset of JSON Schema this generator reads. The set is closed: `oneOf`,
 * `anyOf`, `allOf`, `if` and `then` are **deliberately absent** from this type
 * (`#259`). Reading one of them is a `TS2339`, and writing one into a literal is
 * a `TS2353` — the same five keys `UNSUPPORTED_CONSTRUCTS` rejects at runtime,
 * so a reader of the type and a reader of the enforcement point see one list.
 * Do not add them back as `?: unknown` (that deletes the only signal) or as
 * `?: never` (the read side goes silent, and the `@ts-expect-error` pin in
 * `packages/core/test/schema-types-closed-set.test-d.ts` becomes an unused
 * directive). Extending the generator means adding the construct to this type
 * and to `UNSUPPORTED_CONSTRUCTS` together.
 */
export type JsonSchema = {
  $id?: string;
  title?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
};

/** The constructs `tsType` refuses to render, in the order it checks them. */
export const UNSUPPORTED_CONSTRUCTS = ["oneOf", "anyOf", "allOf", "if", "then"] as const;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCHEMA_DIR = join(ROOT, "data/schemas");
const OUT = join(ROOT, "packages/core/src/generated/schemas.ts");

function pascal(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function key(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function union(parts: string[]): string {
  return parts.length === 1 ? (parts[0] as string) : parts.join(" | ");
}

function arrayOf(item: string): string {
  return item.includes("|") || item.includes(" ") ? `(${item})[]` : `${item}[]`;
}

interface Context {
  defs: Map<string, string>;
  refs: Map<string, string>;
}

function primitive(
  type: string,
  schema: JsonSchema,
  ctx: Context,
  depth: number,
): string {
  switch (type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return arrayOf(tsType(schema.items ?? {}, ctx, depth));
    case "object":
      if (schema.properties) return objectLiteral(schema, ctx, depth);
      return "Record<string, unknown>";
    default:
      return "unknown";
  }
}

function tsType(schema: JsonSchema, ctx: Context, depth = 0): string {
  const unsupported = UNSUPPORTED_CONSTRUCTS.find((word) =>
    Object.prototype.hasOwnProperty.call(schema, word),
  );
  if (unsupported) {
    throw new Error(
      `unsupported schema construct: ${unsupported}; extend scripts/generate-schema-types.ts`,
    );
  }
  if (schema.$ref !== undefined) {
    if (schema.$ref.startsWith("#/$defs/")) {
      const name = schema.$ref.slice("#/$defs/".length);
      const local = ctx.defs.get(name);
      if (local === undefined) {
        throw new Error(
          `unresolved $ref ${JSON.stringify(schema.$ref)}: no \`$defs.${name}\` in this schema; fix the reference (or extend scripts/generate-schema-types.ts if the construct is genuinely unsupported)`,
        );
      }
      return local;
    }
    const referenced = ctx.refs.get(schema.$ref);
    if (referenced === undefined) {
      throw new Error(
        `unresolved $ref ${JSON.stringify(schema.$ref)}: no schema in data/schemas declares that \`$id\`; fix the reference (or extend scripts/generate-schema-types.ts if the construct is genuinely unsupported)`,
      );
    }
    return referenced;
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum !== undefined) {
    return union(schema.enum.map((value) => JSON.stringify(value)));
  }
  const types = Array.isArray(schema.type)
    ? schema.type
    : schema.type !== undefined
      ? [schema.type]
      : [];
  if (types.includes("null")) {
    const rest = types.filter((type) => type !== "null");
    if (rest.length === 0) return "null";
    return `${union(rest.map((type) => primitive(type, schema, ctx, depth)))} | null`;
  }
  if (types.length > 1) {
    return union(types.map((type) => primitive(type, schema, ctx, depth)));
  }
  const only = types[0];
  if (only === undefined) {
    if (schema.properties) return objectLiteral(schema, ctx, depth);
    return "unknown";
  }
  return primitive(only, schema, ctx, depth);
}

function objectLiteral(
  schema: JsonSchema,
  ctx: Context,
  depth: number,
): string {
  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);
  const pad = "  ".repeat(depth + 1);
  const close = "  ".repeat(depth);
  const lines = Object.entries(properties).map(([name, property]) => {
    const optional = required.has(name) ? "" : "?";
    return `${pad}${key(name)}${optional}: ${tsType(property, ctx, depth + 1)};`;
  });
  if (lines.length === 0) return "Record<string, unknown>";
  return `{\n${lines.join("\n")}\n${close}}`;
}

function declaration(name: string, schema: JsonSchema, ctx: Context): string {
  if (schema.type === "object" && schema.properties) {
    return `export interface ${name} ${objectLiteral(schema, ctx, 0)}`;
  }
  return `export type ${name} = ${tsType(schema, ctx)};`;
}

function generate(dir: string = SCHEMA_DIR): string {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".schema.json"))
    .sort();
  const schemas = files.map((file) => {
    const schema = JSON.parse(
      readFileSync(join(dir, file), "utf8"),
    ) as JsonSchema;
    const title = schema.title;
    if (!title) throw new Error(`${file}: missing title`);
    return { file, schema, title };
  });

  const refs = new Map<string, string>();
  for (const { schema, title } of schemas) {
    if (schema.$id) refs.set(schema.$id, title);
  }

  const chunks: string[] = [
    "// Generated from data/schemas by scripts/generate-schema-types.ts.",
    "// Do not edit by hand. Run `pnpm schema:types`.",
    "",
  ];

  for (const { schema, title } of schemas) {
    const defs = new Map<string, string>();
    for (const name of Object.keys(schema.$defs ?? {}).sort()) {
      defs.set(name, `${title}${pascal(name)}`);
    }
    const ctx: Context = { defs, refs };
    chunks.push(declaration(title, schema, ctx));
    for (const [name, defSchema] of Object.entries(schema.$defs ?? {}).sort(
      ([a], [b]) => a.localeCompare(b),
    )) {
      chunks.push(declaration(defs.get(name) as string, defSchema, ctx));
    }
    chunks.push("");
  }

  return `${chunks.join("\n").trimEnd()}\n`;
}

/** Pure: render the generated file in memory (used by the drift test). */
export function renderSchemaTypes(dir: string = SCHEMA_DIR): string {
  return generate(dir);
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

// Rendering reads data/schemas, so only do it when this file is the entry point:
// an importer (the drift test) calls renderSchemaTypes() itself.
if (invokedDirectly && process.argv.includes("--check")) {
  const output = renderSchemaTypes();
  let existing = "";
  try {
    existing = readFileSync(OUT, "utf8");
  } catch {
    existing = "";
  }
  if (existing !== output) {
    const expected = output.split("\n");
    const actual = existing.split("\n");
    const at = expected.findIndex((line, index) => line !== actual[index]);
    console.error(
      `generated schema types are stale at line ${at + 1}: expected ${JSON.stringify(
        expected[at] ?? "<eof>",
      )}, found ${JSON.stringify(actual[at] ?? "<eof>")}`,
    );
    console.error("run `pnpm schema:types` and commit the result");
    process.exit(1);
  }
  console.log("generated schema types are up to date");
} else if (invokedDirectly) {
  const output = renderSchemaTypes();
  mkdirSync(join(ROOT, "packages/core/src/generated"), { recursive: true });
  writeFileSync(OUT, output);
  console.log(`wrote ${OUT.replace(`${ROOT}/`, "")}`);
}
