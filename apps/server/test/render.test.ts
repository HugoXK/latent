import test from "node:test";
import assert from "node:assert/strict";
// The console's renderers are plain ESM so this test can call them with a fake
// document. No jsdom, no bundler: the page imports the same module.
import { createRenderers } from "../public/lib/render.js";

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
      addEventListener() {},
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
