import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "../src/index.js";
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
  const app = buildServer({ store });
  try {
    const document = spec();
    assert.equal(document.openapi, "3.1.0");
    // The server has no authentication hook yet (#164). While that is true the
    // spec must not claim one: the day auth lands this test fails and forces the
    // contract to move with the server instead of staying a target document.
    assert.equal(
      document.security,
      undefined,
      "the server authenticates nothing, so the spec must not declare a global security requirement (#164)",
    );
    assert.equal(
      document.components.securitySchemes,
      undefined,
      "the server authenticates nothing, so the spec must not declare a security scheme (#164)",
    );

    assert.deepEqual(specRoutes(document), actualRoutes(app));

    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        assert.ok(operation.operationId, `${method} ${path} needs an operationId`);
        assert.ok(operation.responses?.["200"] ?? operation.responses?.["201"], `${method} ${path} needs a success response`);
        if (path.startsWith("/v1/")) {
          // Same rule per operation (#164): document only what the server does.
          assert.equal(
            operation.responses?.["401"],
            undefined,
            `${method} ${path} must not document 401 until the server can return it (#164)`,
          );
          // #201/#203: the only routes that return 403 are the ones where a
          // model principal asks for a human decision — accepting a suggestion,
          // or parking/killing an idea. The refusal is enforced in core, not
          // advertised ahead of the code. 401 stays forbidden until the server
          // authenticates anyone (#164).
          if (operation.responses?.["403"] !== undefined) {
            const humanOnly =
              path.startsWith("/v1/suggestions/") ||
              ["/park", "/kill", "/revive"].some((suffix) =>
                path.endsWith(`{id}${suffix}`),
              );
            assert.ok(
              humanOnly,
              `${method} ${path} documents 403, which only the human-decision routes return`,
            );
          }
          assert.equal(
            operation["x-latent-scope"],
            undefined,
            `${method} ${path} must not name a scope until the server enforces one (#164)`,
          );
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
