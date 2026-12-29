import test from "node:test";
import assert from "node:assert/strict";
// The console's renderers are plain ESM so this test can call them with a fake
// document. No jsdom, no bundler: the page imports the same module.
import { briefStaleness, createAuditCache, createRenderers } from "../public/lib/render.js";

/* -------------------------------------------------------------- fake document */

function makeDoc() {
  const node = (tag: string): any => {
    const n: any = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: "",
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as any[],
      textContent: "",
      append(...kids: any[]) {
        n.children.push(...kids.flat());
      },
      replaceChildren() {
        n.children.length = 0;
        n.textContent = "";
      },
      setAttribute(key: string, value: string) {
        n.attrs[key] = value;
      },
      focus() {
        n.focused = true;
      },
      listeners: {} as Record<string, ((event?: any) => void)[]>,
      addEventListener(type: string, handler: (event?: any) => void) {
        (n.listeners[type] ??= []).push(handler);
      },
    };
    return n;
  };
  const mounts: Record<string, any> = {
    "#tab-ledger": node("section"),
    "#ledger-counts": node("p"),
  };
  const doc: any = {
    createElement: (tag: string) => node(tag),
    createTextNode: (text: string) => ({ nodeType: 3, tagName: "#text", children: [], textContent: text }),
    querySelector: (selector: string) => mounts[selector] ?? null,
  };
  return { doc, mounts };
}

function text(value: any): string {
  if (value === null || value === undefined) return "";
  if (value.nodeType === 3) return String(value.textContent);
  return `${value.textContent ?? ""}${value.children.map(text).join("")}`;
}

function walk(value: any, out: any[] = []): any[] {
  out.push(value);
  for (const child of value.children ?? []) if (child.nodeType === 1) walk(child, out);
  return out;
}

function findByTag(root: any, tag: string): any[] {
  return walk(root).filter((n) => n.nodeType === 1 && n.tagName === tag.toUpperCase());
}

// Compare a linked href exactly instead of matching a URL with a regular
// expression: a regex over the page text can match anywhere, so it would accept
// `https://evil.example/https://example.org/mercury-sensor`. Set equality says
// the page linked that one URL and no other.
function linkedHrefs(root: any): string[] {
  return [...new Set(findByTag(root, "a").map((node) => String(node.attrs.href)))];
}

// The evidence block also shows the url itself as the link text.
function linkedTexts(root: any, href: string): string[] {
  return findByTag(root, "a")
    .filter((node) => node.attrs.href === href)
    .map((node) => text(node));
}

const claim = (over: Record<string, unknown> = {}) => ({
  id: "clm_01234567",
  text: "The soil biosensor detects 0.5 µg/L mercury.",
  status: "verified",
  confidence: 0.82,
  confidence_basis: "A",
  sources: [
    {
      kind: "paper",
      url: "https://example.org/mercury-sensor",
      title: "A field sensor for mercury",
      span: "Results, p. 4: 0.5 µg/L",
      snapshot_hash: "sha256:9f2c",
      accessed_at: "2026-01-02T00:00:00Z",
    },
  ],
  contradictions: [],
  verified_at: "2026-01-03T10:00:00Z",
  verifier: "deterministic-span-v1",
  ...over,
});

function render(claims: any[], brief: any = null) {
  const { doc, mounts } = makeDoc();
  const ui = createRenderers(doc);
  ui.renderLedger(claims, brief);
  return { ui, box: mounts["#tab-ledger"], counts: mounts["#ledger-counts"] };
}

/* ------------------------------------------------------------------- evidence */

test("B1: a claim shows its source url, title, span and snapshot_hash", () => {
  const { box } = render([claim()]);
  const shown = text(box);
  assert.deepEqual(linkedHrefs(box), ["https://example.org/mercury-sensor"]);
  assert.deepEqual(linkedTexts(box, "https://example.org/mercury-sensor"), [
    "A field sensor for mercury",
    "https://example.org/mercury-sensor",
  ]);
  assert.match(shown, /A field sensor for mercury/);
  assert.match(shown, /Results, p\. 4: 0\.5 µg\/L/);
  assert.match(shown, /sha256:9f2c/);
});

test("B1: missing evidence renders an em dash and never the words undefined or null", () => {
  const bare = claim({
    sources: [{ kind: "web", url: "https://example.org/bare", accessed_at: "2026-01-02T00:00:00Z" }],
    verified_at: null,
    verifier: null,
  });
  const { box } = render([bare]);
  const shown = text(box);
  assert.match(shown, /—/);
  assert.doesNotMatch(shown, /undefined|null/);
});

test("B2: verified_at and verifier are shown verbatim", () => {
  const { box } = render([claim()]);
  const shown = text(box);
  assert.match(shown, /2026-01-03T10:00:00Z/);
  assert.match(shown, /deterministic-span-v1/);
});

test("B3: contradictions are listed one by one, not counted", () => {
  const { box } = render([
    claim({
      status: "contradicted",
      sources: [],
      contradictions: [
        {
          kind: "web",
          url: "https://example.org/counter",
          title: "A later replication",
          span: "Table 2: no signal at 0.5 µg/L",
          snapshot_hash: "sha256:7070",
          accessed_at: "2026-01-04T00:00:00Z",
        },
      ],
    }),
  ]);
  const shown = text(box);
  assert.deepEqual(linkedHrefs(box), ["https://example.org/counter"]);
  assert.match(shown, /Table 2: no signal/);
  assert.doesNotMatch(shown, /1 contradiction\(s\) recorded/);
});

test("B4: the five statuses stay distinct and each carries a visible label", () => {
  const statuses = ["verified", "inferred", "unsupported", "unknown", "contradicted"];
  const { box } = render(statuses.map((status) => claim({ status })));
  const marks = walk(box).filter((n) => n.nodeType === 1 && n.className === "claim-status");
  assert.equal(marks.length, 5);
  assert.deepEqual(
    marks.map((n) => n.dataset.status),
    statuses,
  );
  for (const [index, mark] of marks.entries()) assert.equal(text(mark), statuses[index]);
});

test("B5: evidence sits in a collapsed details element with a summary", () => {
  const { box } = render([claim()]);
  const details = findByTag(box, "details");
  assert.equal(details.length, 1);
  assert.ok(!("open" in details[0].attrs), "details must start collapsed");
  const summaries = findByTag(details[0], "summary");
  assert.equal(summaries.length, 1);
  assert.match(text(summaries[0]), /evidence/i);
});

/* ------------------------------------------------------------------- counts */

test("C1: the ledger counts claims and unknowns", () => {
  const { counts } = render([claim(), claim({ id: "clm_89abcdef" })], {
    unknowns: ["cost per unit", "field lifetime"],
  });
  assert.equal(text(counts), "2 claims · 2 unknowns");
});

test("C2: a null brief reads 0 unknowns and says the brief is not compiled", () => {
  const { box, counts } = render([claim()], null);
  assert.equal(text(counts), "1 claim · 0 unknowns");
  assert.match(text(box), /brief (is )?not compiled|no brief/i);
  assert.doesNotMatch(text(box), /undefined/);
});

test("C3: no claims keeps the existing hint and still counts", () => {
  const { box, counts } = render([], { unknowns: ["one"] });
  assert.match(text(box), /No claim recorded/);
  assert.equal(text(counts), "0 claims · 1 unknown");
});

/* ------------------------------------------------------------------- safety */

test("E1: claim text is rendered as text, never as markup", () => {
  const { box } = render([
    claim({ text: "<img src=x onerror=alert(1)><script>alert(1)</script>" }),
  ]);
  assert.match(text(box), /<img src=x onerror=alert\(1\)><script>alert\(1\)<\/script>/);
  assert.equal(findByTag(box, "img").length, 0);
  assert.equal(findByTag(box, "script").length, 0);
});

test("E2: unsafe url schemes are not linked and say link blocked", () => {
  const { box } = render([
    claim({
      sources: [
        { kind: "web", url: "javascript:alert(1)", accessed_at: "2026-01-02T00:00:00Z" },
        { kind: "web", url: "data:text/html,<script>alert(1)</script>", accessed_at: "2026-01-02T00:00:00Z" },
        { kind: "web", url: "vbscript:msgbox", accessed_at: "2026-01-02T00:00:00Z" },
      ],
    }),
  ]);
  assert.equal(findByTag(box, "a").length, 0);
  assert.match(text(box), /link blocked/);
});

test("E4: < and & in span and snapshot_hash stay literal text", () => {
  const { box } = render([
    claim({
      sources: [
        {
          kind: "paper",
          url: "https://example.org/lt",
          title: "t",
          span: "p < 0.05 & n = 3",
          snapshot_hash: "sha256:a&b<c",
          accessed_at: "2026-01-02T00:00:00Z",
        },
      ],
    }),
  ]);
  assert.match(text(box), /p < 0\.05 & n = 3/);
  assert.match(text(box), /sha256:a&b<c/);
});

/* ------------------------------------------------ #389 N3: the question control
   The console used to render the question from `app.js`, so the only test was a
   source-text pin — `if (kind) return;` placed above every branch kept it green
   while the page rendered nothing. `renderQuestion` now sits in this module, and
   these tests click the control it builds: a dead branch renders no clickable
   answer and the recorded call never arrives. */

function click(node: any): void {
  for (const handler of node.listeners?.click ?? []) handler({ key: "" });
}

function questionRun(question: any) {
  const { doc } = makeDoc();
  const renderers = createRenderers(doc);
  const box = doc.createElement("section");
  const calls: [string, unknown][] = [];
  const notes: string[] = [];
  renderers.renderQuestion(box, question, [], {
    answer: (variable: string, value: unknown) => calls.push([variable, value]),
    stageNote: (line: string) => notes.push(line),
  });
  return { box, calls, notes };
}

test("N3: a text question renders an input whose Record posts the typed value", () => {
  const { box, calls } = questionRun({ variable: "candidate.a", prompt: "candidate?", kind: "text" });
  const input = findByTag(box, "input")[0];
  assert.ok(input, "a text question needs an input");
  input.value = "soil biosensor";
  const record = findByTag(box, "button").at(-1);
  click(record);
  assert.deepEqual(calls, [["candidate.a", "soil biosensor"]]);
});

test("N3: a boolean question posts JSON booleans, not the strings", () => {
  const yes = questionRun({ variable: "nogo.pathogen", prompt: "pathogens?", kind: "boolean" });
  const buttons = findByTag(yes.box, "button");
  assert.deepEqual(buttons.map((b) => text(b)), ["Yes", "No"]);
  click(buttons[0]);
  assert.deepEqual(yes.calls, [["nogo.pathogen", true]]);
  const no = questionRun({ variable: "nogo.pathogen", prompt: "pathogens?", kind: "boolean" });
  click(findByTag(no.box, "button")[1]);
  assert.deepEqual(no.calls, [["nogo.pathogen", false]]);
});

test("N3: a number question mirrors the bounds and refuses an out-of-range value", () => {
  const { box, calls, notes } = questionRun({
    variable: "lab.weeks",
    prompt: "weeks?",
    kind: "number",
    min: 2,
    max: 8,
  });
  const input = findByTag(box, "input")[0];
  assert.equal(input.min, "2", "the control carries the server's lower bound");
  assert.equal(input.max, "8", "the control carries the server's upper bound");
  input.value = "12";
  click(findByTag(box, "button").at(-1));
  assert.deepEqual(calls, [], "an out-of-range value must not be posted");
  assert.match(notes.at(-1) ?? "", /at most 8/);
  input.value = "5";
  click(findByTag(box, "button").at(-1));
  assert.deepEqual(calls, [["lab.weeks", 5]]);
});

test("N3: a multi question toggles options and posts the chosen values", () => {
  const { box, calls } = questionRun({
    variable: "lab.readers",
    prompt: "readers?",
    kind: "multi",
    options: [
      { label: "flow", value: "flow" },
      { label: "plate", value: "plate" },
    ],
  });
  const options = findByTag(box, "button").filter((b) => b.className === "option");
  click(options[0]);
  click(options[1]);
  click(options[0]); // toggled back off
  click(findByTag(box, "button").find((b) => text(b) === "Record answer"));
  assert.deepEqual(calls, [["lab.readers", ["plate"]]]);
});

test("N3: a single question posts the option it was clicked for", () => {
  const { box, calls } = questionRun({
    variable: "success.metric",
    prompt: "metric?",
    kind: "single",
    options: [
      { label: "detection limit", value: "detection_limit" },
      { label: "yield", value: "yield" },
    ],
  });
  click(findByTag(box, "button")[0]);
  assert.deepEqual(calls, [["success.metric", "detection_limit"]]);
});

/* --------------------------------------------------------------------- audit */

function renderAuditFixture(overrides: Record<string, unknown> = {}) {
  const { doc } = makeDoc();
  const ui = createRenderers(doc);
  const box = doc.createElement("section");
  ui.renderAudit(
    {
      idea_id: "idea_1",
      transitions: [
        {
          id: "evt_1",
          at: "2026-01-02T00:00:00Z",
          type: "gate.decided",
          data: { reason: "human pass" },
        },
      ],
      claims: [
        {
          id: "clm_1",
          status: "verified",
          verifier: "deterministic-span-v1",
          verified_at: "2026-01-03T10:00:00Z",
          sources: [
            {
              kind: "paper",
              url: "https://example.org/x",
              span_sha256: "abc123",
            },
          ],
        },
      ],
      ...overrides,
    },
    box,
  );
  return { box, ui };
}

test("A1: the audit view shows each transition's type and time and each derived span hash", () => {
  const { box } = renderAuditFixture();
  const shown = text(box);
  assert.match(shown, /gate\.decided/);
  assert.match(shown, /2026-01-02T00:00:00Z/);
  assert.match(shown, /deterministic-span-v1/);
  assert.match(shown, /2026-01-03T10:00:00Z/);
  assert.match(shown, /abc123/);
  // NIT: the payload carries the claim status and the tab must not hide it; the
  // label and the value are adjacent spans, so this cannot pass on "verified at".
  assert.match(shown, /statusverified/);
});

test("A1: a missing audit value renders an em dash, never undefined or null", () => {
  const { box } = renderAuditFixture({
    transitions: [{ type: null, at: null }],
    claims: [
      {
        id: "clm_2",
        verifier: null,
        verified_at: null,
        sources: [{ span_sha256: null }],
      },
    ],
  });
  const shown = text(box);
  assert.match(shown, /—/);
  assert.doesNotMatch(shown, /undefined|null/);
});

test("A2: an invalidated audit cache re-reads the trail instead of serving the cached one", async () => {
  // #360 blocking 2: a decision recorded from the console appends a
  // `gate.decided` event; `refresh()` must drop the cached trail so the tab
  // re-reads it. The cache lives in the renderer module so this runs without a
  // DOM.
  const cache = createAuditCache();
  let fetches = 0;
  const load = async (ideaId: string) => {
    fetches += 1;
    return {
      idea_id: ideaId,
      transitions: Array.from({ length: fetches }, (_, i) => ({ type: `evt.${i + 1}`, at: "2026-01-02T00:00:00Z" })),
      claims: [],
    };
  };

  const first = await cache.read("idea_1", load);
  assert.equal(fetches, 1);
  assert.equal(first.transitions.length, 1);

  // A silent refresh of the same idea, with no write, keeps the cached trail.
  const again = await cache.read("idea_1", load);
  assert.equal(fetches, 1);
  assert.equal(again, first);

  // After a write the cache is invalidated, so the next read sees the new row.
  cache.invalidate();
  const refreshed = await cache.read("idea_1", load);
  assert.equal(fetches, 2);
  assert.equal(refreshed.transitions.length, 2);
  assert.equal(refreshed.transitions[1].type, "evt.2");

  // A different idea is never served the previous idea's trail.
  const other = await cache.read("idea_2", load);
  assert.equal(fetches, 3);
  assert.equal(other.idea_id, "idea_2");
});

test("a brief is stale after a version, gate decision or verification", () => {
  const brief = {
    idea_id: "idea_1",
    idea_version: 7,
    compiled_at: "2026-12-07T00:00:00.000Z",
  };

  assert.equal(briefStaleness({ idea: { version: 7 }, brief }), null);
  assert.equal(briefStaleness({ idea: { version: 8 }, brief })?.kind, "version");

  assert.equal(
    briefStaleness({
      idea: { version: 7 },
      brief,
      gates: [{ decided_at: "2026-12-07T00:00:01.000Z" }],
    })?.kind,
    "gate",
  );
  assert.equal(
    briefStaleness({
      idea: { version: 7 },
      brief,
      claims: [{ verified_at: "2026-12-07T00:00:01.000Z" }],
    })?.kind,
    "claim",
  );

  // A decision made before the compile is part of what it recorded.
  assert.equal(
    briefStaleness({
      idea: { version: 7 },
      brief,
      gates: [{ decided_at: "2026-12-06T23:59:59.000Z" }],
      claims: [{ verified_at: "2026-12-06T23:59:59.000Z" }],
    }),
    null,
  );
  assert.equal(briefStaleness({ idea: { version: 7 }, brief: null }), null);
});

test("a brief section whose lines are bullets renders as a list, not one run-on paragraph", () => {
  const { doc } = makeDoc();
  const ui = createRenderers(doc);
  const box = doc.createElement("div");
  ui.renderBrief(
    {
      one_liner: "one line",
      problem: { text: "problem" },
      approach: { text: "approach" },
      sections: [
        {
          title: "Answers",
          text: "- Which field? — cognitive science\n- Where is the data? — an existing cohort",
        },
        { title: "Note", text: "A paragraph\nthat wraps." },
      ],
      evidence: [],
      risks: [],
      unknowns: [],
      next_steps: [],
    },
    box,
  );
  const answers = findByTag(box, "section").find((section) =>
    text(section).startsWith("Answers"),
  );
  assert.ok(answers, "the Answers section must be present");
  const list = findByTag(answers, "ul")[0];
  assert.ok(list, "bulleted lines must become a list");
  assert.deepEqual(findByTag(list, "li").map(text), [
    "Which field? — cognitive science",
    "Where is the data? — an existing cohort",
  ]);
  const note = findByTag(box, "section").find((section) =>
    text(section).startsWith("Note"),
  );
  assert.ok(note, "the Note section must be present");
  assert.equal(findByTag(note, "ul").length, 0);
  assert.match(text(note), /A paragraph that wraps\./);
});

/* ------------------------------------------------------- evidence entry #665 */

function byName(root: any, name: string): any {
  return walk(root).find((node) => node.nodeType === 1 && node.attrs?.name === name);
}

test("B25: the ledger offers a source form that posts the exact span", async () => {
  const { doc, mounts } = makeDoc();
  const ui = createRenderers(doc);
  const calls: Array<{ claimId: string; body: any }> = [];
  ui.renderLedger([claim({ status: "unsupported", sources: [], verified_at: null, verifier: null })], null, {
    attachSource: async (claimId: string, body: any) => {
      calls.push({ claimId, body });
    },
  });
  const box = mounts["#tab-ledger"];
  const form = findByTag(box, "form")[0];
  assert.ok(form, "a writable ledger must render a source form");
  byName(form, "url").value = " https://example.org/paper ";
  byName(form, "title").value = " A paper ";
  byName(form, "span").value = " The sensor detects 0.5 µg/L. ";
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual(calls, [
    {
      claimId: "clm_01234567",
      body: {
        kind: "paper",
        url: "https://example.org/paper",
        title: "A paper",
        span: "The sensor detects 0.5 µg/L.",
      },
    },
  ]);
});

test("B26: the source form refuses an empty url before any request", async () => {
  const { doc, mounts } = makeDoc();
  const ui = createRenderers(doc);
  let called = false;
  ui.renderLedger([claim({ sources: [] })], null, {
    attachSource: async () => {
      called = true;
    },
  });
  const form = findByTag(mounts["#tab-ledger"], "form")[0];
  byName(form, "url").value = "   ";
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.equal(called, false);
  const status = findByTag(form, "p").at(-1);
  assert.equal(status.dataset.error, "true");
});

test("B27: a read-only ledger renders no form and no re-check button", () => {
  const { box } = render([claim()]);
  assert.equal(findByTag(box, "form").length, 0);
  assert.equal(findByTag(box, "button").length, 0);
});

test("B28: re-check calls the claim's verify route and the outcome is rendered", async () => {
  const { doc, mounts } = makeDoc();
  const ui = createRenderers(doc);
  const checked: string[] = [];
  let outcome: any = null;
  ui.renderLedger([claim()], null, {
    outcome,
    verifyClaim: async (claimId: string) => {
      checked.push(claimId);
      outcome = {
        outcome: "contradicted",
        status: "contradicted",
        claimId: "clm_01234567",
        reason: "the span vetoes the claim",
      };
      ui.renderLedger([claim({ status: "contradicted" })], null, {
        outcome,
        verifyClaim: async () => {},
      });
    },
  });
  const button = findByTag(mounts["#tab-ledger"], "button")[0];
  await button.listeners.click[0]();
  assert.deepEqual(checked, ["clm_01234567"]);
  const banner = walk(mounts["#tab-ledger"]).find((node) =>
    String(node.className ?? "").includes("claim-promotion"),
  );
  assert.ok(banner, "the promotion outcome must be shown");
  assert.equal(banner.dataset.outcome, "contradicted");
  assert.match(text(banner), /contradicted/);
  assert.match(text(banner), /the span vetoes the claim/);
  // #665: the banner must name the claim it is about, by ordinal and text, so a
  // result cannot be read as belonging to another claim or another idea.
  assert.match(text(banner), /1 claim/);
  assert.equal(text(banner).includes("The soil biosensor detects 0.5 µg/L mercury."), true);
});

test("B29: a promotion outcome for another claim is not rendered", () => {
  const { doc, mounts } = makeDoc();
  const ui = createRenderers(doc);
  ui.renderLedger([claim({ id: "clm_other" })], null, {
    outcome: {
      outcome: "contradicted",
      status: "contradicted",
      claimId: "clm_01234567",
      reason: "belongs to a claim that is not in this ledger",
    },
  });
  const banner = walk(mounts["#tab-ledger"]).find((node) =>
    String(node.className ?? "").includes("claim-promotion"),
  );
  assert.equal(banner, undefined, "a stale outcome must not land on another idea");
});
