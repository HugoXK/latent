import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWorkspaceServer } from "../src/workspaces.js";

test("GitHub sessions isolate personal data and enforce team membership on every call", async t => {
  const calls = t.mock.method(globalThis, "fetch", async () => {
    const result = {
      title: "Quiet rooms", one_liner: "Test quieter rooms for students.",
      hypotheses: ["conservative", "ambitious", "cross_domain"].map(variant => ({
        variant, statement: "Evaluate " + variant + " study spaces.", confidence: 0.4, confidence_basis: "C",
      })),
      assumptions: [{ statement: "Students have access.", risk: "high" }],
      claims: [{ text: "Demand remains unknown.", status: "unknown", confidence: 0.2, confidence_basis: "C" }],
      open_questions: [{ question: "What is the outcome?", expected_information_gain: 0.7, variable: "success.metric" }],
    };
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
  });
  const modelEnv = { LATENT_RECONSTRUCTOR:"model", LATENT_MODEL_BASE_URL:"https://example.invalid",
    LATENT_MODEL_API_KEY:"fixture", LATENT_MODEL_NAME:"fixture-model", LATENT_MODEL_SEND_PRIVATE:"true",
    LATENT_MODEL_WORKSPACES:"personal_11" };
  const origin = "http://127.0.0.1:47828";
  const dir = mkdtempSync(join(tmpdir(), "latent-workspaces-"));
  const app = buildWorkspaceServer({ origin, dir, modelEnv, clientId: "test", clientSecret: "test",
    identify: async code => ({ id: Number(code), login: "user"+code }) });
  const headers = { host: new URL(origin).host, origin };
  async function login(id: string) {
    const start = await app.inject({ url: "/auth/github", headers });
    const state = new URL(start.headers.location!).searchParams.get("state");
    const cookie = start.cookies[0]!;
    const callback = { url: "/auth/callback?code="+id+"&state="+state,
      headers: { ...headers, cookie: cookie.name+"="+cookie.value } };
    const res = await app.inject(callback);
    assert.equal(res.statusCode, 302);
    assert.equal((await app.inject(callback)).statusCode, 400);
    const session = res.cookies.find(c => c.name.endsWith("tag"))!;
    const h = { ...headers, cookie: session.name+"="+session.value };
    const me = (await app.inject({ url: "/account", headers: h })).json();
    return (url: string, payload?: Record<string, unknown>, space = me.personal, source = origin, consent = false) =>
      app.inject({ url, method: payload ? "POST" : "GET", payload,
        headers: { ...h, ...(consent ? {"x-model-consent":"yes"} : {}), origin: source, "x-workspace": space, "x-account": id } });
  }
  try {
    assert.equal((await app.inject({url:"/v1/ideas", headers})).statusCode,401);
    const a = await login("11"), b = await login("22"), c = await login("33");
    for (const bad of ["../escape", "personal_11/../../escape", ".", "..", "team_not-a-team"]) {
      assert.equal((await a("/v1/runtime", undefined, bad)).statusCode, 403, bad);
    }
    assert.equal(existsSync(join(dir, "..", "escape.sqlite")), false);
    assert.equal((await a("/v1/runtime")).json().engine.mode,"model");
    assert.equal(existsSync(join(dir, "personal_11.sqlite")), false);
    assert.ok(readdirSync(dir).some(name => /^[0-9a-f]{32}\.sqlite$/.test(name)));
    assert.equal((await b("/v1/runtime")).json().engine.mode,"template");
    const draft = await a("/v1/fragments",{kind:"text",content:"quiet rooms for students",privacy:"private"});
    const input = { fragment_id: draft.json().id, vertical:"research" };
    assert.equal((await a("/v1/ideas", input)).statusCode,403);
    assert.equal(calls.mock.callCount(),0);
    const developed = await a("/v1/ideas",input,undefined,origin,true);
    assert.equal(developed.statusCode,201,developed.body);
    assert.equal(developed.json().idea.title,"Quiet rooms");
    assert.equal(calls.mock.callCount(),1);
    const team = (await a("/account/team", {name:"Studio"})).json().id;
    assert.ok(team);
    assert.equal((await b("/v1/fragments", undefined, team)).statusCode,403);
    assert.equal((await a("/account/invite",{user:"22"},team,"https://example.org")).statusCode,403);
    assert.equal((await a("/account/invite",{user:"22"},team)).statusCode,200);
    assert.equal((await c("/account/accept",{},team)).statusCode,403);
    assert.equal((await b("/account/accept",{},team)).statusCode,200);
    assert.equal((await b("/account/accept",{},team)).statusCode,403);
    assert.equal((await b("/account/invite",{user:"33"},team)).statusCode,403);
    assert.equal((await a("/v1/fragments",{kind:"text",content:"draft",privacy:"private"},team)).statusCode,400);
    const saved = await a("/v1/fragments",{kind:"text",content:"study spaces",privacy:"team"},team);
    assert.equal(saved.statusCode,201,saved.body);
    const url = "/v1/fragments/"+saved.json().id;
    assert.equal((await b(url,undefined,team)).statusCode,200);
    assert.equal((await a(url)).statusCode,404);
    assert.equal((await b(url)).statusCode,404);
    assert.equal((await a("/account/remove",{user:"22"},team)).statusCode,200);
    assert.equal((await b(url,undefined,team)).statusCode,403);
    assert.equal((await a("/account/logout",{})).statusCode,200);
    assert.equal((await a(url,undefined,team)).statusCode,401);
  } finally {
    await app.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
