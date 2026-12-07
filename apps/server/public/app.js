import { briefStaleness, createAuditCache, createRenderers } from "./lib/render.js";

const $ = (selector, root = document) => root.querySelector(selector);

// The DOM writers and the ledger/brief renderers live in `lib/render.js` so
// `node --test` can call them with a fake document; this page passes the real one.
const renderers = createRenderers(document);
const auditCache = createAuditCache();
const { el, clear, num, renderLedger, renderBrief, renderAudit } = renderers;

/* ------------------------------------------------------------------ state */

const STORE = { token: "latent.token" };

const state = {
  fragments: [],
  ideas: [],
  frames: [],
  selection: null,
  data: null,
  brief: null,
  verticals: [],
  constraintView: null,
  plan: null,
  components: [],
  componentResult: null,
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

const docLocale = document.documentElement.lang || "en";
const dateFmt = new Intl.DateTimeFormat(docLocale, { dateStyle: "medium" });
const stampFmt = new Intl.DateTimeFormat(docLocale, { dateStyle: "medium", timeStyle: "short" });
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

const verticalSelect = $("#vertical");
const packLine = $("#pack-line");

function packById(id) {
  return state.verticals.find((pack) => pack.id === id) || null;
}

function describePack() {
  const pack = packById(verticalSelect.value);
  // The team BSL is an iGEM lab-safety input. Showing it for a grant or a
  // startup fragment would invent a question the pack never asks.
  const bslField = $("#bsl-field");
  if (bslField) bslField.hidden = verticalSelect.value !== "igem";
  if (!pack) {
    packLine.textContent = "";
    return;
  }
  const bits = [
    pack.description,
    `${pack.questions} questions`,
    `${pack.gates} gates`,
  ].filter(Boolean);
  packLine.textContent = bits.join(" · ");
}

async function loadVerticals() {
  try {
    const data = await api("/v1/verticals");
    state.verticals = data.items || [];
    const current = verticalSelect.value;
    const known = new Set([...verticalSelect.options].map((option) => option.value));
    for (const pack of state.verticals) {
      if (known.has(pack.id)) continue;
      const option = document.createElement("option");
      option.value = pack.id;
      option.textContent = pack.name;
      verticalSelect.append(option);
    }
    for (const option of [...verticalSelect.options]) {
      const pack = packById(option.value);
      if (pack) option.textContent = pack.name;
    }
    if (state.verticals.some((pack) => pack.id === current)) {
      verticalSelect.value = current;
    }
    describePack();
  } catch (error) {
    packLine.textContent = "The scenario list could not be read; iGEM stays the default.";
  }
}

verticalSelect.addEventListener("change", describePack);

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
  button.addEventListener("click", () => {
    openCapture(button.dataset.example);
    if (button.dataset.vertical) {
      verticalSelect.value = button.dataset.vertical;
      describePack();
    }
  });
}

async function developFragment(fragment, button) {
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "Developing…";
  note(captureNote, "Reading the fragment and writing the assumptions…");
  try {
    const body = { fragment_id: fragment.id, vertical: verticalSelect.value };
    const bsl = verticalSelect.value === "igem" ? $("#bsl").value : "";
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
        ? `${packById(frame.item.vertical || "igem")?.name || frame.item.vertical || "igem"} · ${frame.item.status} · v${frame.item.version}`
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
    ["language", fragment.language ?? "—"],
    ["media", fragment.media ? fragment.media.slice(0, 12) : "—"],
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
    const [data, constraintView, plan] = await Promise.all([
      api(`/v1/ideas/${id}`),
      api(`/v1/ideas/${id}/constraints`).catch(() => null),
      api(`/v1/ideas/${id}/plan`).catch(() => null),
    ]);
    if (seq !== state.loadSeq) return;
    state.data = data;
    state.brief = data.brief || null;
    state.constraintView = constraintView;
    state.plan = plan;
    state.components = loadComponents(id);
    state.componentResult = null;
    setSelection("idea", id);
    showStage("idea");
    renderIdea();
    // A failed hash (or a deleted idea) leaves its message in the live region.
    // A later successful load must not keep accusing a frame that did load;
    // keep a plain action message such as "Recorded field." intact.
    if (statusNode.dataset.error === "true") note(statusNode, "");
    if (!silent) stageNote(`${frameCode(id)} · ${data.idea.status} · ${data.claims.length} claims · ${data.gates.length} gates`);
  } catch (error) {
    if (seq !== state.loadSeq) return;
    stageNote(error.message, { error: true });
  }
}

/* -------------------------------------------------------------- readiness */

function blockerItems(blockers) {
  return el("ol", { class: "readiness-list" },
    ...blockers.map((blocker) =>
      el("li", { class: "readiness-item", dataset: { code: blocker.code } },
        el("button", {
          type: "button",
          class: "readiness-item__go",
          onclick: () => goToBlocker(blocker.target),
        },
          el("span", { class: "readiness-item__code", text: blocker.code.replace(/_/g, " ").toLowerCase() }),
          el("span", { class: "readiness-item__message", text: blocker.message }),
          el("span", { class: "readiness-item__target", text: blocker.target }),
        ),
      ),
    ),
  );
}

function goToBlocker(target) {
  if (["ledger", "gates", "brief", "audit"].includes(target)) {
    selectTab(target);
    $(`#tab-${target}`).scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const node = target === "margin" ? $("#assumptions") : target === "exposures" ? $("#hypotheses") : null;
  if (!node) return;
  node.scrollIntoView({ behavior: "smooth", block: "start" });
  const control = node.querySelector("button, input, textarea, select");
  if (control) control.focus({ preventScroll: true });
  else {
    node.setAttribute("tabindex", "-1");
    node.focus({ preventScroll: true });
  }
}

function renderReadiness() {
  const box = clear($("#readiness"));
  const readiness = state.data?.readiness;
  if (!readiness) return;
  box.dataset.ready = readiness.ready ? "true" : "false";
  if (readiness.ready) {
    box.append(el("p", {
      class: "readiness__summary",
      text: "No blocker recorded. Compile re-checks the evidence before it writes a brief.",
    }));
    return;
  }
  const count = readiness.blockers.length;
  const summary = el("p", { class: "readiness__summary" },
    el("strong", { text: `${count} ${count === 1 ? "blocker" : "blockers"}` }),
    " before a brief can compile.",
  );
  summary.append(el("button", {
    type: "button",
    class: "readiness__review",
    text: "Review",
    onclick: () => {
      selectTab("brief");
      $("#tab-brief").scrollIntoView({ behavior: "smooth", block: "start" });
    },
  }));
  box.append(summary);
}

function renderIdea() {
  const { idea, claims, gates, constraint, blocking, next_question } = state.data;
  $("#frame-code").textContent = `${frameCode(idea.id)} · ${idea.status} · v${idea.version}`;
  $("#idea-title").textContent = idea.title || "Untitled idea";
  $("#idea-one-liner").textContent = idea.one_liner || "";

  const meta = clear($("#idea-meta"));
  const pack = packById(idea.vertical || "igem");
  for (const [label, value] of [
    ["vertical", pack?.name ?? (idea.vertical || "—")],
    ["hypotheses", String(idea.hypotheses.length)],
    ["assumptions", `${idea.assumptions.filter((a) => a.status === "unconfirmed").length} open`],
    ["updated", date(idea.updated_at)],
  ]) {
    meta.append(el("span", {}, `${label} `, el("strong", { text: value })));
  }

  renderReadiness();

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
        el("span", { class: "bar" },
          el("span", { dataset: { fill: String(Math.max(0, Math.min(10, Math.round((hypothesis.confidence || 0) * 10)))) } }),
        ),
      ),
    );
  }

  renderAssumptions(idea, constraint);
  renderers.renderQuestion($("#question"), next_question, blocking || [], { answer, stageNote });
  renderInterview();
  renderPlan();
  renderLedger(claims, state.brief);
  renderGates(gates);
  renderBriefTab();
  renderAuditTab();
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

/* --------------------------------------------------------------- interview */

function currentAnswer(variable) {
  return state.constraintView?.constraint?.variables?.[variable]?.value;
}

function recordControl(question, { compact = false } = {}) {
  const kind =
    question.kind || (question.freeText ? "text" : "single");
  const wrap = el("div", { class: compact ? "answer answer--compact" : "answer" });

  if (kind === "boolean") {
    for (const entry of [
      { label: "Yes", value: true },
      { label: "No", value: false },
    ]) {
      wrap.append(el("button", {
        type: "button",
        class: "option",
        "aria-pressed": String(currentAnswer(question.variable) === entry.value),
        text: entry.label,
        onclick: (event) => answer(question.variable, entry.value, event.currentTarget),
      }));
    }
    return wrap;
  }

  if (kind === "number" || kind === "text") {
    const input = el("input", {
      type: kind === "number" ? "number" : "text",
      "aria-label": question.prompt,
      placeholder: kind === "number" ? "a number" : "your answer",
      value: currentAnswer(question.variable) ?? "",
    });
    if (kind === "number") {
      if (question.min !== undefined) input.min = String(question.min);
      if (question.max !== undefined) input.max = String(question.max);
    }
    const submit = el("button", {
      type: "button",
      text: "Record",
      onclick: (event) => {
        const raw = input.value.trim();
        if (!raw) return input.focus();
        const value = kind === "number" ? Number(raw) : raw;
        if (kind === "number" && !Number.isFinite(value)) {
          stageNote("Answer must be a number.", { error: true });
          return input.focus();
        }
        answer(question.variable, value, event.currentTarget);
      },
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") submit.click();
    });
    wrap.append(input, submit);
    return wrap;
  }

  if (kind === "multi") {
    const chosen = new Set(
      Array.isArray(currentAnswer(question.variable))
        ? currentAnswer(question.variable)
        : [],
    );
    for (const option of question.options || []) {
      const button = el("button", {
        type: "button",
        class: "option",
        text: option.label,
        "aria-pressed": String(chosen.has(option.value)),
      });
      button.addEventListener("click", () => {
        if (chosen.has(option.value)) chosen.delete(option.value);
        else chosen.add(option.value);
        button.setAttribute("aria-pressed", String(chosen.has(option.value)));
      });
      wrap.append(button);
    }
    wrap.append(el("button", {
      type: "button",
      class: "option option--record",
      text: "Record answer",
      onclick: (event) => {
        if (chosen.size === 0) return stageNote("Choose at least one option.", { error: true });
        answer(question.variable, [...chosen], event.currentTarget);
      },
    }));
    return wrap;
  }

  for (const option of question.options || []) {
    wrap.append(el("button", {
      type: "button",
      class: "option",
      "aria-pressed": String(currentAnswer(question.variable) === option.value),
      text: option.label,
      onclick: (event) => answer(question.variable, option.value, event.currentTarget),
    }));
  }
  if (question.allowOther !== false) {
    const input = el("input", {
      type: "text",
      "aria-label": `Other answer for ${question.variable}`,
      placeholder: "other",
    });
    wrap.append(
      input,
      el("button", {
        type: "button",
        text: "Record",
        onclick: (event) => {
          const value = input.value.trim();
          if (!value) return input.focus();
          answer(question.variable, value, event.currentTarget);
        },
      }),
    );
  }
  return wrap;
}

function renderInterview() {
  const box = clear($("#tab-interview"));
  const questions = state.constraintView?.questions || [];
  if (!questions.length) {
    box.append(el("p", { class: "hint", text: "The interview for this pack could not be read." }));
    return;
  }
  const answers = state.constraintView?.constraint?.variables || {};
  const blocking = new Set(state.constraintView?.blocking || []);
  const answered = questions.filter((question) => answers[question.variable] !== undefined);
  const open = questions.filter((question) => answers[question.variable] === undefined);
  const openBlocking = open.filter((question) => question.blocking === true);

  box.append(
    el("div", { class: "interview-head" },
      el("p", { class: "kicker", text: "the margin, in full" }),
      el("h3", { text: `${answered.length} of ${questions.length} answered` }),
      el("p", { class: "hint", text: openBlocking.length
        ? `${openBlocking.length} blocking question${openBlocking.length === 1 ? "" : "s"} still open. A brief cannot compile until they are answered.`
        : "No blocking question is open. The compiler still re-checks the evidence." }),
    ),
  );

  for (const question of open) {
    const isBlocking = blocking.has(question.variable) || question.blocking === true;
    box.append(
      el("article", { class: "interview-item", dataset: { blocking: String(isBlocking) } },
        el("div", { class: "interview-prompt" },
          el("span", { class: "status-pill", dataset: { status: isBlocking ? "blocking" : "open" }, text: isBlocking ? "blocking" : "open" }),
          el("span", { text: question.prompt }),
        ),
        recordControl(question),
      ),
    );
  }

  if (answered.length) {
    const details = el("details", { class: "answered-group" },
      el("summary", { text: `Recorded answers (${answered.length})` }),
    );
    for (const question of answered) {
      const value = answers[question.variable];
      details.append(
        el("article", { class: "interview-item interview-item--answered" },
          el("div", { class: "interview-prompt" },
            el("span", { class: "status-pill", dataset: { status: "answered" }, text: "answered" }),
            el("span", { text: question.prompt }),
            el("strong", { class: "interview-value", text: summarize(value?.value) }),
          ),
          recordControl(question, { compact: true }),
        ),
      );
    }
    box.append(details);
  }
}

/* ------------------------------------------------------------------- plan */

function componentKey(id) {
  return `latent.components.${id}`;
}

function blankComponent() {
  return { name: "", source: "", grade: "B", length_bp: "" };
}

function loadComponents(id) {
  try {
    const raw = localStorage.getItem(componentKey(id));
    const parsed = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [blankComponent()];
    return parsed.map((item) => ({
      name: String(item?.name ?? ""),
      source: String(item?.source ?? ""),
      grade: ["A", "B", "C"].includes(item?.grade) ? item.grade : "B",
      length_bp:
        item?.length_bp === null || item?.length_bp === undefined
          ? ""
          : String(item.length_bp),
    }));
  } catch {
    return [blankComponent()];
  }
}

function saveComponents() {
  const id = state.data?.idea?.id;
  if (!id) return;
  try {
    localStorage.setItem(componentKey(id), JSON.stringify(state.components));
  } catch {
    /* storage is a convenience here, not the record */
  }
}

function componentResultTable(result) {
  const table = el("table", { class: "brief-table component-table" });
  table.append(
    el("thead", {}, el("tr", {},
      el("th", { text: "component" }),
      el("th", { text: "source" }),
      el("th", { text: "grade" }),
      el("th", { text: "decision" }),
      el("th", { text: "weeks" }),
      el("th", { text: "cost (USD)" }),
    )),
  );
  const body = el("tbody");
  for (const row of result.table.rows) {
    body.append(el("tr", {},
      el("td", { text: row.component.name }),
      el("td", { text: row.component.source }),
      el("td", { text: row.component.grade }),
      el("td", {}, el("span", { class: "status-pill", dataset: { status: row.decision }, text: row.decision })),
      el("td", { text: String(row.estimated_weeks) }),
      el("td", { text: String(row.estimated_cost_usd) }),
    ));
  }
  table.append(body);
  return el("div", {},
    table,
    el("p", { class: "hint", text: `Reuse ${result.table.reuse} · re-characterise ${result.table.recharacterise} · build ${result.table.build} · total ${result.table.total_weeks} weeks · critical path ${result.table.max_weeks} weeks · ${result.table.total_cost_usd} USD` }),
  );
}

function renderComponentPlanner(box) {
  const section = el("section", { class: "component-planner" },
    el("p", { class: "kicker", text: "component planner · iGEM" }),
    el("p", { class: "hint", text: "Grade the evidence, not your hope. A: peer-reviewed characterisation. B: Registry/wiki only. C: sequence only. The planner is the same rule the CLI uses; the table stays in this browser." }),
  );

  state.components.forEach((component, index) => {
    const row = el("div", { class: "component-row" });
    row.append(
      el("input", {
        type: "text",
        "aria-label": `Component ${index + 1} name`,
        placeholder: "name",
        value: component.name,
        oninput: (event) => {
          component.name = event.target.value;
          saveComponents();
        },
      }),
      el("input", {
        type: "text",
        "aria-label": `Component ${index + 1} source`,
        placeholder: "paper / Registry / sequence",
        value: component.source,
        oninput: (event) => {
          component.source = event.target.value;
          saveComponents();
        },
      }),
    );
    const grade = el("select", { "aria-label": `Component ${index + 1} evidence grade` });
    for (const value of ["A", "B", "C"]) {
      grade.append(el("option", { value, text: value, selected: component.grade === value }));
    }
    grade.addEventListener("change", () => {
      component.grade = grade.value;
      saveComponents();
    });
    row.append(
      grade,
      el("input", {
        type: "number",
        min: "0",
        "aria-label": `Component ${index + 1} length in base pairs`,
        placeholder: "bp (C only)",
        value: component.length_bp,
        oninput: (event) => {
          component.length_bp = event.target.value;
          saveComponents();
        },
      }),
      el("button", {
        type: "button",
        class: "quiet",
        text: "remove",
        onclick: () => {
          state.components.splice(index, 1);
          if (state.components.length === 0) state.components.push(blankComponent());
          saveComponents();
          renderPlan();
        },
      }),
    );
    section.append(row);
  });

  section.append(
    el("div", { class: "component-actions" },
      el("button", {
        type: "button",
        text: "add component",
        onclick: () => {
          state.components.push(blankComponent());
          saveComponents();
          renderPlan();
        },
      }),
      el("button", {
        type: "button",
        class: "primary",
        text: "Assess table",
        onclick: async (event) => {
          const button = event.currentTarget;
          const components = state.components
            .filter((component) => component.name.trim() && component.source.trim())
            .map((component, index) => ({
              id: `component_${index + 1}`,
              name: component.name.trim(),
              source: component.source.trim(),
              grade: component.grade,
              ...(component.length_bp === ""
                ? {}
                : { length_bp: Number(component.length_bp) }),
            }));
          if (components.length === 0) {
            stageNote("A component needs a name and a source.", { error: true });
            return;
          }
          button.disabled = true;
          stageNote("Assessing the component table…");
          try {
            state.componentResult = await api("/v1/verticals/igem/components", {
              method: "POST",
              body: { components },
            });
            renderPlan();
            stageNote("Component table assessed.");
          } catch (error) {
            stageNote(error.message, { error: true });
          } finally {
            button.disabled = false;
          }
        },
      }),
    ),
  );

  if (state.componentResult) section.append(componentResultTable(state.componentResult));
  box.append(section);
}

function renderPlan() {
  const box = clear($("#tab-plan"));
  const plan = state.plan;
  if (!plan) {
    box.append(el("p", { class: "hint", text: "The plan for this idea could not be read." }));
    return;
  }
  const pack = plan.pack || {};
  box.append(
    el("div", { class: "plan-head" },
      el("p", { class: "kicker", text: "scenario plan" }),
      el("h3", { text: pack.name || plan.vertical }),
      pack.description ? el("p", { class: "hint", text: pack.description }) : null,
      el("div", { class: "plan-stats" },
        el("span", {}, el("strong", { text: String(plan.answers?.length ?? 0) }), " answers"),
        el("span", {}, el("strong", { text: String(plan.unanswered?.length ?? 0) }), " open"),
        el("span", {}, el("strong", { text: String(plan.blocking?.length ?? 0) }), " blocking"),
        pack.rules ? el("span", {}, "rules ", el("strong", { text: pack.rules.version })) : null,
      ),
    ),
  );

  if (plan.timeline) {
    const t = plan.timeline;
    box.append(
      el("section", { class: "timeline-card", dataset: { illustrative: "true" } },
        el("p", { class: "kicker", text: "season timeline · template" }),
        el("div", { class: "timeline-stats" },
          el("div", {}, el("strong", { text: `${num(t.p50_weeks, 1)}w` }), el("span", { text: "p50" })),
          el("div", {}, el("strong", { text: `${num(t.p90_weeks, 1)}w` }), el("span", { text: "p90" })),
          el("div", {}, el("strong", { text: pct(t.probability_within_available) }), el("span", { text: "within the calendar" })),
          el("div", {}, el("strong", { text: pct(t.probability_within_8_weeks) }), el("span", { text: "within 8 weeks" })),
        ),
        el("p", { class: "hint", text: "Build → characterise → real sample, simulated from the team's calendar answer. It is a planning baseline, not a forecast for a named project." }),
        t.bottleneck_tasks?.length
          ? el("p", { class: "hint", text: `Bottleneck: ${t.bottleneck_tasks.join(", ")}` })
          : null,
      ),
    );
  }

  if (pack.evidence_scale?.length) {
    box.append(
      el("section", {},
        el("p", { class: "kicker", text: "evidence scale" }),
        el("ul", { class: "evidence-scale" }, ...pack.evidence_scale.map((item) => el("li", { text: item }))),
      ),
    );
  }

  box.append(
    el("section", {},
      el("p", { class: "kicker", text: "recorded answers" }),
      plan.answers?.length
        ? el("dl", { class: "plan-answers" },
            ...plan.answers.map((entry) =>
              el("div", {},
                el("dt", { text: entry.prompt }),
                el("dd", { text: summarize(entry.value) }),
              ),
            ),
          )
        : el("p", { class: "hint", text: "Nothing answered yet. The interview is where the plan gets its inputs." }),
    ),
    el("section", {},
      el("p", { class: "kicker", text: "what still has to be decided" }),
      plan.unanswered?.length
        ? el("ul", { class: "open-list" },
            ...plan.unanswered.map((entry) =>
              el("li", { dataset: { blocking: String(entry.blocking) } },
                entry.blocking ? el("span", { class: "status-pill", dataset: { status: "blocking" }, text: "blocking" }) : null,
                el("span", { text: entry.prompt }),
              ),
            ),
          )
        : el("p", { class: "hint", text: "No question in this pack is open." }),
    ),
  );

  if (plan.vertical === "igem") renderComponentPlanner(box);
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
  const readiness = state.data?.readiness;
  if (!brief) {
    if (readiness && !readiness.ready) {
      box.append(
        el("p", { class: "hint", text: "The compiler refuses while any of these remain:" }),
        blockerItems(readiness.blockers),
        el("p", { class: "hint", text: "Compile re-checks the evidence, so this list is a reading of the record, not a verdict." }),
      );
    } else {
      box.append(el("p", { class: "hint", text: "The brief is compiled from the ledger and the gates. It is not written until you ask for it." }));
    }
    box.append(el("button", { type: "button", class: "primary", text: "Compile brief", onclick: compileBrief }));
    return;
  }
  renderBrief(brief, box, {
    markdown: (value) => briefMarkdown(value),
    download,
    slug,
    print: () => window.print(),
    recompile: compileBrief,
  });
  const stale = briefStaleness({
    idea: state.data?.idea,
    brief,
    gates: state.data?.gates,
    claims: state.data?.claims,
  });
  if (stale) {
    box.prepend(
      el("div", { class: "stale", dataset: { kind: stale.kind } },
        el("strong", { text: "This brief is older than the record." }),
        el("p", { text: `${stale.detail} Compile again before sharing it.` }),
      ),
    );
  }
}

/* ------------------------------------------------------------------ audit */

// The audit view is read once per idea and kept until a write lands: a silent
// refresh of an untouched idea must not re-fetch, while every write from the
// console invalidates the cache in `refresh()` so the next render shows the row
// it just recorded. `createAuditCache` (lib/render.js) owns that contract, so
// `node --test` proves it without a DOM.
async function renderAuditTab() {
  const box = clear($("#tab-audit"));
  const id = state.data?.idea?.id;
  if (!id) return;
  let audit;
  try {
    audit = await auditCache.read(
      id,
      (ideaId) => api(`/v1/ideas/${ideaId}/audit`),
      () => box.append(el("p", { class: "hint", text: "Reading the audit trail…" })),
    );
  } catch (error) {
    box.append(el("p", { class: "hint", text: error.message }));
    return;
  }
  if (state.data?.idea?.id !== id) return;
  renderAudit(audit, box);
}

function briefMarkdown(brief) {
  const lines = [`# ${brief.one_liner}`, "", "## Problem", brief.problem.text, "", "## Approach", brief.approach.text, ""];
  for (const section of brief.sections || []) {
    lines.push(`## ${section.title}`, "", section.text, "");
  }
  if (brief.evidence.length) lines.push("## Evidence", ...brief.evidence.map((item) => `- ${item}`), "");
  if (brief.risks.length) {
    lines.push("## Risks");
    for (const risk of brief.risks) lines.push(`- **${risk.risk}** — trigger: ${risk.trigger}; fallback: ${risk.fallback}`);
    lines.push("");
  }
  const collision = brief.collision_check;
  if (collision) lines.push("## Novelty and collisions", "", `Status: **${collision.status}** — ${collision.note}`, "");
  if (brief.collisions?.length) {
    lines.push("| Kind | Prior | Severity | Note |", "|---|---|---|---|");
    for (const item of brief.collisions) lines.push(`| ${item.kind} | ${item.prior_label} | ${item.severity} | ${item.note} |`);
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
    // The POST appended `claims.verified` and `brief.compiled`, so the cached
    // trail is missing the rows it just wrote. `selectTab` only toggles panels and
    // never repaints one, so dropping the cache is not enough on its own: the
    // audit panel has to be written again here, because nothing else runs before
    // the person switches tabs.
    auditCache.invalidate();
    await renderAuditTab();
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
  // A write just landed, so the cached trail is missing its newest row.
  auditCache.invalidate();
  await Promise.all([loadIdea(id, { silent: true }), loadSheet()]);
}

function fromHash() {
  const match = location.hash.match(/^#(idea|fragment)=(.+)$/);
  return match ? { kind: match[1], id: decodeURIComponent(match[2]) } : null;
}

async function boot() {
  $("#sheet-empty").hidden = true;
  await loadVerticals();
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
