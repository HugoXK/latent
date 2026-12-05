import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

/**
 * The schemas are canonical. Runtime validation happens at the store boundary
 * so a hand-written TypeScript type cannot drift silently from the contract.
 *
 * A packaged build cannot read `data/schemas/` from the repository: inside an
 * installed tarball that path is `node_modules/../data/schemas`, which does not
 * exist. `pnpm build` therefore copies the schema files next to the compiled
 * module (`dist/schemas/`), and this loader prefers that copy, falling back to
 * the repository layout so an unbuilt checkout keeps working.
 */
const REPO_SCHEMA_DIR = fileURLToPath(
  new URL("../../../data/schemas/", import.meta.url),
);
const PACKAGED_SCHEMA_DIR = fileURLToPath(new URL("./schemas/", import.meta.url));

const SCHEMA_DIR = existsSync(join(PACKAGED_SCHEMA_DIR, "fragment.schema.json"))
  ? PACKAGED_SCHEMA_DIR
  : REPO_SCHEMA_DIR;

function load(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(SCHEMA_DIR, name), "utf8")) as Record<
    string,
    unknown
  >;
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);

const SCHEMA_FILES = {
  fragment: "fragment.schema.json",
  constraint: "constraint-state.schema.json",
  claim: "claim.schema.json",
  idea: "idea.schema.json",
  gate: "gate.schema.json",
  brief: "brief.schema.json",
  spec: "spec.schema.json",
  edge: "edge.schema.json",
  replayCase: "replay-case.schema.json",
  reconstructOutput: "reconstruct-output.schema.json",
  outcome: "outcome.schema.json",
} as const;

// Register every schema first so a cross-schema `$ref` (replay-case refers to
// constraint-state and fragment by `$id`) resolves when each validator compiles.
for (const file of Object.values(SCHEMA_FILES)) {
  ajv.addSchema(load(file));
}

function getValidator(file: string): ValidateFunction {
  const id = `https://latent.dev/schemas/${file}`;
  const validator = ajv.getSchema(id);
  if (!validator) throw new Error(`schema not found: ${id}`);
  return validator;
}

const validators = {
  fragment: getValidator(SCHEMA_FILES.fragment),
  constraint: getValidator(SCHEMA_FILES.constraint),
  claim: getValidator(SCHEMA_FILES.claim),
  idea: getValidator(SCHEMA_FILES.idea),
  gate: getValidator(SCHEMA_FILES.gate),
  brief: getValidator(SCHEMA_FILES.brief),
  spec: getValidator(SCHEMA_FILES.spec),
  edge: getValidator(SCHEMA_FILES.edge),
  replayCase: getValidator(SCHEMA_FILES.replayCase),
  reconstructOutput: getValidator(SCHEMA_FILES.reconstructOutput),
  outcome: getValidator(SCHEMA_FILES.outcome),
} satisfies Record<string, ValidateFunction>;

export type SchemaName = keyof typeof validators;

export class SchemaValidationError extends Error {
  readonly schema: SchemaName;
  readonly errors: ErrorObject[];

  constructor(schema: SchemaName, errors: ErrorObject[] | null | undefined) {
    const detail = (errors ?? [])
      .map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`)
      .join("; ");
    super(`${schema} failed schema validation: ${detail}`);
    this.name = "SchemaValidationError";
    this.schema = schema;
    this.errors = errors ?? [];
  }
}

export function assertValid(schema: SchemaName, value: unknown): void {
  const validate = validators[schema];
  if (!validate(value)) {
    throw new SchemaValidationError(schema, validate.errors);
  }
}

export function isValid(schema: SchemaName, value: unknown): boolean {
  return validators[schema](value) as boolean;
}

/**
 * The raw Ajv errors for a value, and `[]` when it validates. A caller that
 * needs to project one rule out of the schema (the ledger does) maps
 * `schemaPath` rather than growing a second implementation of the rule.
 */
export function schemaErrors(schema: SchemaName, value: unknown): ErrorObject[] {
  const validate = validators[schema];
  return validate(value) ? [] : (validate.errors ?? []);
}
