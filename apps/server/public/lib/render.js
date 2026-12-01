/* Renderers for the console, kept as plain ESM outside the page script so
   `node --test` can call them with a fake document. Nothing here touches
   `window`, `fetch`, storage or timers: the caller injects the document and, for
   the brief actions, the four things a browser can really do (download, print,
   recompile, serialise). `app.js` calls `createRenderers(document)` once, so the
   page behaves exactly as before. */

const DASH = "—";

export function createRenderers(doc = globalThis.document) {
  function el(tag, attrs = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "value") node.value = value;
      else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2), value);
      } else if (value === true) node.setAttribute(key, "");
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child.nodeType ? child : doc.createTextNode(String(child)));
    }
    return node;
  }

  function clear(node) {
    node.replaceChildren();
    return node;
  }

  function safeUrl(value) {
    try {
      const url = new URL(String(value));
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
      return null;
    }
  }

  const num = (value, digits = 2) =>
    typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : DASH;

  // A missing field is shown as an em dash: the page must never print `undefined`
  // or `null` where a source was supposed to be.
  function field(label, value) {
    const text = value === null || value === undefined || value === "" ? DASH : String(value);
    return el("p", { class: "claim-field" },
      el("span", { class: "claim-label", text: label }),
      el("span", { text }),
    );
  }

  // A scheme we refuse is called out; a relative or plain-text url keeps the old
  // `kind · url` wording, because it was never offered as a link.
  function blockedLabel(source) {
    const raw = String(source.url ?? DASH);
    return /^[a-z][a-z0-9+.-]*:/i.test(raw)
      ? el("span", { class: "claim-link-blocked", text: `link blocked · ${raw}` })
      : el("span", { text: `${source.kind} · ${raw}` });
  }

  function sourceBlock(source) {
    const href = safeUrl(source.url);
    return el("div", { class: "claim-source" },
      el("p", { class: "claim-source-head" },
        href
          ? el("a", { href, target: "_blank", rel: "noreferrer noopener", text: String(source.url) })
          : blockedLabel(source),
      ),
      field("title", source.title),
      field("span", source.span),
      field("snapshot", source.snapshot_hash),
      field("kind", source.kind),
      field("accessed", source.accessed_at),
    );
  }

  // The row keeps the quick links the page always had; the evidence block below
  // is where every recorded field is spelled out.
  function sourcesSummary(claim) {
    const sources = Array.isArray(claim.sources) ? claim.sources : [];
    const box = el("div", { class: "claim-sources" });
    for (const source of sources) {
      const href = safeUrl(source.url);
      if (href) {
        box.append(el("a", {
          href,
          target: "_blank",
          rel: "noreferrer noopener",
          text: source.title || source.kind,
        }));
      } else {
        box.append(el("span", { text: `${source.kind} · ${source.url}` }));
      }
    }
    if (sources.length === 0) box.append(el("span", { text: "no source" }));
    return box;
  }

  function evidence(claim) {
    const sources = Array.isArray(claim.sources) ? claim.sources : [];
    const contradictions = Array.isArray(claim.contradictions) ? claim.contradictions : [];
    const block = el("details", { class: "claim-evidence" }, el("summary", { text: "Evidence" }));
    block.append(
      el("div", { class: "claim-verified" },
        field("verified at", claim.verified_at),
        field("verifier", claim.verifier),
      ),
      sources.length
        ? el("div", { class: "claim-source-list" }, ...sources.map(sourceBlock))
        : el("p", { class: "hint", text: "No source recorded for this claim." }),
    );
    if (contradictions.length) {
      block.append(
        el("p", { class: "claim-contradictions-title", text: `${contradictions.length} contradiction(s)` }),
        el("div", { class: "claim-source-list" }, ...contradictions.map(sourceBlock)),
      );
    }
    return block;
  }

  /* ---------------------------------------------------------------- ledger */

  function renderLedger(claims, brief = null) {
    const box = clear(doc.querySelector("#tab-ledger"));
    const unknowns = Array.isArray(brief?.unknowns) ? brief.unknowns : [];
    const counts = doc.querySelector("#ledger-counts");
    if (counts) {
      const n = claims.length === 1 ? "claim" : "claims";
      const m = unknowns.length === 1 ? "unknown" : "unknowns";
      counts.textContent = `${claims.length} ${n} · ${unknowns.length} ${m}`;
    }
    if (!claims.length) {
      box.append(el("p", { class: "hint", text: "No claim recorded. A claim without a source would be a guess; it is shown in the margin instead." }));
      box.append(unknownsSection(unknowns, brief));
      return;
    }
    for (const claim of claims) {
      box.append(
        el("div", { class: "claim" },
          el("span", { class: "claim-status", dataset: { status: claim.status }, text: claim.status }),
          el("div", {},
            el("p", { text: claim.text }),
            sourcesSummary(claim),
            evidence(claim),
          ),
          el("span", { class: "claim-conf" }, num(claim.confidence), el("small", { text: ` ${claim.confidence_basis || ""}` })),
        ),
      );
    }
    box.append(unknownsSection(unknowns, brief));
  }

  function unknownsSection(unknowns, brief) {
    const section = el("section", { class: "claim-unknowns" }, el("h3", { class: "kicker", text: "Unknowns" }));
    if (!brief) {
      section.append(el("p", { class: "hint", text: "The brief is not compiled yet, so its unknowns are not computed." }));
      return section;
    }
    if (!unknowns.length) {
      section.append(el("p", { class: "hint", text: "The compiled brief records no unknown." }));
      return section;
    }
    section.append(el("ul", {}, ...unknowns.map((item) => el("li", { text: item }))));
    return section;
  }

  /* ----------------------------------------------------------------- brief */

  function renderBrief(brief, box, actions = {}) {
    const article = el("div", { class: "brief" });
    article.append(el("p", { class: "brief-one-liner", text: brief.one_liner }));
    article.append(
      el("section", {}, el("h3", { text: "Problem" }), el("p", { text: brief.problem.text })),
      el("section", {}, el("h3", { text: "Approach" }), el("p", { text: brief.approach.text })),
    );
    if (brief.evidence.length) {
      article.append(
        el("section", {}, el("h3", { text: "Evidence" }),
          el("ul", {}, ...brief.evidence.map((item) => el("li", { text: item }))),
        ),
      );
    }
    if (brief.risks.length) {
      const table = el("table", { class: "brief-table" });
      table.append(el("thead", {}, el("tr", {},
        el("th", { text: "risk" }),
        el("th", { text: "trigger" }),
        el("th", { text: "fallback" }),
      )));
      const body = el("tbody");
      for (const risk of brief.risks) {
        body.append(el("tr", {},
          el("td", { text: risk.risk }),
          el("td", { text: risk.trigger }),
          el("td", { text: risk.fallback }),
        ));
      }
      table.append(body);
      article.append(el("section", {}, el("h3", { text: "Risks" }), table));
    }
    if (brief.unknowns.length) {
      article.append(
        el("section", {}, el("h3", { text: "Unknowns" }),
          el("ul", {}, ...brief.unknowns.map((item) => el("li", { text: item }))),
        ),
      );
    }
    if (brief.next_steps.length) {
      article.append(
        el("section", {}, el("h3", { text: "Next steps" }),
          el("ul", {}, ...brief.next_steps.map((item) => el("li", { text: item }))),
        ),
      );
    }
    if (brief.validators?.length) {
      const validators = el("div", { class: "validators" });
      for (const validator of brief.validators) {
        validators.append(el("span", {
          class: "validator",
          dataset: { status: validator.status },
          text: `${validator.name} ${validator.status}`,
        }));
      }
      article.append(el("section", {}, el("h3", { text: "Validators" }), validators));
    }

    const markdown = actions.markdown ? actions.markdown(brief) : "";
    const buttons = el("div", { class: "brief-actions" });
    if (actions.download) {
      buttons.append(
        el("button", { type: "button", class: "primary", text: "Markdown", onclick: () => actions.download(`${actions.slug(brief.one_liner)}.md`, markdown, "text/markdown") }),
        el("button", { type: "button", text: "JSON", onclick: () => actions.download(`${actions.slug(brief.one_liner)}.json`, JSON.stringify(brief, null, 2), "application/json") }),
      );
    }
    if (actions.print) buttons.append(el("button", { type: "button", text: "Print", onclick: () => actions.print() }));
    if (actions.recompile) buttons.append(el("button", { type: "button", text: "Recompile", onclick: () => actions.recompile() }));
    article.append(buttons);
    box.append(article);
  }

  return { el, clear, safeUrl, num, renderLedger, renderBrief };
}
