import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { buildServer } from "../src/index.js";
import { ROUTE_SCOPES } from "../src/auth.js";
import { Store } from "@latent/store";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SPEC_PATH = join(ROOT, "openapi/latent.openapi.json");
const ROOT_PACKAGE = join(ROOT, "package.json");
const SERVER_PACKAGE = join(ROOT, "apps/server/package.json");

interface Operation {
  operationId?: string;
  responses?: Record<
    string,
    {
      content?: Record<
        string,
        { schema?: { properties?: Record<string, { oneOf?: unknown[] }> } }
      >;
    }
  >;
  "x-latent-scope"?: string;
}

interface Spec {
  info: { version: string };
  openapi: string;
  security?: unknown[];
  components: {
    securitySchemes?: Record<string, unknown>;
    parameters?: Record<string, unknown>;
    schemas?: Record<string, unknown>;
  };
  paths: Record<string, Record<string, Operation>>;
}

function spec(): Spec {
  return JSON.parse(readFileSync(SPEC_PATH, "utf8")) as Spec;
}

function normalizePath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/**
 * Fastify's route tree is the source of truth for "what the server actually
 * serves". Each tree level adds four characters; the path is the concatenation of
 * the segments down to that line.
 */
function actualRoutes(app: ReturnType<typeof buildServer>): string[] {
  const lines = app.printRoutes({ commonPrefix: false }).split("\n");
  const segments: string[] = [];
  const routes: string[] = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    const match = /^([│├└─ ]*)(\S+)(?: \(([^)]*)\))?$/.exec(line);
    if (!match) continue;
    const lead = match[1] ?? "";
    const segment = match[2] ?? "";
    const methods = match[3];
    const depth = Math.max(0, lead.length / 4 - 1);
    segments[depth] = segment;
    segments.length = depth + 1;
    if (!methods) continue;
    const path = normalizePath(segments.slice(0, depth + 1).join(""));
    // The no-build console is HTML and static assets served by the same
    // process. It is a browser entry, not a JSON API operation, so it stays
    // out of the OpenAPI contract while the route tree is the source of truth
    // for every /v1 operation below.
    if (/^\/(?:index\.html|ui(?:\/|$)|assets\/|favicon\.svg$)/.test(path)) continue;
    if (path === "/") continue;
    for (const method of methods.split(",").map((item) => item.trim())) {
      if (method === "" || method === "HEAD") continue;
      routes.push(`${method.toLowerCase()} ${path}`);
    }
  }
  return routes.sort();
}

function specRoutes(document: Spec): string[] {
  const routes: string[] = [];
  const methods = ["get", "post", "put", "patch", "delete"];
  for (const [path, operations] of Object.entries(document.paths)) {
    for (const method of methods) {
      if (method in operations) routes.push(`${method} ${path}`);
    }
  }
  return routes.sort();
}

function localRefs(value: unknown): string[] {
  const refs: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node !== null && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (typeof record.$ref === "string") refs.push(record.$ref);
      for (const item of Object.values(record)) walk(item);
    }
  };
  walk(value);
  return refs;
}

/**
 * Compile one OpenAPI response schema against the document's own components and
 * the canonical `data/schemas` files. The spec's external refs are relative to
 * the document (`../data/schemas/...`); the schemas are registered under that
 * resolved base so a real response can be judged, not only route coverage.
 */
function responseValidator(document: Spec, ref: string) {
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    validateFormats: false,
  });
  const schemaDir = join(ROOT, "data/schemas");
  for (const file of readdirSync(schemaDir)) {
    if (!file.endsWith(".schema.json")) continue;
    const parsed = JSON.parse(
      readFileSync(join(schemaDir, file), "utf8"),
    ) as Record<string, unknown>;
    ajv.addSchema({
      ...parsed,
      $id: `https://latent.dev/data/schemas/${file}`,
    });
  }
  return ajv.compile({
    $id: "https://latent.dev/openapi.json",
    ...document,
    $ref: ref,
  });
}

// The spec's `info.version` is what a client reports as the server's version, so it
// must be the version the packages actually ship. A literal in the spec drifts
// silently the day `package.json` moves, and no route or schema test notices (#153).
test("the spec's info.version is the shipped package version", () => {
  const specVersion = spec().info.version;
  const rootVersion = JSON.parse(readFileSync(ROOT_PACKAGE, "utf8")).version as string;
  const serverVersion = JSON.parse(readFileSync(SERVER_PACKAGE, "utf8")).version as string;
  assert.equal(
    specVersion,
    rootVersion,
    "openapi/latent.openapi.json must carry the root package.json version",
  );
  assert.equal(
    serverVersion,
    rootVersion,
    "apps/server/package.json must carry the root package.json version",
  );
});

test("the OpenAPI 3.1 spec matches the Fastify routes", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const document = spec();
    assert.equal(document.openapi, "3.1.0");
    // #164 landed: the spec and the server must agree that `/v1` needs a bearer
    // token. Before this change the test asserted the opposite, which is what
    // made the contract move with the server instead of staying a target.
    assert.deepEqual(
      document.security,
      [{ bearerAuth: [] }],
      "every route defaults to bearer auth; the public routes opt out with security: []",
    );
    assert.equal(
      document.components.securitySchemes?.bearerAuth &&
        (document.components.securitySchemes.bearerAuth as { scheme?: string }).scheme,
      "bearer",
      "the spec must declare the bearer scheme the server now enforces (#164)",
    );

    assert.deepEqual(specRoutes(document), actualRoutes(app));

    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        assert.ok(operation.operationId, `${method} ${path} needs an operationId`);
        assert.ok(operation.responses?.["200"] ?? operation.responses?.["201"], `${method} ${path} needs a success response`);
        if (path.startsWith("/v1/")) {
          // #164: the spec documents the refusal paths the server can return,
          // and the scope must be the one the server's route table enforces.
          const route = path.replace(/\{([^}]+)\}/g, ":$1");
          const expectedScope = ROUTE_SCOPES[`${method.toUpperCase()} ${route}`];
          assert.ok(expectedScope, `${method} ${path} is served but missing from ROUTE_SCOPES`);
          assert.equal(
            operation["x-latent-scope"],
            expectedScope,
            `${method} ${path} must name the scope the server enforces (#164)`,
          );
          for (const status of ["401", "403", "429"]) {
            assert.ok(
              operation.responses?.[status],
              `${method} ${path} must document ${status} now that the server returns it (#164)`,
            );
          }
        }
      }
    }

    // `brief` is null until a brief is compiled. A spec-only assertion would pass
    // while the server drifts, and a server-only one while the spec lies, so check
    // both halves against the same fresh idea (#134).
    const captured = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "A fragment for the null-brief check." },
    });
    assert.equal(captured.statusCode, 201);
    const fragmentId = (captured.json() as { id: string }).id;
    const developed = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragmentId },
    });
    assert.equal(developed.statusCode, 201);
    const ideaId = (developed.json() as { idea: { id: string } }).idea.id;
    const beforeCompile = await app.inject({
      method: "GET",
      url: `/v1/ideas/${ideaId}`,
    });
    assert.equal(beforeCompile.statusCode, 200);
    assert.equal(
      (beforeCompile.json() as { brief: unknown }).brief,
      null,
      "the server returns null for an idea whose brief has not been compiled",
    );
    const briefProperty =
      document.paths["/v1/ideas/{id}"]?.get?.responses?.["200"]?.content?.[
        "application/json"
      ]?.schema?.properties?.brief;
    assert.ok(
      briefProperty?.oneOf,
      "the spec must declare the null branch of `brief`, not a bare object ref",
    );
    assert.ok(
      briefProperty.oneOf.some(
        (branch) => (branch as { type?: string }).type === "null",
      ),
      "the spec's `brief` must allow null, matching the server before compile",
    );

    const refs = localRefs(document);
    for (const ref of refs) {
      if (ref.startsWith("#/components/parameters/")) {
        const name = ref.slice("#/components/parameters/".length);
        assert.ok(
          document.components.parameters?.[name],
          `unresolved parameter ref: ${ref}`,
        );
      }
      if (ref.startsWith("../data/schemas/")) {
        const path = join(dirname(SPEC_PATH), ref);
        assert.ok(existsSync(path), `missing schema ref: ${ref}`);
      }
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("the /verify 200 body validates against the response schema", async () => {
  const document = spec();
  const operation =
    document.paths["/v1/ideas/{id}/claims/{claimId}/verify"]?.post;
  const schema = operation?.responses?.["200"]?.content?.["application/json"]
    ?.schema as unknown as { $ref?: string } | undefined;
  assert.ok(schema?.$ref, "the /verify 200 must reference a response schema");
  const validate = responseValidator(document, schema.$ref);

  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const captured = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "soil biosensor for arsenic" },
    });
    assert.equal(captured.statusCode, 201);
    const snippet = (captured.json() as { id: string }).id;
    const developed = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: snippet, vertical: "igem" },
    });
    assert.equal(developed.statusCode, 201);
    const ideaId = (developed.json() as { idea: { id: string } }).idea.id;

    const held = store.listClaims(ideaId, "local")[0]!;
    const claim = { ...held, confidence_basis: "B" as const };
    store.putClaims(ideaId, [claim], "local");

    const attached = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/claims/${claim.id}/sources`,
      payload: { kind: "web", url: "https://example.org/readout", span: claim.text },
    });
    assert.equal(attached.statusCode, 200, attached.body);

    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/claims/${claim.id}/verify`,
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(
      validate(res.json()),
      true,
      JSON.stringify(validate.errors),
    );
  } finally {
    await app.close();
    store.close();
  }
});

// #345: every workspace package must ship the root version. `packages/client`
// was created after the last release and shipped `0.2.0-alpha.0` until this
// card; a matrix test names the stale package instead of leaving it to a bump.
test("every workspace package carries the root package version", () => {
  const rootVersion = JSON.parse(readFileSync(ROOT_PACKAGE, "utf8")).version as string;
  const stale: string[] = [];
  for (const group of ["apps", "packages"]) {
    const dir = join(ROOT, group);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = join(dir, entry.name, "package.json");
      if (!existsSync(manifest)) continue;
      const version = JSON.parse(readFileSync(manifest, "utf8")).version as string;
      if (version !== rootVersion) stale.push(`${group}/${entry.name}: ${version}`);
    }
  }
  assert.deepEqual(stale, [], `stale package versions, root is ${rootVersion}`);
});
