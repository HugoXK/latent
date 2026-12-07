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
    for (const section of brief.sections || []) {
      const lines = String(section.text)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const bulleted = lines.length > 0 && lines.every((line) => line.startsWith("- "));
      article.append(
        el("section", {}, el("h3", { text: section.title }),
          bulleted
            ? el("ul", {}, ...lines.map((line) => el("li", { text: line.slice(2) })))
            : el("p", { text: lines.join(" ") }),
        ),
      );
    }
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
    if (brief.collision_check) {
      article.append(
        el("section", {}, el("h3", { text: "Novelty and collisions" }),
          el("p", { class: "collision-note", text: `${brief.collision_check.status} — ${brief.collision_check.note}` }),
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
          title: validator.detail || "",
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

  function renderQuestion(box, question, blocking, actions = {}) {
    const { answer = () => {}, stageNote = () => {} } = actions;
    clear(box);
    if (!question) {
      box.append(
        el("p", { class: "kicker", text: "next question" }),
        el("p", { class: "question-done", text: "No question is blocking. Decide the gates, then compile the brief." }),
      );
      return;
    }
    const kind = question.kind || (question.freeText ? "text" : "single");
    box.append(
      el("p", { class: "kicker", text: blocking.length ? `blocking · ${blocking.join(", ")}` : "next question" }),
      el("p", { class: "question-prompt", text: question.prompt }),
    );

    if (kind === "text") {
      const input = el("input", { type: "text", "aria-label": question.prompt, placeholder: "your answer" });
      const submit = el("button", {
        type: "button",
        text: "Record",
        onclick: () => {
          const value = input.value.trim();
          if (!value) return input.focus();
          answer(question.variable, value, submit);
        },
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") submit.click();
      });
      box.append(el("div", { class: "answer-text" }, input, submit));
      return;
    }

    if (kind === "boolean") {
      const options = el("div", { class: "options" });
      for (const entry of [
        { label: "Yes", value: true },
        { label: "No", value: false },
      ]) {
        options.append(el("button", {
          type: "button",
          class: "option",
          text: entry.label,
          onclick: () => answer(question.variable, entry.value),
        }));
      }
      box.append(options);
      return;
    }

    if (kind === "number") {
      const input = el("input", { type: "number", "aria-label": question.prompt, placeholder: "a number" });
      // Mirror the server bounds so the browser refuses an out-of-range value
      // before the round trip; the server still validates it.
      if (question.min !== undefined) input.min = String(question.min);
      if (question.max !== undefined) input.max = String(question.max);
      const submit = el("button", {
        type: "button",
        text: "Record",
        onclick: () => {
          const raw = input.value.trim();
          if (!raw) return input.focus();
          const value = Number(raw);
          if (!Number.isFinite(value)) {
            stageNote("Answer must be a number.", { error: true });
            return input.focus();
          }
          if (question.min !== undefined && value < question.min) {
            stageNote(`Answer must be at least ${question.min}.`, { error: true });
            return input.focus();
          }
          if (question.max !== undefined && value > question.max) {
            stageNote(`Answer must be at most ${question.max}.`, { error: true });
            return input.focus();
          }
          answer(question.variable, value, submit);
        },
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") submit.click();
      });
      box.append(el("div", { class: "answer-text" }, input, submit));
      return;
    }

    if (kind === "multi") {
      const chosen = new Set();
      const options = el("div", { class: "options" });
      for (const option of question.options || []) {
        const button = el("button", {
          type: "button",
          class: "option",
          text: option.label,
          "aria-pressed": "false",
        });
        button.addEventListener("click", () => {
          if (chosen.has(option.value)) chosen.delete(option.value);
          else chosen.add(option.value);
          button.setAttribute("aria-pressed", String(chosen.has(option.value)));
        });
        options.append(button);
      }
      const submit = el("button", {
        type: "button",
        class: "option",
        text: "Record answer",
        onclick: () => {
          if (chosen.size === 0) return inputFallback.focus();
          answer(question.variable, [...chosen], submit);
        },
      });
      const inputFallback = el("input", { type: "text", "aria-label": "Other answer", placeholder: "other" });
      box.append(options, el("div", { class: "answer-text" }, inputFallback, submit));
      return;
    }

    const options = el("div", { class: "options" });
    for (const option of question.options || []) {
      options.append(el("button", {
        type: "button",
        class: "option",
        text: option.label,
        onclick: () => answer(question.variable, option.value),
      }));
    }
    box.append(options);
    if (question.allowOther !== false) {
      const input = el("input", { type: "text", "aria-label": "Other answer", placeholder: "other" });
      const submit = el("button", {
        type: "button",
        text: "Record",
        onclick: () => {
          const value = input.value.trim();
          if (!value) return input.focus();
          answer(question.variable, value, submit);
        },
      });
      box.append(el("div", { class: "answer-text" }, input, submit));
    }
  }

  /* ------------------------------------------------------------------ audit */

  // #360: the audit view is a read surface. Transitions are shown as the event
  // log records them (type and time), and a claim's span hash is the one the
  // server derived at read time; an absent value is an em dash, never the words
  // `undefined` or `null`.
  function renderAudit(audit, box) {
    clear(box);
    const transitions = Array.isArray(audit?.transitions) ? audit.transitions : [];
    const claims = Array.isArray(audit?.claims) ? audit.claims : [];
    box.append(
      el("p", {
        class: "kicker",
        text: `audit · ${transitions.length} transitions · ${claims.length} claims`,
      }),
    );

    const transitionList = el("ol", { class: "audit-transitions" });
    for (const transition of transitions) {
      transitionList.append(
        el("li", { class: "audit-transition" },
          field("type", transition?.type),
          field("at", transition?.at),
        ),
      );
    }
    box.append(
      el("h3", { text: "Transitions" }),
      transitions.length
        ? transitionList
        : el("p", { class: "hint", text: "No transition recorded." }),
    );

    const claimList = el("ul", { class: "audit-claims" });
    for (const claim of claims) {
      const sources = Array.isArray(claim?.sources) ? claim.sources : [];
      claimList.append(
        el("li", { class: "audit-claim" },
          el("p", { class: "claim-field" },
            el("span", { class: "claim-label", text: "claim" }),
            el("span", { text: claim?.id ?? DASH }),
          ),
          field("status", claim?.status),
          field("verifier", claim?.verifier),
          field("verified at", claim?.verified_at),
          ...sources.map((source) => field("span sha256", source?.span_sha256)),
        ),
      );
    }
    box.append(
      el("h3", { text: "Claims" }),
      claims.length
        ? claimList
        : el("p", { class: "hint", text: "No claim recorded." }),
    );
  }

  return { el, clear, safeUrl, num, renderLedger, renderBrief, renderQuestion, renderAudit };
}

/**
 * #360: the console reads an idea's audit trail once and keeps it while no
 * write lands. A write from the console (`decideGate`, an assumption decision,
 * a constraint answer) appends an event, so `refresh()` calls `invalidate()`
 * and the next `renderAuditTab` re-reads instead of re-rendering the stale
 * trail — the bug was that the tab was keyed on the idea id alone, so the row
 * just written never appeared until a reload.
 *
 * This lives in the renderer module rather than in `app.js` so `node --test`
 * can prove the invalidation without a DOM.
 */
/* --------------------------------------------------------------- staleness */

/**
 * #503: a compiled brief records the idea version and the decisions that
 * existed when it was compiled. A later assumption decision bumps the idea
 * version; a later gate decision or claim verification does not, so compare the
 * timestamps too. Presentation only: the stored brief is never rewritten.
 */
export function briefStaleness({ idea, brief, gates = [], claims = [] }) {
  if (!brief) return null;
  if (idea && idea.version > brief.idea_version) {
    return {
      kind: "version",
      detail: `The idea is now version ${idea.version}; the brief was compiled from version ${brief.idea_version}.`,
    };
  }
  const compiled = Date.parse(brief.compiled_at ?? "");
  if (Number.isNaN(compiled)) return null;
  const later = (value) => {
    const at = Date.parse(value ?? "");
    return Number.isFinite(at) && at > compiled;
  };
  if (gates.some((gate) => later(gate.decided_at))) {
    return { kind: "gate", detail: "A gate was decided after this brief was compiled." };
  }
  if (claims.some((claim) => later(claim.verified_at))) {
    return { kind: "claim", detail: "A claim was re-verified after this brief was compiled." };
  }
  return null;
}

export function createAuditCache() {
  let entry = null;
  return {
    invalidate() {
      entry = null;
    },
    async read(ideaId, load, onPending) {
      if (!entry || entry.idea_id !== ideaId) {
        if (onPending) onPending(ideaId);
        entry = await load(ideaId);
      }
      return entry;
    },
  };
}
