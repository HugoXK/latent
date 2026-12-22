import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import Fastify, { type FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { reconstructorFromEnv } from "@latent/adapters";
import { Store } from "@latent/store";
import { buildServer, registerConsole } from "./index.js";

interface Identity { id: number; login: string }
interface Options {
  origin: string;
  dir: string;
  clientId: string;
  clientSecret: string;
  modelEnv?: NodeJS.ProcessEnv;
  identify?: (code: string, verifier: string) => Promise<Identity>;
  // Keyed tag for stored browser/session handles. When unset, a random
  // per-process value is used and sessions end when the process restarts.
  pepper?: string;
}

const random = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const lifetime = 12 * 3600;

async function github(opts: Options, code: string, verifier: string): Promise<Identity> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { accept: "application/json" },
    body: new URLSearchParams({ client_id: opts.clientId, client_secret: opts.clientSecret,
      code, code_verifier: verifier, redirect_uri: opts.origin + "/auth/callback" }),
  });
  const token = await response.json() as { access_token?: string };
  if (!response.ok || !token.access_token) throw new Error("Exchange failed");
  const profile = await fetch("https://api.github.com/user", {
    headers: { authorization: "Bearer " + token.access_token, "user-agent": "Latent" },
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!profile.ok) throw new Error("Identity unavailable");
  return await profile.json() as Identity;
}

// Only the gateway listens. Each workspace gets a separate store, search index,
// service and audit stream. Internal API credentials never reach the browser.
function openSpace(dir: string, ownerId: string, file: string, env: NodeJS.ProcessEnv = {}) {
  const enabled = env.LATENT_RECONSTRUCTOR === "model" &&
    env.LATENT_MODEL_WORKSPACES?.split(",").some(id => id.trim() === ownerId) &&
    (!ownerId.startsWith("personal_") || env.LATENT_MODEL_SEND_PRIVATE === "true");
  const model = !!enabled;
  const root = resolve(dir);
  const dbPath = resolve(root, file + ".sqlite");
  if (!dbPath.startsWith(root + sep)) throw new Error("Invalid workspace file");
  const store = new Store(dbPath);
  const app = buildServer({ store,
    ...(model ? {
      modelProvider: "model", modelName: env.LATENT_MODEL_NAME ?? null,
      modelReplay: env.LATENT_MODEL_REPLAY === "1",
      reconstructor: reconstructorFromEnv(env, {
        meter: store, budget: store,
        events: { appendEvent: (type, subject, data, at) =>
          store.appendEvent(type, subject, ownerId, data, at) },
      }),
    } : {}),
    auth: { token: random(), ownerId },
    principal: { kind: "human", id: ownerId, ownerId } });
  const keys = new Map<string, string>();
  return {
    active: 0, app, liveModel: model && env.LATENT_MODEL_REPLAY !== "1",
    key(user: string) {
      const id = "github_" + user;
      let key = keys.get(id);
      if (!key) {
        key = random();
        store.putPrincipal({ id, kind: "human", ownerId, scopes: ["*"] });
        store.rotateToken({ principalId: id, token: key });
        keys.set(id, key);
      }
      return key;
    },
    async close() { await app.close(); store.close(); },
  };
}

export function buildWorkspaceServer(opts: Options) {
  const { origin, dir } = opts;
  const url = new URL(origin);
  const tls = url.protocol === "https:";
  if (!opts.clientId.trim() || !opts.clientSecret.trim() || url.origin !== origin ||
      (!tls && !(url.protocol === "http:" && ["localhost","127.0.0.1"].includes(url.hostname)))) {
    throw new Error("Configure GitHub credentials and an HTTPS origin (HTTP only on loopback)");
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "accounts.sqlite"));
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, login TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user TEXT REFERENCES users, expires INTEGER);
    CREATE TABLE IF NOT EXISTS flows(state TEXT PRIMARY KEY, browser TEXT, verifier TEXT, expires INTEGER);
    CREATE TABLE IF NOT EXISTS teams(id TEXT PRIMARY KEY, name TEXT, owner TEXT REFERENCES users);
    CREATE TABLE IF NOT EXISTS members(team TEXT REFERENCES teams, user TEXT REFERENCES users,
      pending INTEGER NOT NULL, PRIMARY KEY(team,user));
    CREATE TABLE IF NOT EXISTS workspace_files(owner TEXT PRIMARY KEY, file TEXT NOT NULL);
  `);
  const spaces = new Map<string, ReturnType<typeof openSpace>>();
  const app = Fastify({ logger: false, requestTimeout: 10000 });
  app.register(rateLimit, { max: 180, timeWindow: 60000 });
  app.addHook("onClose", async () => {
    await Promise.all([...spaces.values()].map(space => space.close()));
    db.close();
  });
  app.addHook("onRequest", async (req, reply) => {
    reply.header("cache-control","no-store").header("referrer-policy","no-referrer");
    if (req.headers.host !== url.host) return reply.code(421).send();
    if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin !== origin)
      return reply.code(403).send();
  });
  registerConsole(app);
  app.get("/healthz", async () => ({ status: "ok" }));
  const pepper = opts.pepper ?? random();
  const tagged = (value: string) => createHmac("sha256", pepper).update(value).digest("base64url");
  const prefix = tls ? "__Host-latent-" : "latent-";
  const headerFor = (name: string, value: string, age: number) =>
    `${prefix}${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${tls ? "; Secure" : ""}`;
  const read = (req: FastifyRequest, name: string) =>
    req.headers.cookie?.split(/; */).find(v => v.startsWith(prefix+name+"="))?.split("=")[1] ?? "";
  function workspaceFile(owner: string) {
    const row = db.prepare("SELECT file FROM workspace_files WHERE owner=?").get(owner) as
      | { file: string }
      | undefined;
    if (row) return row.file;
    db.prepare("INSERT OR IGNORE INTO workspace_files VALUES(?,?)")
      .run(owner, randomBytes(16).toString("hex"));
    return (db.prepare("SELECT file FROM workspace_files WHERE owner=?").get(owner) as
      { file: string }).file;
  }
  app.get("/auth/github", async (_req, reply) => {
    const state = random(), binding = random(), proof = random();
    db.prepare("DELETE FROM flows WHERE expires<=?").run(Date.now());
    db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
    db.prepare("INSERT INTO flows VALUES(?,?,?,?)").run(state,tagged(binding),proof,Date.now()+600000);
    const params = new URLSearchParams({ client_id: opts.clientId, state,
      redirect_uri: origin+"/auth/callback", code_challenge: digest(proof), code_challenge_method:"S256" });
    return reply.header("set-cookie",headerFor("bnd",binding,600))
      .redirect("https://github.com/login/oauth/authorize?"+params);
  });
  app.get("/auth/callback", async (req,reply) => {
    const { state, code } = req.query as Record<string,unknown>;
    if (typeof state !== "string" || typeof code !== "string") return reply.code(400).send("Sign-in cancelled. Return to /ui");
    const flow = db.prepare("DELETE FROM flows WHERE state=? AND browser=? AND expires>? RETURNING verifier")
      .get(state,tagged(read(req,"bnd")),Date.now());
    if (!flow) return reply.code(400).send("Sign-in expired. Return to /ui");
    try {
      const {id, login} = await (opts.identify ?? github.bind(null, opts))(code,String(flow.verifier));
      if (!Number.isSafeInteger(id) || id <= 0 || !/^[a-z0-9-]+$/i.test(login)) throw new Error();
      const handle = random();
      db.prepare("INSERT INTO users VALUES(?,?) ON CONFLICT(id) DO UPDATE SET login=excluded.login").run(String(id),login);
      db.prepare("DELETE FROM sessions WHERE hash=?").run(tagged(read(req,"tag")));
      db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(tagged(handle),String(id),Date.now()+lifetime*1000);
      return reply.header("set-cookie",[headerFor("bnd","",0),headerFor("tag",handle,lifetime)]).redirect("/ui");
    } catch {
      return reply.code(502).send("GitHub sign-in failed. Return to /ui");
    }
  });

  function account(req: FastifyRequest) {
    return db.prepare("SELECT id,login FROM users JOIN sessions ON users.id=sessions.user WHERE hash=? AND expires>?")
      .get(tagged(read(req,"tag")),Date.now()) as {id:string;login:string}|undefined;
  }
  app.get("/account", async req => {
    const user = account(req);
    if (!user) return { github: true };
    const teams = db.prepare(`SELECT id,name,owner,COALESCE(pending,0) AS pending FROM teams
      LEFT JOIN members ON team=id AND user=? WHERE owner=? OR user=?`).all(user.id,user.id,user.id);
    return { ...user, personal: "personal_"+user.id, teams: teams.map(team => ({
      ...team, members: team.owner === user.id ? db.prepare(
        "SELECT user,login,pending FROM members JOIN users ON user=id WHERE team=?").all(team.id!) : [],
    })) };
  });
  function role(user: string, space: string) {
    if (space === "personal_"+user) return "personal";
    if (db.prepare("SELECT 1 FROM teams WHERE id=? AND owner=?").get(space,user)) return "owner";
    if (db.prepare("SELECT 1 FROM members WHERE team=? AND user=? AND pending=0").get(space,user)) return "member";
    return null;
  }
  app.post("/account/:action", async (req,reply) => {
    const user = account(req)?.id;
    if (!user) return reply.code(401).send();
    const {action} = req.params as {action:string};
    const space = req.headers["x-workspace"];
    if (req.headers["x-account"] !== user || typeof space !== "string") return reply.code(403).send();
    const body = (req.body ?? {}) as Record<string,unknown>;
    if (action === "logout") {
      db.prepare("DELETE FROM sessions WHERE hash=?").run(tagged(read(req,"tag")));
      reply.header("set-cookie",headerFor("tag","",0));
    } else if (action === "team") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 60) return reply.code(400).send();
      const id = "team_"+randomUUID();
      db.prepare("INSERT INTO teams VALUES(?,?,?)").run(id,name,user);
      return { id };
    } else if (action === "accept") {
      if (!db.prepare("UPDATE members SET pending=0 WHERE team=? AND user=? AND pending=1").run(space,user).changes)
        return reply.code(403).send();
    } else {
      if (role(user,space) !== "owner") return reply.code(403).send();
      const target = body.user;
      if (typeof target !== "string" || target === user || !/^\d+$/.test(target)) return reply.code(400).send();
      if (action === "invite") {
        if (!db.prepare("INSERT OR IGNORE INTO members SELECT ?,id,1 FROM users WHERE id=?").run(space,target).changes)
          return reply.code(409).send();
      } else if (action === "remove") {
        db.prepare("DELETE FROM members WHERE team=? AND user=?").run(space,target);
      } else return reply.code(404).send();
    }
    return { ok:true };
  });
  app.route({ method:["GET","POST"], url:"/v1/*", async handler(req,reply) {
    const user = account(req)?.id;
    if (!user) return reply.code(401).send();
    const id = req.headers["x-workspace"];
    if (req.headers["x-account"] !== user || typeof id !== "string" || !role(user,id))
      return reply.code(403).send();
    const path = req.url.split("?")[0]!;
    if (!/^\/v1\/[a-zA-Z0-9_/-]+$/.test(path) || path.startsWith("/v1/jobs")) return reply.code(404).send();
    // Visibility belongs to the workspace. A team fragment must never claim
    // to be private, even when submitted outside the console.
    if (req.method === "POST" && path.replace(/\/$/, "") === "/v1/fragments") {
      const privacy = id === "personal_"+user ? "private" : "team";
      if ((req.body as { privacy?: string } | null)?.privacy !== privacy)
        return reply.code(400).send({error:{message:"Visibility must match the workspace"}});
    }
    let space = spaces.get(id);
    if (!space) {
      if (spaces.size >= 16) {
        const idle = [...spaces].find(([,s]) => !s.active);
        if (!idle) return reply.code(503).send();
        spaces.delete(idle[0]);
        void idle[1].close();
      }
      space = openSpace(dir,id,workspaceFile(id),opts.modelEnv);
      spaces.set(id,space);
    }
    if (space.liveModel && req.method === "POST" && path === "/v1/ideas" &&
        req.headers["x-model-consent"] !== "yes") {
      return reply.code(403).send({error:{message:"Confirm model use before submitting this idea."}});
    }
    space.active++;
    try {
      const result = await space.app.inject({ method: req.method as "GET"|"POST", url:req.url,
        headers: { authorization:"Bearer "+space.key(user), ...(req.body === undefined ? {} : {"content-type":"application/json"}) },
        payload: JSON.stringify(req.body) });
      return reply.code(result.statusCode).type(String(result.headers["content-type"] ?? "application/json")).send(result.rawPayload);
    } finally { space.active--; }
  }});
  return app;
}

export async function startWorkspaces() {
  const env = process.env;
  if (env.LATENT_JOB_RUNNER === "1") throw new Error("Workspaces do not run background jobs");
  if (env.LATENT_RECONSTRUCTOR === "model" && (!env.LATENT_MODEL_WORKSPACES?.trim() ||
      (env.LATENT_MODEL_REPLAY !== "1" &&
       (!env.LATENT_MODEL_BASE_URL || !env.LATENT_MODEL_API_KEY || !env.LATENT_MODEL_NAME)))) {
    throw new Error("Configure the model provider and LATENT_MODEL_WORKSPACES before enabling model mode");
  }
  const host = env.LATENT_HOST ?? "127.0.0.1";
  const port = Number(env.LATENT_PORT ?? 4310);
  const origin = env.LATENT_ORIGIN ?? `http://127.0.0.1:${port}`;
  if (!["localhost","127.0.0.1","::1"].includes(host) && !origin.startsWith("https://"))
    throw new Error("Set LATENT_ORIGIN to the public HTTPS origin");
  const app = buildWorkspaceServer({ origin, modelEnv: env, dir: env.LATENT_WORKSPACE_DIR ?? "data/runtime/workspaces",
    pepper: env.LATENT_WORKSPACE_PEPPER,
    clientId: env.LATENT_GITHUB_CLIENT_ID ?? "", clientSecret: env.LATENT_GITHUB_CLIENT_SECRET ?? "" });
  await app.listen({host,port});
  console.error("Latent workspaces listening at " + origin);
  for (const signal of ["SIGINT","SIGTERM"] as const) process.once(signal, () => void app.close());
}
