const $ = (selector, root = document) => root.querySelector(selector);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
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
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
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

/* ------------------------------------------------------------------ state */

const STORE = { token: "latent.token" };

const state = {
  fragments: [],
  ideas: [],
  frames: [],
  selection: null,
  data: null,
  brief: null,
  tab: "ledger",
  loadSeq: 0,
};

function getToken() {
  return sessionStorage.getItem(STORE.token) || localStorage.getItem(STORE.token) || "";
}

function putToken(token, remember) {
  sessionStorage.setItem(STORE.token, token);
  if (remember) localStorage.setItem(STORE.token, token);
  else localStorage.removeItem(STORE.token);
}

const statusNode = $("#stage-status");
const captureNote = $("#capture-note");

function note(node, text, { error = false } = {}) {
  clear(node);
  node.dataset.error = error ? "true" : "false";
  if (text) node.textContent = text;
}

function stageNote(text, options) {
  note(statusNode, text, options);
}

/* ------------------------------------------------------------------ network */

class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

async function api(path, options = {}) {
  // Every call is meant for this origin. Resolving against it and refusing a
  // cross-origin result means a stored id can never turn a request into a
  // navigation to another host, even if the id is shaped like an absolute URL.
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin) {
    throw new ApiError("Refusing a cross-origin request.", 0);
  }
  const headers = { accept: "application/json" };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store",
  });
  if (response.status === 401) {
    setAccessOpen(true);
    throw new ApiError("This server needs a bearer token.", 401);
  }
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && payload.error
        ? payload.error.message || payload.error.code || `Request failed (${response.status})`
        : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, payload);
  }
  return payload;
}

/* ------------------------------------------------------------------ format */

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const stampFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const num = (value, digits = 2) =>
  typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "—";
const pct = (value) => (typeof value === "number" ? `${(value * 100).toFixed(0)}%` : "—");

function date(value) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : dateFmt.format(parsed);
}

function stamp(value) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : stampFmt.format(parsed);
}

function summarize(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return value.map((item) => summarize(item)).join(", ");
  return Object.entries(value)
    .map(([key, item]) => `${key} ${typeof item === "object" ? "…" : String(item)}`)
    .join(" · ");
}

/* ----------------------------------------------------------------- access */

const access = $("#access");
const accessToggle = $("#access-toggle");

function setAccessOpen(open) {
  access.hidden = !open;
  accessToggle.setAttribute("aria-expanded", String(open));
  if (open) setTimeout(() => $("#token").focus(), 30);
}

accessToggle.addEventListener("click", () => setAccessOpen(access.hidden));

$("#token-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const token = $("#token").value.trim();
  if (!token) return;
  putToken(token, $("#token-remember").checked);
  $("#token").value = "";
  setAccessOpen(false);
  stageNote("Token stored for this tab.");
  loadSheet();
  if (state.selection) loadIdea(state.selection.id, { silent: true });
});

$("#token-clear").addEventListener("click", () => {
  sessionStorage.removeItem(STORE.token);
  localStorage.removeItem(STORE.token);
  stageNote("Token cleared from this browser.");
});

/* ----------------------------------------------------------------- capture */

$("#capture-toggle").addEventListener("click", () => {
  const open = $("#capture").hidden;
  $("#capture").hidden = !open;
  $("#capture-toggle").setAttribute("aria-expanded", String(open));
  if (open) setTimeout(() => $("#fragment-text").focus(), 30);
});

function openCapture(text = "") {
  $("#capture").hidden = false;
  $("#capture-toggle").setAttribute("aria-expanded", "true");
  $("#fragment-text").value = text;
  $("#capture").scrollIntoView({ block: "nearest" });
  setTimeout(() => $("#fragment-text").focus(), 30);
}

for (const button of document.querySelectorAll(".example")) {
  button.addEventListener("click", () => openCapture(button.dataset.example));
}

async function developFragment(fragment, button) {
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "Developing…";
  note(captureNote, "Reading the fragment and writing the assumptions…");
  try {
    const body = { fragment_id: fragment.id };
    const bsl = $("#bsl").value;
    if (bsl) body.bsl = Number(bsl);
    const result = await api("/v1/ideas", { method: "POST", body });
    note(captureNote, `Developed ${result.idea.title}.`);
    await loadSheet();
    await loadIdea(result.idea.id);
    $("#capture").hidden = true;
    $("#capture-toggle").setAttribute("aria-expanded", "false");
    $("#fragment-text").value = "";
  } catch (error) {
    if (error.status === 422 && error.payload?.error?.code === "BIOSAFETY_REFUSED") {
      const detail = error.payload.error.details || {};
      note(
        captureNote,
        `Refused by the biosafety gate: ${detail.category || "unspecified"} at BSL ${detail.bsl ?? "?"}. The fragment is kept; nothing was developed.`,
        { error: true },
      );
    } else {
      note(captureNote, error.message, { error: true });
    }
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

$("#capture-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("#fragment-text").value.trim();
  if (!text) {
    note(captureNote, "A fragment can be short, but it cannot be empty.", { error: true });
    $("#fragment-text").focus();
    return;
  }
  const button = $("#develop");
  button.disabled = true;
  try {
    const fragment = await api("/v1/fragments", {
      method: "POST",
      body: { content: text, kind: "text", privacy: $("#privacy").value },
    });
    await developFragment(fragment, button);
  } catch (error) {
    note(captureNote, error.message, { error: true });
  } finally {
    button.disabled = false;
  }
});

$("#fragment-text").addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    $("#capture-form").requestSubmit();
  }
});

/* ------------------------------------------------------------------ sheet */

async function loadSheet() {
  try {
    const [ideas, fragments] = await Promise.all([
      api("/v1/ideas?limit=100"),
      api("/v1/fragments?limit=100"),
    ]);
    state.ideas = ideas.items || [];
    state.fragments = fragments.items || [];
    const referenced = new Set(
      state.ideas.flatMap((idea) => idea.fragment_ids || []),
    );
    state.frames = [
      ...state.ideas.map((idea) => ({ kind: "idea", id: idea.id, item: idea })),
      ...state.fragments
        .filter((fragment) => !referenced.has(fragment.id))
        .map((fragment) => ({ kind: "fragment", id: fragment.id, item: fragment })),
    ];
    renderFrames();
    $("#sheet-empty").hidden = state.frames.length > 0;
    if (state.frames.length === 0) {
      $("#stage-empty").hidden = false;
      $("#idea").hidden = true;
      $("#fragment-view").hidden = true;
    }
  } catch (error) {
    stageNote(error.message, { error: true });
  }
}

function frameCode(id) {
  const index = state.frames.findIndex((frame) => frame.id === id);
  return index >= 0 ? `F${String(index + 1).padStart(2, "0")}` : "F—";
}

function renderFrames() {
  const box = clear($("#frames"));
  for (const [index, frame] of state.frames.entries()) {
    const selected = state.selection?.id === frame.id;
    const code = `F${String(index + 1).padStart(2, "0")}`;
    const text =
      frame.kind === "idea" ? frame.item.title : frame.item.content;
    const foot =
      frame.kind === "idea"
        ? `${frame.item.status} · v${frame.item.version}`
        : `fragment · ${date(frame.item.captured_at)}`;
    const button = el(
      "button",
      {
        type: "button",
        class: "frame",
        "aria-current": selected ? "true" : "false",
        "aria-label": `${code} ${frame.kind}: ${text}`,
      },
      el("span", { class: "frame-head" },
        el("span", { text: code }),
        el("span", { text: frame.kind }),
      ),
      el("span", { class: "frame-text", text }),
      el("span", { class: "frame-foot", text: foot }),
    );
    button.addEventListener("click", () => {
      if (frame.kind === "idea") loadIdea(frame.id);
      else selectFragment(frame.id);
    });
    box.append(el("li", {}, button));
  }
}

/* ------------------------------------------------------------------ stage */

function showStage(which) {
  $("#stage-empty").hidden = which !== "empty";
  $("#idea").hidden = which !== "idea";
  $("#fragment-view").hidden = which !== "fragment";
}

function setSelection(kind, id) {
  state.selection = { kind, id };
  const hash = kind === "idea" ? `#idea=${id}` : `#fragment=${id}`;
  history.replaceState(null, "", hash);
  renderFrames();
}

async function selectFragment(id) {
  const fragment = state.fragments.find((item) => item.id === id);
  if (!fragment) return;
  setSelection("fragment", id);
  showStage("fragment");
  $("#fragment-code").textContent = frameCode(id);
  $("#fragment-text-view").textContent = fragment.content;
  const meta = clear($("#fragment-meta"));
  for (const [label, value] of [
    ["captured", stamp(fragment.captured_at)],
    ["kind", fragment.kind],
    ["privacy", fragment.privacy],
    ["source", fragment.source],
  ]) {
    meta.append(el("div", {}, el("dt", { text: label }), el("dd", { text: value })));
  }
  const button = $("#develop-fragment");
  button.disabled = false;
  button.onclick = () => developFragment(fragment, button);
  note($("#fragment-note"), "");
  $("#stage").focus({ preventScroll: true });
}

async function loadIdea(id, { silent = false } = {}) {
  const seq = ++state.loadSeq;
  if (!silent) stageNote("Reading the frame…");
  try {
    const data = await api(`/v1/ideas/${id}`);
    if (seq !== state.loadSeq) return;
    state.data = data;
    state.brief = data.brief || null;
    setSelection("idea", id);
    showStage("idea");
    renderIdea();
    if (!silent) stageNote(`${frameCode(id)} · ${data.idea.status} · ${data.claims.length} claims · ${data.gates.length} gates`);
  } catch (error) {
    if (seq !== state.loadSeq) return;
    stageNote(error.message, { error: true });
  }
}

function renderIdea() {
  const { idea, claims, gates, constraint, blocking, next_question } = state.data;
  $("#frame-code").textContent = `${frameCode(idea.id)} · ${idea.status} · v${idea.version}`;
  $("#idea-title").textContent = idea.title || "Untitled idea";
  $("#idea-one-liner").textContent = idea.one_liner || "";

  const meta = clear($("#idea-meta"));
  for (const [label, value] of [
    ["vertical", idea.vertical || "—"],
    ["hypotheses", String(idea.hypotheses.length)],
    ["assumptions", `${idea.assumptions.filter((a) => a.status === "unconfirmed").length} open`],
    ["updated", date(idea.updated_at)],
  ]) {
    meta.append(el("span", {}, `${label} `, el("strong", { text: value })));
  }

  const list = clear($("#hypotheses"));
  if (idea.hypotheses.length === 0) {
    list.append(el("li", { class: "hint", text: "No reconstruction was produced. This is an empty result, not a hidden one." }));
  }
  for (const hypothesis of idea.hypotheses) {
    list.append(
      el("li", { class: "hypothesis" },
        el("span", { class: "variant", text: hypothesis.variant.replace("_", " ") }),
        el("p", { text: hypothesis.statement }),
        el("span", { class: "conf" }, num(hypothesis.confidence), el("small", { text: "confidence" })),
        el("span", { class: "bar" }, el("span", { style: `width:${Math.round((hypothesis.confidence || 0) * 100)}%` })),
      ),
    );
  }

  renderAssumptions(idea, constraint);
  renderQuestion(next_question, blocking || [], constraint);
  renderLedger(claims);
  renderGates(gates);
  renderBriefTab();
}

function renderAssumptions(idea, constraint) {
  const box = clear($("#assumptions"));
  const groups = [
    ["unconfirmed", "assumed"],
    ["confirmed", "confirmed"],
    ["refuted", "refuted"],
  ];
  let shown = 0;
  for (const [status, label] of groups) {
    const items = idea.assumptions.filter((assumption) => assumption.status === status);
    if (items.length === 0) continue;
    shown += items.length;
    box.append(el("h3", { class: "kicker", text: label }));
    for (const assumption of items) {
      const actions = el("div", { class: "assumption-actions" });
      if (assumption.status !== "confirmed") {
        actions.append(el("button", {
          type: "button",
          text: "confirm",
          onclick: () => decideAssumption(assumption.id, "confirmed"),
        }));
      }
      if (assumption.status !== "refuted") {
        actions.append(el("button", {
          type: "button",
          text: "refute",
          onclick: () => decideAssumption(assumption.id, "refuted"),
        }));
      }
      box.append(
        el("div", { class: "assumption", dataset: { status: assumption.status } },
          el("span", { class: "dot", "aria-hidden": "true" }),
          el("div", {},
            el("p", { text: assumption.statement }),
            el("div", { class: "assumption-meta" },
              el("span", { text: status === "unconfirmed" ? "assumed" : status }),
              el("span", { class: "risk", dataset: { risk: assumption.risk }, text: `${assumption.risk} risk` }),
              assumption.decided_by ? el("span", { text: `by ${assumption.decided_by}` }) : null,
            ),
            actions,
          ),
        ),
      );
    }
  }
  if (shown === 0) {
    box.append(el("p", { class: "hint", text: "No assumptions recorded." }));
  }

  const variables = Object.entries(constraint?.variables || {});
  if (variables.length) {
    box.append(el("h3", { class: "kicker", text: "recorded constraints" }));
    const dl = el("dl", { class: "meta" });
    for (const [name, variable] of variables) {
      dl.append(
        el("div", {},
          el("dt", { text: name }),
          el("dd", { text: `${summarize(variable.value)} · ${pct(variable.confidence)}` }),
        ),
      );
    }
    box.append(dl);
  }
}

function renderQuestion(question, blocking, constraint) {
  const box = clear($("#question"));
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

async function answer(variable, value, button) {
  if (!state.data) return;
  const id = state.data.idea.id;
  if (button) button.disabled = true;
  stageNote(`Recording ${variable}…`);
  try {
    await api(`/v1/ideas/${id}/constraints/answer`, {
      method: "POST",
      body: { variable, value, confidence: 1 },
    });
    await refresh();
    stageNote(`Recorded ${variable}.`);
  } catch (error) {
    stageNote(error.message, { error: true });
    if (button) button.disabled = false;
  }
}

async function decideAssumption(assumptionId, status) {
  if (!state.data) return;
  const id = state.data.idea.id;
  stageNote(`Recording ${status}…`);
  try {
    await api(`/v1/ideas/${id}/assumptions/${assumptionId}/decide`, {
      method: "POST",
      body: { status },
    });
    await refresh();
    stageNote(`Assumption ${status}.`);
  } catch (error) {
    stageNote(error.message, { error: true });
  }
}

/* ------------------------------------------------------------------ ledger */

function renderLedger(claims) {
  const box = clear($("#tab-ledger"));
  if (!claims.length) {
    box.append(el("p", { class: "hint", text: "No claim recorded. A claim without a source would be a guess; it is shown in the margin instead." }));
    return;
  }
  for (const claim of claims) {
    const sources = el("div", { class: "claim-sources" });
    for (const source of claim.sources || []) {
      const href = safeUrl(source.url);
      if (href) {
        sources.append(el("a", {
          href,
          target: "_blank",
          rel: "noreferrer noopener",
          text: source.title || source.kind,
        }));
      } else {
        sources.append(el("span", { text: `${source.kind} · ${source.url}` }));
      }
    }
    if ((claim.sources || []).length === 0) {
      sources.append(el("span", { text: "no source" }));
    }
    box.append(
      el("div", { class: "claim" },
        el("span", { class: "claim-status", dataset: { status: claim.status }, text: claim.status }),
        el("div", {},
          el("p", { text: claim.text }),
          sources,
          (claim.contradictions || []).length
            ? el("p", { class: "hint", text: `${claim.contradictions.length} contradiction(s) recorded` })
            : null,
        ),
        el("span", { class: "claim-conf" }, num(claim.confidence), el("small", { text: ` ${claim.confidence_basis || ""}` })),
      ),
    );
  }
}

/* ------------------------------------------------------------------ gates */

function renderGates(gates) {
  const box = clear($("#tab-gates"));
  if (!gates.length) {
    box.append(el("p", { class: "hint", text: "No gate recorded for this idea." }));
    return;
  }
  for (const gate of gates) {
    const side = el("div", { class: "gate-side" },
      el("span", { class: "stamp", dataset: { status: gate.status, gate: gate.id }, text: gate.status }),
    );
    const actions = el("div", { class: "gate-actions" });
    for (const status of ["pass", "fail", "unknown"]) {
      actions.append(el("button", {
        type: "button",
        text: status,
        onclick: () => decideGate(gate.id, status),
      }));
    }
    if (gate.status !== "waived") {
      const reason = el("input", { type: "text", "aria-label": `Reason for waiving ${gate.name}`, placeholder: "waive reason" });
      actions.append(
        el("div", { class: "waive-row" },
          reason,
          el("button", {
            type: "button",
            text: "waive",
            onclick: () => {
              const text = reason.value.trim();
              if (!text) return reason.focus();
              decideGate(gate.id, "waive", text);
            },
          }),
        ),
      );
    }
    side.append(actions);
    box.append(
      el("div", { class: "gate" },
        el("div", {},
          el("h4", { text: gate.name }),
          el("p", { class: "criteria", text: gate.criteria }),
          el("p", { class: "falsifier-line", text: `Falsifier: ${gate.falsifier}` }),
          el("p", { class: "hint", text: `fallback ${gate.fallback}${gate.hard ? " · hard gate" : ""}${gate.decided_by ? ` · decided by ${gate.decided_by}` : ""}${gate.reason ? ` · ${gate.reason}` : ""}` }),
        ),
        side,
      ),
    );
  }
}

async function decideGate(gateId, status, reason) {
  if (!state.data) return;
  const id = state.data.idea.id;
  stageNote(`Recording gate ${status}…`);
  try {
    await api(`/v1/ideas/${id}/gates/${gateId}/decide`, {
      method: "POST",
      body: reason ? { status, reason } : { status },
    });
    await refresh();
    const stampNode = document.querySelector(`#tab-gates .stamp[data-gate="${gateId}"]`);
    if (stampNode) stampNode.classList.add("is-new");
    stageNote(`Gate ${status === "waive" ? "waived" : status}.`);
  } catch (error) {
    stageNote(error.message, { error: true });
  }
}

/* ------------------------------------------------------------------ brief */

function renderBriefTab() {
  const box = clear($("#tab-brief"));
  const brief = state.brief;
  if (!brief) {
    box.append(
      el("p", { class: "hint", text: "The brief is compiled from the ledger and the gates. It is not written until you ask for it." }),
      el("button", { type: "button", class: "primary", text: "Compile brief", onclick: compileBrief }),
    );
    return;
  }
  renderBrief(brief, box);
}

function renderBrief(brief, box) {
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

  const markdown = briefMarkdown(brief);
  const actions = el("div", { class: "brief-actions" });
  actions.append(
    el("button", { type: "button", class: "primary", text: "Markdown", onclick: () => download(`${slug(brief.one_liner)}.md`, markdown, "text/markdown") }),
    el("button", { type: "button", text: "JSON", onclick: () => download(`${slug(brief.one_liner)}.json`, JSON.stringify(brief, null, 2), "application/json") }),
    el("button", { type: "button", text: "Print", onclick: () => window.print() }),
    el("button", { type: "button", text: "Recompile", onclick: compileBrief }),
  );
  article.append(actions);
  box.append(article);
}

function briefMarkdown(brief) {
  const lines = [`# ${brief.one_liner}`, "", "## Problem", brief.problem.text, "", "## Approach", brief.approach.text, ""];
  if (brief.evidence.length) lines.push("## Evidence", ...brief.evidence.map((item) => `- ${item}`), "");
  if (brief.risks.length) {
    lines.push("## Risks");
    for (const risk of brief.risks) lines.push(`- **${risk.risk}** — trigger: ${risk.trigger}; fallback: ${risk.fallback}`);
    lines.push("");
  }
  if (brief.unknowns.length) lines.push("## Unknowns", ...brief.unknowns.map((item) => `- ${item}`), "");
  if (brief.next_steps.length) lines.push("## Next steps", ...brief.next_steps.map((item) => `- ${item}`), "");
  if (brief.validators?.length) {
    lines.push("## Validators");
    for (const validator of brief.validators) lines.push(`- ${validator.name}: ${validator.status}${validator.detail ? ` — ${validator.detail}` : ""}`);
    lines.push("");
  }
  return lines.join("\n");
}

function slug(text) {
  return (
    String(text || "latent-brief")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "latent-brief"
  );
}

function download(filename, text, type) {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = el("a", { href: url, download: filename });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function compileBrief() {
  if (!state.data) return;
  const id = state.data.idea.id;
  stageNote("Compiling the brief…");
  try {
    const brief = await api(`/v1/ideas/${id}/brief`, { method: "POST" });
    state.brief = brief;
    selectTab("brief");
    renderBriefTab();
    stageNote("Brief compiled.");
  } catch (error) {
    if (error.status === 409 && error.payload?.error?.details) {
      stageNote(`Answer the blocking constraints first: ${error.payload.error.details.join(", ")}`, { error: true });
    } else {
      stageNote(error.message, { error: true });
    }
  }
}

/* ------------------------------------------------------------------ tabs */

function selectTab(tab) {
  state.tab = tab;
  for (const button of document.querySelectorAll(".tabs button[data-tab]")) {
    if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  for (const panel of document.querySelectorAll(".tab-panel")) {
    panel.hidden = panel.id !== `tab-${tab}`;
  }
}

for (const button of document.querySelectorAll(".tabs button[data-tab]")) {
  button.addEventListener("click", () => selectTab(button.dataset.tab));
}

/* ------------------------------------------------------------------ boot */

async function refresh() {
  if (!state.data) return;
  const id = state.data.idea.id;
  await Promise.all([loadIdea(id, { silent: true }), loadSheet()]);
}

function fromHash() {
  const match = location.hash.match(/^#(idea|fragment)=(.+)$/);
  return match ? { kind: match[1], id: decodeURIComponent(match[2]) } : null;
}

async function boot() {
  $("#sheet-empty").hidden = true;
  await loadSheet();
  const hash = fromHash();
  if (hash?.kind === "idea" && state.frames.some((frame) => frame.kind === "idea" && frame.id === hash.id)) {
    await loadIdea(hash.id, { silent: true });
    return;
  }
  if (hash?.kind === "fragment" && state.fragments.some((fragment) => fragment.id === hash.id)) {
    await selectFragment(hash.id);
    return;
  }
  const firstIdea = state.frames.find((frame) => frame.kind === "idea");
  if (firstIdea) {
    await loadIdea(firstIdea.id, { silent: true });
    return;
  }
  const firstFragment = state.frames.find((frame) => frame.kind === "fragment");
  if (firstFragment) {
    await selectFragment(firstFragment.id);
    return;
  }
  showStage("empty");
}

window.addEventListener("hashchange", () => {
  const hash = fromHash();
  if (!hash) return;
  if (hash.kind === "idea") loadIdea(hash.id, { silent: true });
  else selectFragment(hash.id);
});

boot();
