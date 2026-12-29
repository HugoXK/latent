import {
  createTranslator,
  localeTag,
  localizeGate,
  localizePack,
  localizePackOption,
  localizePrompt,
  localizeQuestion,
  normalizeLocale,
  plural,
} from "./lib/i18n.js";
import { briefStaleness, createAuditCache, createRenderers } from "./lib/render.js";
import { outcomeActions } from "./lib/outcomes.js";

const $ = (selector, root = document) => root.querySelector(selector);

/* ------------------------------------------------------------------ locale */

let locale = normalizeLocale(
  document.documentElement.dataset.locale || document.documentElement.lang || "en",
);
let t = createTranslator(locale);

// The DOM writers and the ledger/brief renderers live in `lib/render.js` so
// `node --test` can call them with a fake document; this page passes the real one
// and the current translator, which is swapped when the language changes.
const renderers = createRenderers(document, (key, vars) => t(key, vars));
const auditCache = createAuditCache();
const { el, clear, num, renderLedger, renderBrief, renderAudit } = renderers;

const SCENARIO_NAMES = {
  igem: "iGEM season",
  research: "Research study",
  startup: "Startup validation",
  grant: "Grant proposal",
};

function statusText(value) {
  if (value === null || value === undefined) return "—";
  const key = `status.${value}`;
  const label = t(key);
  return label === key ? String(value) : label;
}

/* ------------------------------------------------------------------ state */

const STORE = { lang: "latent.lang", theme: "latent.theme" };

const state = {
  locale,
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
  query: "",
  stage: "empty",
  previousStage: "empty",
  runtime: null,
  ledgerOutcome: null,
};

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

/* --------------------------------------------------------------- network */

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
    throw new ApiError(t("error.crossOrigin"), 0);
  }
  const headers = { accept: "application/json" };
  if (account?.id) {
    headers["x-account"] = account.id;
    headers["x-workspace"] = options.space ?? workspace;
  }
  if (options.modelConsent) headers["x-model-consent"] = "yes";
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store",
  });
  if (response.status === 403 && account?.id && path.startsWith("/v1/")) {
    const latest = await api("/account");
    if (latest.id !== account.id || (workspace !== latest.personal && !latest.teams.some(team => team.id === workspace && !team.pending))) location.replace("/ui");
  }
  if (response.status === 401) {
    if (account?.id) location.replace("/ui");
    throw new ApiError(t("account.error"), 401);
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
        ? payload.error.message || payload.error.code || t("error.requestFailed", { status: response.status })
        : t("error.requestFailed", { status: response.status });
    throw new ApiError(message, response.status, payload);
  }
  return payload;
}

/* --------------------------------------------------------------- format */

let dateFmt = new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "medium" });
let stampFmt = new Intl.DateTimeFormat(localeTag(locale), {
  dateStyle: "medium",
  timeStyle: "short",
});

function resetFormatters() {
  dateFmt = new Intl.DateTimeFormat(localeTag(state.locale), { dateStyle: "medium" });
  stampFmt = new Intl.DateTimeFormat(localeTag(state.locale), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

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

/* ----------------------------------------------------------- theme + lang */

function currentTheme() {
  const value = document.documentElement.dataset.theme;
  return value === "light" || value === "dark" ? value : "system";
}

function updateThemeButtons() {
  for (const button of document.querySelectorAll("[data-theme-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === currentTheme()));
  }
}

function setTheme(value) {
  const next = value === "light" || value === "dark" ? value : "system";
  try {
    localStorage.setItem(STORE.theme, next);
  } catch {
    /* storage is a convenience, not the theme itself */
  }
  document.documentElement.dataset.theme = next;
  updateThemeButtons();
}

function updateLangButtons() {
  for (const button of document.querySelectorAll("button[data-lang]")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === state.locale));
  }
}

const I18N_ATTRS = [
  ["data-i18n", (node, value) => { node.textContent = value; }],
  ["data-i18n-placeholder", (node, value) => node.setAttribute("placeholder", value)],
  ["data-i18n-aria-label", (node, value) => node.setAttribute("aria-label", value)],
  ["data-i18n-title", (node, value) => node.setAttribute("title", value)],
];

function applyStatic() {
  for (const [attribute, apply] of I18N_ATTRS) {
    for (const node of document.querySelectorAll(`[${attribute}]`)) {
      apply(node, t(node.getAttribute(attribute)));
    }
  }
  document.documentElement.lang = localeTag(state.locale);
  document.documentElement.dataset.locale = state.locale;
}

function setLocale(next) {
  state.locale = normalizeLocale(next);
  locale = state.locale;
  t = createTranslator(state.locale);
  try {
    localStorage.setItem(STORE.lang, state.locale);
  } catch {
    /* the page still switches for this session */
  }
  resetFormatters();
  renderAccount();
  if (document.body.classList.contains("signed-out")) { applyStatic(); updateLangButtons(); return; }
  note(statusNode, "");
  renderCurrent();
}

for (const button of document.querySelectorAll("button[data-lang]")) {
  button.addEventListener("click", () => setLocale(button.dataset.lang));
}
for (const button of document.querySelectorAll("[data-theme-choice]")) {
  button.addEventListener("click", () => setTheme(button.dataset.themeChoice));
}

/* ---------------------------------------------------------------- shell */

const shell = $("#app-shell");
const sidebar = $("#sidebar");
const sidebarToggle = $("#sidebar-toggle");
const sidebarScrim = $("#sidebar-scrim");

function setSidebarOpen(open) {
  shell?.classList.toggle("is-sidebar-open", open);
  sidebarToggle?.setAttribute("aria-expanded", String(open));
  if (sidebarScrim) sidebarScrim.hidden = !open;
}

sidebarToggle?.addEventListener("click", () => {
  setSidebarOpen(!shell?.classList.contains("is-sidebar-open"));
});
sidebarScrim?.addEventListener("click", () => setSidebarOpen(false));
if (sidebar) {
  sidebar.addEventListener("click", (event) => {
    if (event.target.closest(".frame")) setSidebarOpen(false);
  });
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setSidebarOpen(false);

  }
});

function updateContext(code, title) {
  const codeNode = $("#context-code");
  const titleNode = $("#context-title");
  if (codeNode) codeNode.textContent = code || t("context.workspace");
  if (titleNode) titleNode.textContent = title || t("sidebar.frames");
}

let account;
let workspace;

function chooseSpace(id) {
  sessionStorage.setItem("latent.space." + account.id, id);
  history.replaceState(null, "", "/ui");
  location.reload();
}

async function manage(action, body, space = workspace) {
  const message = $("#account-message");
  try {
    const result = await api(`/account/${action}`, { method: "POST", body: body ?? {}, space });
    auditCache.invalidate();
    if (action === "logout") {
      sessionStorage.removeItem("latent.space." + account.id);
      location.replace("/ui");
    } else if (action === "team" || action === "accept") {
      chooseSpace(result.id ?? space);
    } else {
      account = await api("/account");
      renderAccount();
      message.textContent = t("account.saved");
      if (state.tab === "audit") await renderAuditTab();
    }
  } catch (error) {
    message.textContent = t(error.status === 409 ? "account.duplicate" : "account.error");
  }
}

function renderAccount() {
  if (!account?.id) return;
  const current = account.teams.find(team => team.id === workspace);
  const pending = account.teams.filter(team => team.pending).length;
  $("#account-toggle").textContent = (pending ? `(${pending}) ` : "") + (current?.name ?? t("account.personal")) + " ▾";
  const box = clear($("#account-body"));
  const button = (key, onclick) => el("button", { type: "button", class: "btn", text: t(key), onclick });
  const row = (...items) => el("div", { class: "account-row" }, ...items);
  const field = (action, key, name) => {
    const input = el("input", { required: true, maxlength: 60, placeholder: t(key), "aria-label": t(key) });
    const form = el("form", { class: "account-row", onsubmit(event) {
      event.preventDefault();
      manage(action, { [name]: input.value.trim() });
    } }, input, el("button", { class: "btn btn--primary", text: t(`account.${action}`) }));
    return form;
  };
  box.append(row(el("strong", { text: "@" + account.login + " · GitHub ID " + account.id }),
    button("account.logout", () => manage("logout"))));
  for (const team of [{ id: account.personal, name: t("account.personal") }, ...account.teams]) {
    const title = team.name + (team.owner ? " · " + t("account.owner") + " " + team.owner : "");
    box.append(row(el("span", { text: title }), team.pending
      ? button("account.accept", () => manage("accept", {}, team.id))
      : team.id === workspace ? t("account.active") : button("account.switch", () => chooseSpace(team.id))));
  }
  box.append(field("team", "account.name", "name"));
  if (current) box.append(el("small", { text: current.id }));
  if (current?.owner === account.id) {
    box.append(el("h3", { text: t("account.members") }), el("p", { text: t("account.hint") }),
      field("invite", "account.number", "user"));
    for (const member of current.members) {
      box.append(row(el("span", { text: "@" + member.login + " · " + member.user }),
        button(member.pending ? "account.cancel" : "account.remove", () => {
          if (confirm(t("account.confirm", { name: member.login }))) manage("remove", { user: member.user });
        })));
    }
  }
}

$("#account-toggle").addEventListener("click", async () => {
  $("#account-message").textContent = "";
  clear($("#account-body"));
  $("#account-dialog").showModal();
  try {
    const updated = await api("/account");
    if (updated.id !== account.id) return location.reload();
    account = updated;
    renderAccount();
  } catch {
    $("#account-message").textContent = t("account.error");
  }
});
$("#account-close").addEventListener("click", () => $("#account-dialog").close());

async function connect() {
  try {
    account = await api("/account");
  } catch {
    $("#login").hidden = false;
    $("#login-status").textContent = t("account.error");
    return false;
  }
  if (!account.local && !account.id) {
    $("#login").hidden = false;
    $("#github-login").hidden = !account.github;
    $("#setup").hidden = !!account.github;
    return false;
  }
  if (account.id) {
    const saved = sessionStorage.getItem("latent.space." + account.id);
    const team = account.teams.find(item => item.id === saved && !item.pending);
    workspace = team?.id ?? account.personal;
    $("#account-toggle").hidden = false;
    window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
    $("#privacy").value = team ? "team" : "private";
    $("#privacy").disabled = true;
    $("#account-toggle").title = t("account.titleDialog");
    renderAccount();
  }
  document.body.classList.remove("signed-out");
  return true;
}

/* ---------------------------------------------------------------- capture */

const verticalSelect = $("#vertical");
const packLine = $("#pack-line");

function packById(id) {
  return state.verticals.find((pack) => pack.id === id) || null;
}

function localizedPack(id) {
  return localizePack(packById(id), state.locale);
}

function packOptionLabel(id) {
  const server = packById(id);
  return localizePackOption(id, server?.name ?? SCENARIO_NAMES[id] ?? id, state.locale);
}

function applyPackOptions() {
  for (const option of [...verticalSelect.options]) {
    option.textContent = packOptionLabel(option.value);
  }
}

function describePack() {
  const pack = localizedPack(verticalSelect.value);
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
    plural(t, pack.questions ?? 0, "pack.questions"),
    plural(t, pack.gates ?? 0, "pack.gates"),
  ].filter(Boolean);
  packLine.textContent = bits.join(" · ");
}

// `#665`: what produced the reading. Until this arrives the page makes no
// claim about the engine; a template server must never look like a model.
async function loadRuntime() {
  try {
    state.runtime = await api("/v1/runtime");
  } catch {
    state.runtime = null;
  }
  renderEngine();
}

function renderEngine() {
  const engine = state.runtime?.engine;
  const noteNode = $("#engine-note");
  const badge = $("#engine-badge");
  const scaffold = engine?.scaffolding === true;
  const replay = engine?.replay === true;
  const exposures = $("#exposures");
  if (exposures) exposures.classList.toggle("is-scaffold", scaffold);
  if (noteNode) {
    noteNode.hidden = !scaffold && engine?.mode !== "model";
    if (!scaffold && engine?.mode === "model") noteNode.textContent = t("engine.live", { model: engine.model });
    if (scaffold) noteNode.textContent = t(replay ? "engine.replay" : "engine.template");
  }
  if (badge) {
    if (!engine || engine.mode === "template") {
      badge.hidden = !engine;
      badge.textContent = engine ? t("engine.badge.template") : "";
      badge.dataset.mode = "template";
    } else if (replay) {
      badge.hidden = false;
      badge.textContent =
        engine.model
          ? `${t("engine.badge.replay")} · ${engine.model}`
          : t("engine.badge.replay");
      badge.dataset.mode = "replay";
    } else {
      badge.hidden = false;
      badge.textContent =
        engine.mode === "model" && engine.model
          ? `${t("engine.badge.model")} · ${engine.model}`
          : t(`engine.badge.${engine.mode}`);
      badge.dataset.mode = engine.mode;
    }
  }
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
    applyPackOptions();
    if (state.verticals.some((pack) => pack.id === current)) {
      verticalSelect.value = current;
    }
    describePack();
  } catch {
    packLine.textContent = t("pack.loadError");
  }
}

verticalSelect.addEventListener("change", describePack);

function openCapture() {
  setSidebarOpen(false);
  if (state.stage !== "capture") {
    state.previousStage = state.stage;
    showStage("capture");
    updateContext(t("capture.new"), t("capture.formTitle"));
  }
  window.scrollTo(0, 0);
  $("#fragment-text").focus();
}

$("#capture-toggle").addEventListener("click", openCapture);
$("#sidebar-new").addEventListener("click", openCapture);
$("#capture-close").addEventListener("click", () => {
  showStage(state.previousStage);
  if (state.data) renderIdea();
  else if (state.selection?.kind === "fragment") renderFragmentView();
  $("#stage").focus({ preventScroll: true });
});

for (const button of document.querySelectorAll(".example")) {
  button.addEventListener("click", () => {
    const input = $("#fragment-text");
    input.value = t(`example.${button.dataset.vertical}`);
    verticalSelect.value = button.dataset.vertical;
    describePack();
    note(captureNote, "");
    input.focus();
  });
}

function confirmEngine() {
  const engine = state.runtime?.engine;
  return engine?.mode !== "model" || engine.replay ||
    confirm(t("engine.consent", { model: engine.model }));
}

async function developFragment(fragment, button) {
  button.disabled = true;
  const label = button.querySelector("span");
  if (label) label.textContent = t("capture.developing");
  note(captureNote, t("capture.reading"));
  try {
    const body = { fragment_id: fragment.id, vertical: verticalSelect.value };
    const bsl = verticalSelect.value === "igem" ? $("#bsl").value : "";
    if (bsl) body.bsl = Number(bsl);
    const result = await api("/v1/ideas", { method: "POST", body, modelConsent: state.runtime?.engine?.mode === "model" && !state.runtime.engine.replay });
    note(captureNote, "");
    await loadSheet();
    await loadIdea(result.idea.id);
    window.scrollTo(0, 0);
    $("#capture-toggle").setAttribute("aria-expanded", "false");
    $("#fragment-text").value = "";
  } catch (error) {
    if (error.status === 422 && error.payload?.error?.code === "BIOSAFETY_REFUSED") {
      const detail = error.payload.error.details || {};
      note(
        captureNote,
        t("capture.biosafety", {
          category: detail.category || t("capture.biosafetyUnknown"),
          bsl: detail.bsl ?? "?",
        }),
        { error: true },
      );
    } else {
      note(captureNote, error.message, { error: true });
    }
  } finally {
    button.disabled = false;
    if (label) label.textContent = t("capture.develop");
  }
}

$("#capture-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("#fragment-text").value.trim();
  if (!text) {
    note(captureNote, t("capture.empty"), { error: true });
    $("#fragment-text").focus();
    return;
  }
  if (!confirmEngine()) return;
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

$("#frame-search").addEventListener("input", (event) => {
  state.query = event.target.value;
  renderFrames();
  updateFrameCount();
  const empty = $("#sidebar-empty");
  if (empty) empty.hidden = state.frames.length > 0 || state.query.trim() !== "";
});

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
    updateFrameCount();
    const empty = $("#sidebar-empty");
    if (empty) empty.hidden = state.frames.length > 0;
    if (state.frames.length === 0) {
      showStage("empty");
      if (!state.data) updateContext();
    }
  } catch (error) {
    stageNote(error.message, { error: true });
  }
}

function updateFrameCount() {
  const node = $("#frame-count");
  if (!node) return;
  const total = state.frames.length;
  const shown = visibleFrames().length;
  node.textContent = state.query
    ? t("sidebar.matched", { shown, total })
    : plural(t, total, "sidebar.frame");
}

function visibleFrames() {
  const query = state.query.trim().toLowerCase();
  if (!query) return state.frames;
  return state.frames.filter((frame) => {
    const pack = localizedPack(frame.item.vertical || "igem");
    const text = [
      frame.item.title,
      frame.item.content,
      frame.item.status,
      frame.item.vertical,
      pack?.name,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return text.includes(query);
  });
}

function frameCode(id) {
  const index = state.frames.findIndex((frame) => frame.id === id);
  return index >= 0 ? `F${String(index + 1).padStart(2, "0")}` : "F—";
}

function renderFrames() {
  const box = clear($("#frames"));
  const frames = visibleFrames();
  for (const frame of frames) {
    const index = state.frames.indexOf(frame);
    const selected = state.selection?.id === frame.id;
    const code = `F${String(index + 1).padStart(2, "0")}`;
    const text =
      frame.kind === "idea" ? frame.item.title : frame.item.content;
    const pack = localizedPack(frame.item.vertical || "igem");
    const kindLabel = t(frame.kind === "idea" ? "kind.idea" : "kind.fragment");
    const foot =
      frame.kind === "idea"
        ? `${pack?.name || frame.item.vertical || "igem"} · ${statusText(frame.item.status)} · v${frame.item.version}`
        : `${t("kind.fragment")} · ${date(frame.item.captured_at)}`;
    const button = el(
      "button",
      {
        type: "button",
        class: "frame",
        "aria-current": selected ? "true" : "false",
        dataset: { kind: frame.kind },
      },
      el("span", { class: "frame-head" },
        el("span", { class: "frame-code", text: code }),
        el("span", { class: "frame-kind", text: kindLabel }),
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
  if (frames.length === 0 && state.frames.length > 0) {
    box.append(
      el("li", { class: "frames__empty" },
        el("p", { text: t("sidebar.noMatch", { query: state.query.trim() }) }),
      ),
    );
  }
}

/* ------------------------------------------------------------------ stage */

function showStage(which) {
  state.stage = which;
  const composing = which === "empty" || which === "capture";
  document.body.classList.toggle("first-visit", which === "empty");
  $("#capture-toggle").hidden = composing;
  $("#capture-close").hidden = which === "empty";
  $("#capture-toggle").setAttribute("aria-expanded", String(composing));
  $("#capture").hidden = !composing;
  $("#idea").hidden = which !== "idea";
  $("#fragment-view").hidden = which !== "fragment";
  const inspector = $("#inspector");
  if (inspector) inspector.hidden = which !== "idea";
}

function setSelection(kind, id) {
  state.selection = { kind, id };
  const hash = kind === "idea" ? `#idea=${id}` : `#fragment=${id}`;
  history.replaceState(null, "", hash);
  renderFrames();
  updateFrameCount();
  setSidebarOpen(false);
}

function renderFragmentView() {
  const fragment = state.fragments.find((item) => item.id === state.selection?.id);
  if (!fragment) return;
  $("#fragment-code").textContent = frameCode(fragment.id);
  updateContext(frameCode(fragment.id), summarize(fragment.content).slice(0, 64));
  $("#fragment-text-view").textContent = fragment.content;
  const meta = clear($("#fragment-meta"));
  for (const [label, value] of [
    [t("fragment.captured"), stamp(fragment.captured_at)],
    [t("fragment.kind"), statusText(fragment.kind)],
    [t("fragment.privacy"), statusText(fragment.privacy)],
    [t("fragment.source"), fragment.source],
    [t("fragment.language"), fragment.language ?? "—"],
    [t("fragment.media"), fragment.media ? fragment.media.slice(0, 12) : "—"],
  ]) {
    meta.append(el("div", {}, el("dt", { text: label }), el("dd", { text: value })));
  }
  const button = $("#develop-fragment");
  button.disabled = false;
  button.onclick = () => { if (confirmEngine()) developFragment(fragment, button); };
  note($("#fragment-note"), "");
  $("#stage").focus({ preventScroll: true });
}

async function selectFragment(id) {
  const fragment = state.fragments.find((item) => item.id === id);
  if (!fragment) return;
  setSelection("fragment", id);
  showStage("fragment");
  renderFragmentView();
}

async function loadIdea(id, { silent = false } = {}) {
  const seq = ++state.loadSeq;
  if (!silent) stageNote(t("stage.reading"));
  try {
    const [data, constraintView, plan] = await Promise.all([
      api(`/v1/ideas/${id}`),
      api(`/v1/ideas/${id}/constraints`).catch(() => null),
      api(`/v1/ideas/${id}/plan`).catch(() => null),
    ]);
    if (seq !== state.loadSeq) return;
    // The outcome belongs to one idea. `refresh()` reloads the same idea after a
    // write and must keep it; selecting a different idea must not carry it over.
    if (state.ledgerOutcome && state.ledgerOutcome.ideaId !== id) {
      state.ledgerOutcome = null;
    }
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
    // A later successful load must not keep accusing a frame that did load; a
    // transient "reading" note must not outlive the read either.
    note(statusNode, "");
  } catch (error) {
    if (seq !== state.loadSeq) return;
    stageNote(error.message, { error: true });
  }
}

function renderCurrent() {
  applyStatic();
  applyPackOptions();
  updateThemeButtons();
  updateLangButtons();
  renderEngine();
  describePack();
  renderFrames();
  updateFrameCount();
  if (state.stage === "capture") {
    showStage("capture");
    updateContext(t("capture.new"), t("capture.formTitle"));
    return;
  }
  if (state.data) {
    renderIdea();
  } else if (state.selection?.kind === "fragment") {
    renderFragmentView();
  } else {
    showStage("empty");
    updateContext();
  }
}

// #203 AC5: the outcome verbs are human-only. Until #166 lands the UI states a
// human principal the same way the CLI states "cli"; the server still refuses a
// model principal.
const UI_PRINCIPAL = { id: "ui", kind: "human" };

async function moveIdea(kind, button) {
  if (!state.data) return;
  const id = state.data.idea.id;
  const actor = account?.id ? { kind: "human", id: "github_" + account.id } : UI_PRINCIPAL;
  const reason = kind === "revive" ? null : window.prompt(t(kind === "park" ? "idea.pauseWhy" : "idea.stopWhy"));
  if (kind !== "revive" && !reason) return;
  if (button) button.disabled = true;
  stageNote(t("idea.saving"));
  try {
    await api(`/v1/ideas/${id}/${kind}`, {
      method: "POST",
      body: kind === "revive" ? { principal: actor } : { reason, principal: actor },
    });
    await refresh();
    stageNote($("#idea-status").textContent);
  } catch (error) {
    stageNote(error.message, { error: true });
    if (button) button.disabled = false;
  }
}

/* -------------------------------------------------------------- readiness */

function blockerCode(code) {
  const key = `blocker.${code}`;
  const label = t(key);
  return label === key ? code.replace(/_/g, " ").toLowerCase() : label;
}

function targetLabel(target) {
  const key = `target.${target}`;
  const label = t(key);
  return label === key ? target : label;
}

// The readiness payload is computed server-side in English. Constraint
// blockers carry the pack variable and gate blockers carry the gate id, so the
// page can say the same sentence in the active language; an assumption blocker
// is generated prose and stays as the model wrote it.
function localizeBlocker(blocker, packId) {
  if (blocker.code === "BLOCKING_CONSTRAINT") {
    return {
      ...blocker,
      message: localizePrompt(packId, blocker.ref, blocker.message, state.locale),
    };
  }
  if (blocker.code === "BLOCKING_GATE") {
    const gate = (state.data?.gates || []).find((entry) => entry.id === blocker.ref);
    if (gate) {
      const name = localizeGate(packId, gate, state.locale).name;
      return { ...blocker, message: t("readiness.gateUnknown", { name }) };
    }
  }
  return blocker;
}

function blockerItems(blockers) {
  const packId = state.data?.idea?.vertical || "igem";
  return el("ol", { class: "readiness-list" },
    ...blockers.map((raw) => {
      const blocker = localizeBlocker(raw, packId);
      return el("li", { class: "readiness-item", dataset: { code: blocker.code } },
        el("button", {
          type: "button",
          class: "readiness-item__go",
          onclick: () => goToBlocker(blocker.target),
        },
          el("span", { class: "readiness-item__code", text: blockerCode(blocker.code) }),
          el("span", { class: "readiness-item__message", text: blocker.message }),
          el("span", { class: "readiness-item__target", text: targetLabel(blocker.target) }),
        ),
      );
    }),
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
  const badge = $("#readiness-count");
  if (badge) {
    badge.textContent = readiness.ready
      ? t("inspector.ready")
      : String(readiness.blockers.length);
    badge.dataset.ready = readiness.ready ? "true" : "false";
  }
  if (readiness.ready) {
    box.append(el("p", {
      class: "readiness__summary",
      text: t("readiness.ready"),
    }));
    return;
  }
  const count = readiness.blockers.length;
  box.append(
    el("p", { class: "readiness__summary" },
      el("strong", { text: plural(t, count, "readiness.blockers") }),
      t("readiness.before"),
    ),
    blockerItems(readiness.blockers),
  );
}

function renderInspector() {
  const data = state.data;
  if (!data) return;
  const { idea, claims, gates } = data;
  const pack = localizedPack(idea.vertical || "igem");

  const status = clear($("#inspector-status"));
  status.append(
    el("span", {
      class: "status-pill",
      dataset: { status: idea.status },
      text: statusText(idea.status),
    }),
    el("span", { class: "inspector__pack", text: pack?.name ?? (idea.vertical || "—") }),
    el("span", { class: "inspector__version", text: `v${idea.version}` }),
  );

  const openAssumptions = idea.assumptions.filter((item) => item.status === "unconfirmed").length;
  const decidedGates = gates.filter((gate) => gate.status !== "unknown").length;
  const stats = clear($("#inspector-stats"));
  for (const [label, value] of [
    [t("idea.exposures"), String(idea.hypotheses.length)],
    [
      t("meta.assumptions"),
      t("inspector.openAssumptions", { open: openAssumptions, total: idea.assumptions.length }),
    ],
    [t("ledger.claim.other"), String(claims.length)],
    [t("tab.gates"), `${decidedGates} / ${gates.length}`],
  ]) {
    stats.append(
      el("div", {},
        el("dt", { text: label }),
        el("dd", { text: value }),
      ),
    );
  }

  const fragmentBox = clear($("#inspector-fragment"));
  const source = state.fragments.find((fragment) =>
    (idea.fragment_ids || []).includes(fragment.id),
  );
  if (source) {
    fragmentBox.append(
      el("blockquote", { class: "inspector__quote", text: source.content }),
      el("p", { class: "inspector__source-meta", text: `${frameCode(source.id)} · ${date(source.captured_at)}` }),
    );
  } else {
    fragmentBox.append(el("p", { class: "hint", text: t("idea.fragment") }));
  }
}


function renderPipeline() {
  const box = clear($("#pipeline"));
  const data = state.data;
  if (!data) return;
  const idea = data.idea;
  const readiness = data.readiness;
  const questionOpen =
    data.next_question != null ||
    (readiness?.blockers || []).some((blocker) => blocker.target === "margin");
  const hasHypotheses = idea.hypotheses.length > 0;
  const verified = (data.claims || []).some((claim) => claim.status === "verified");
  const gateDecided = (data.gates || []).some((gate) => gate.status !== "unknown");
  const steps = [
    ["capture", "done"],
    ["reconstruct", hasHypotheses ? "done" : "active"],
    ["interrogate", questionOpen ? "active" : hasHypotheses ? "done" : "todo"],
    ["verify", verified ? "done" : gateDecided ? "active" : "todo"],
    ["compile", state.brief ? "done" : readiness?.ready ? "active" : "todo"],
  ];
  for (const [key, stepState] of steps) {
    box.append(el("li", {
      class: "pipeline-step",
      dataset: { state: stepState },
      ...(stepState === "active" ? { "aria-current": "step" } : {}),
    },
      el("span", { class: "pipeline-dot", "aria-hidden": "true" }),
      el("span", { class: "pipeline-label", text: t(`pipeline.${key}`) }),
      el("span", { class: "pipeline-state", text: t(`pipeline.${stepState}`) }),
    ));
  }
}

function renderIdea() {
  const { idea, claims, gates, constraint, blocking, next_question } = state.data;
  const pack = localizedPack(idea.vertical || "igem");
  $("#frame-code").textContent = frameCode(idea.id);
  $("#idea-version").textContent = `v${idea.version}`;
  $("#idea-title").textContent = idea.title || t("idea.untitled");
  $("#idea-one-liner").textContent =
    idea.one_liner && idea.one_liner !== idea.title ? idea.one_liner : "";

  // #203 AC5: the status is visible on the card, and the buttons that are legal
  // from that status are the only ones offered (`lib/outcomes.js` holds the rule).
  const actions = outcomeActions(idea.status);
  $("#idea-status").textContent = statusText(idea.status);
  const park = $("#park-idea");
  const kill = $("#kill-idea");
  const revive = $("#revive-idea");
  park.hidden = !actions.park;
  kill.hidden = !actions.kill;
  revive.hidden = !actions.revive;
  park.onclick = () => moveIdea("park", park);
  kill.onclick = () => moveIdea("kill", kill);
  revive.onclick = () => moveIdea("revive", revive);

  const meta = clear($("#idea-meta"));
  for (const [label, value] of [
    [t("meta.vertical"), pack?.name ?? (idea.vertical || "—")],
    [t("meta.hypotheses"), String(idea.hypotheses.length)],
    [t("meta.assumptions"), t("meta.open", { n: idea.assumptions.filter((a) => a.status === "unconfirmed").length })],
    [t("meta.updated"), date(idea.updated_at)],
  ]) {
    meta.append(el("span", {}, `${label} `, el("strong", { text: value })));
  }

  renderPipeline();
  renderReadiness();

  const list = clear($("#hypotheses"));
  const scaffold = state.runtime?.engine?.scaffolding === true;
  if (idea.hypotheses.length === 0) {
    list.append(el("li", { class: "hint", text: t("idea.noHypotheses") }));
  }
  for (const hypothesis of idea.hypotheses) {
    list.append(
      el("li", { class: "hypothesis" },
        el("span", { class: "variant", text: t(`variant.${hypothesis.variant}`) }),
        el("p", { text: hypothesis.statement }),
        scaffold
          ? el("span", { class: "conf" }, el("small", { text: t("idea.scaffoldConfidence") }))
          : el("span", { class: "conf" }, num(hypothesis.confidence), el("small", { text: t("idea.confidence") })),
        scaffold
          ? null
          : el("span", { class: "bar" },
            el("span", { dataset: { fill: String(Math.max(0, Math.min(10, Math.round((hypothesis.confidence || 0) * 10)))) } }),
          ),
      ),
    );
  }

  renderAssumptions(idea, constraint);
  const packId = idea.vertical || "igem";
  const localizedNext = localizeQuestion(packId, next_question, state.locale);
  const blockingLabels = (blocking || []).length
    ? [plural(t, blocking.length, "question.blockingCount")]
    : [];
  renderers.renderQuestion($("#question"), localizedNext, blockingLabels, { answer, stageNote });
  renderInterview();
  renderPlan();
  renderLedger(claims, state.brief, {
    outcome: state.ledgerOutcome?.ideaId === idea.id ? state.ledgerOutcome : null,
    attachSource: async (claimId, body) => {
      const result = await api(
        `/v1/ideas/${encodeURIComponent(idea.id)}/claims/${encodeURIComponent(claimId)}/sources`,
        { method: "POST", body },
      );
      state.ledgerOutcome = result?.promotion
        ? { ...result.promotion, ideaId: idea.id, claimId }
        : null;
      await refresh();
    },
    verifyClaim: async (claimId) => {
      const result = await api(
        `/v1/ideas/${encodeURIComponent(idea.id)}/claims/${encodeURIComponent(claimId)}/verify`,
        { method: "POST", body: {} },
      );
      state.ledgerOutcome = result?.promotion
        ? { ...result.promotion, ideaId: idea.id, claimId }
        : null;
      await refresh();
    },
  });
  const localizedGates = gates.map((gate) => localizeGate(idea.vertical || "igem", gate, state.locale));
  renderGates(localizedGates);
  renderBriefTab();
  renderAuditTab();
  renderInspector();
  updateContext(
    `${frameCode(idea.id)} · ${pack?.name ?? idea.vertical ?? t("context.workspace")}`,
    idea.title || t("idea.untitled"),
  );
  selectTab(state.tab || "ledger");
}

function renderAssumptions(idea, constraint) {
  const box = clear($("#assumptions"));
  const groups = [
    ["unconfirmed", t("assumption.assumed")],
    ["confirmed", t("assumption.confirmed")],
    ["refuted", t("assumption.refuted")],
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
          text: t("assumption.confirm"),
          onclick: () => decideAssumption(assumption.id, "confirmed"),
        }));
      }
      if (assumption.status !== "refuted") {
        actions.append(el("button", {
          type: "button",
          text: t("assumption.refute"),
          onclick: () => decideAssumption(assumption.id, "refuted"),
        }));
      }
      box.append(
        el("div", { class: "assumption", dataset: { status: assumption.status } },
          el("span", { class: "dot", "aria-hidden": "true" }),
          el("div", {},
            el("p", { text: assumption.statement }),
            el("div", { class: "assumption-meta" },
              el("span", { text: status === "unconfirmed" ? t("assumption.assumed") : statusText(status) }),
              el("span", { class: "risk", dataset: { risk: assumption.risk }, text: t("assumption.risk", { risk: t(`risk.${assumption.risk}`) }) }),
              assumption.decided_by ? el("span", { text: t("assumption.by", { name: assumption.decided_by }) }) : null,
            ),
            actions,
          ),
        ),
      );
    }
  }
  if (shown === 0) {
    box.append(el("p", { class: "hint", text: t("assumption.none") }));
  }

  const variables = Object.entries(constraint?.variables || {});
  if (variables.length) {
    box.append(el("h3", { class: "kicker", text: t("assumption.constraints") }));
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
  stageNote(t("stage.recording", { variable }));
  try {
    await api(`/v1/ideas/${id}/constraints/answer`, {
      method: "POST",
      body: { variable, value, confidence: 1 },
    });
    await refresh();
    stageNote(t("stage.recorded", { variable }));
  } catch (error) {
    stageNote(error.message, { error: true });
    if (button) button.disabled = false;
  }
}

async function decideAssumption(assumptionId, status) {
  if (!state.data) return;
  const id = state.data.idea.id;
  stageNote(t("stage.recordingStatus", { status: statusText(status) }));
  try {
    await api(`/v1/ideas/${id}/assumptions/${assumptionId}/decide`, {
      method: "POST",
      body: { status },
    });
    await refresh();
    stageNote(t("stage.assumptionDone", { status: statusText(status) }));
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
      { label: t("question.yes"), value: true },
      { label: t("question.no"), value: false },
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
      placeholder: kind === "number" ? t("question.aNumber") : t("question.yourAnswer"),
      value: currentAnswer(question.variable) ?? "",
    });
    if (kind === "number") {
      if (question.min !== undefined) input.min = String(question.min);
      if (question.max !== undefined) input.max = String(question.max);
    }
    const submit = el("button", {
      type: "button",
      text: t("question.record"),
      onclick: (event) => {
        const raw = input.value.trim();
        if (!raw) return input.focus();
        const value = kind === "number" ? Number(raw) : raw;
        if (kind === "number" && !Number.isFinite(value)) {
          stageNote(t("question.numberOnly"), { error: true });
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
      text: t("question.recordAnswer"),
      onclick: (event) => {
        if (chosen.size === 0) return stageNote(t("question.chooseOne"), { error: true });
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
      "aria-label": t("question.otherAnswerFor", { variable: question.variable }),
      placeholder: t("question.other"),
    });
    wrap.append(
      input,
      el("button", {
        type: "button",
        text: t("question.record"),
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
  const packId = state.data?.idea?.vertical || "igem";
  const questions = (state.constraintView?.questions || [])
    .map((question) => localizeQuestion(packId, question, state.locale));
  if (!questions.length) {
    box.append(el("p", { class: "hint", text: t("interview.unreadable") }));
    return;
  }
  const answers = state.constraintView?.constraint?.variables || {};
  const blocking = new Set(state.constraintView?.blocking || []);
  const answered = questions.filter((question) => answers[question.variable] !== undefined);
  const open = questions.filter((question) => answers[question.variable] === undefined);
  const openBlocking = open.filter((question) => question.blocking === true);

  box.append(
    el("div", { class: "interview-head" },
      el("p", { class: "kicker", text: t("interview.kicker") }),
      el("h3", { text: t("interview.progress", { answered: answered.length, total: questions.length }) }),
      el("p", { class: "hint", text: openBlocking.length
        ? t(`interview.blockingHint.${openBlocking.length === 1 ? "one" : "other"}`, { n: openBlocking.length })
        : t("interview.openHint") }),
    ),
  );

  for (const question of open) {
    const isBlocking = blocking.has(question.variable) || question.blocking === true;
    box.append(
      el("article", { class: "interview-item", dataset: { blocking: String(isBlocking) } },
        el("div", { class: "interview-prompt" },
          el("span", { class: "status-pill", dataset: { status: isBlocking ? "blocking" : "open" }, text: isBlocking ? t("status.blocking") : t("status.open") }),
          el("span", { text: question.prompt }),
        ),
        recordControl(question),
      ),
    );
  }

  if (answered.length) {
    const details = el("details", { class: "answered-group" },
      el("summary", { text: t("interview.recorded", { n: answered.length }) }),
    );
    for (const question of answered) {
      const value = answers[question.variable];
      details.append(
        el("article", { class: "interview-item interview-item--answered" },
          el("div", { class: "interview-prompt" },
            el("span", { class: "status-pill", dataset: { status: "answered" }, text: t("status.answered") }),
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
    const raw = account?.id ? null : localStorage.getItem(componentKey(id));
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
    if (!account?.id) localStorage.setItem(componentKey(id), JSON.stringify(state.components));
  } catch {
    /* storage is a convenience here, not the record */
  }
}

function componentResultTable(result) {
  const table = el("table", { class: "brief-table component-table" });
  table.append(
    el("thead", {}, el("tr", {},
      el("th", { text: t("planner.component") }),
      el("th", { text: t("planner.source") }),
      el("th", { text: t("planner.grade") }),
      el("th", { text: t("planner.decision") }),
      el("th", { text: t("planner.weeks") }),
      el("th", { text: t("planner.cost") }),
    )),
  );
  const body = el("tbody");
  for (const row of result.table.rows) {
    body.append(el("tr", {},
      el("td", { text: row.component.name }),
      el("td", { text: row.component.source }),
      el("td", { text: row.component.grade }),
      el("td", {}, el("span", { class: "status-pill", dataset: { status: row.decision }, text: statusText(row.decision) })),
      el("td", { text: String(row.estimated_weeks) }),
      el("td", { text: String(row.estimated_cost_usd) }),
    ));
  }
  table.append(body);
  return el("div", {},
    table,
    el("p", { class: "hint", text: t("planner.summary", {
      reuse: result.table.reuse,
      recharacterise: result.table.recharacterise,
      build: result.table.build,
      total: result.table.total_weeks,
      max: result.table.max_weeks,
      cost: result.table.total_cost_usd,
    }) }),
  );
}

function renderComponentPlanner(box) {
  const section = el("section", { class: "component-planner" },
    el("p", { class: "kicker", text: t("planner.kicker") }),
    el("p", { class: "hint", text: t("planner.hint") }),
  );

  state.components.forEach((component, index) => {
    const row = el("div", { class: "component-row" });
    row.append(
      el("input", {
        type: "text",
        "aria-label": t("planner.componentName", { n: index + 1 }),
        placeholder: t("planner.name"),
        value: component.name,
        oninput: (event) => {
          component.name = event.target.value;
          saveComponents();
        },
      }),
      el("input", {
        type: "text",
        "aria-label": t("planner.componentSource", { n: index + 1 }),
        placeholder: t("planner.sourcePlaceholder"),
        value: component.source,
        oninput: (event) => {
          component.source = event.target.value;
          saveComponents();
        },
      }),
    );
    const grade = el("select", { "aria-label": t("planner.componentGrade", { n: index + 1 }) });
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
        "aria-label": t("planner.componentLength", { n: index + 1 }),
        placeholder: t("planner.bpPlaceholder"),
        value: component.length_bp,
        oninput: (event) => {
          component.length_bp = event.target.value;
          saveComponents();
        },
      }),
      el("button", {
        type: "button",
        class: "quiet",
        text: t("planner.remove"),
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
        text: t("planner.add"),
        onclick: () => {
          state.components.push(blankComponent());
          saveComponents();
          renderPlan();
        },
      }),
      el("button", {
        type: "button",
        class: "primary",
        text: t("planner.assess"),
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
            stageNote(t("planner.needNameSource"), { error: true });
            return;
          }
          button.disabled = true;
          stageNote(t("planner.assessing"));
          try {
            state.componentResult = await api("/v1/verticals/igem/components", {
              method: "POST",
              body: { components },
            });
            renderPlan();
            stageNote(t("planner.assessed"));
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
    box.append(el("p", { class: "hint", text: t("plan.unreadable") }));
    return;
  }
  const pack = localizePack(plan.pack || {}, state.locale) || {};
  const packId = plan.vertical || "igem";
  box.append(
    el("div", { class: "plan-head" },
      el("p", { class: "kicker", text: t("plan.kicker") }),
      el("h3", { text: pack.name || plan.vertical }),
      pack.description ? el("p", { class: "hint", text: pack.description }) : null,
      el("div", { class: "plan-stats" },
        el("span", {}, el("strong", { text: String(plan.answers?.length ?? 0) }), ` ${t("plan.answers")}`),
        el("span", {}, el("strong", { text: String(plan.unanswered?.length ?? 0) }), ` ${t("plan.open")}`),
        el("span", {}, el("strong", { text: String(plan.blocking?.length ?? 0) }), ` ${t("plan.blocking")}`),
        pack.rules ? el("span", {}, `${t("plan.rules")} `, el("strong", { text: pack.rules.version })) : null,
      ),
    ),
  );

  if (plan.timeline) {
    const timeline = plan.timeline;
    box.append(
      el("section", { class: "timeline-card", dataset: { illustrative: "true" } },
        el("p", { class: "kicker", text: t("plan.timelineKicker") }),
        el("div", { class: "timeline-stats" },
          el("div", {}, el("strong", { text: `${num(timeline.p50_weeks, 1)}w` }), el("span", { text: t("plan.p50") })),
          el("div", {}, el("strong", { text: `${num(timeline.p90_weeks, 1)}w` }), el("span", { text: t("plan.p90") })),
          el("div", {}, el("strong", { text: pct(timeline.probability_within_available) }), el("span", { text: t("plan.withinCalendar") })),
          el("div", {}, el("strong", { text: pct(timeline.probability_within_8_weeks) }), el("span", { text: t("plan.within8") })),
        ),
        el("p", { class: "hint", text: t("plan.timelineHint") }),
        timeline.bottleneck_tasks?.length
          ? el("p", { class: "hint", text: t("plan.bottleneck", { list: timeline.bottleneck_tasks.map((task) => { const key = `task.${task}`; const label = t(key); return label === key ? task : label; }).join(", ") }) })
          : null,
      ),
    );
  }

  if (pack.evidence_scale?.length) {
    box.append(
      el("section", {},
        el("p", { class: "kicker", text: t("plan.evidenceScale") }),
        el("ul", { class: "evidence-scale" }, ...pack.evidence_scale.map((item) => el("li", { text: item }))),
      ),
    );
  }

  box.append(
    el("section", {},
      el("p", { class: "kicker", text: t("plan.recorded") }),
      plan.answers?.length
        ? el("dl", { class: "plan-answers" },
            ...plan.answers.map((entry) =>
              el("div", {},
                el("dt", { text: localizePrompt(packId, entry.variable, entry.prompt, state.locale) }),
                el("dd", { text: summarize(entry.value) }),
              ),
            ),
          )
        : el("p", { class: "hint", text: t("plan.nothingAnswered") }),
    ),
    el("section", {},
      el("p", { class: "kicker", text: t("plan.openTitle") }),
      plan.unanswered?.length
        ? el("ul", { class: "open-list" },
            ...plan.unanswered.map((entry) =>
              el("li", { dataset: { blocking: String(entry.blocking) } },
                entry.blocking ? el("span", { class: "status-pill", dataset: { status: "blocking" }, text: t("status.blocking") }) : null,
                el("span", { text: localizePrompt(packId, entry.variable, entry.prompt, state.locale) }),
              ),
            ),
          )
        : el("p", { class: "hint", text: t("plan.noOpen") }),
    ),
  );

  if (plan.vertical === "igem") renderComponentPlanner(box);
}


/* ------------------------------------------------------------------ gates */

function renderGates(gates) {
  const box = clear($("#tab-gates"));
  if (!gates.length) {
    box.append(el("p", { class: "hint", text: t("gates.none") }));
    return;
  }
  for (const gate of gates) {
    const side = el("div", { class: "gate-side" },
      el("span", { class: "stamp", dataset: { status: gate.status, gate: gate.id }, text: statusText(gate.status) }),
    );
    const actions = el("div", { class: "gate-actions" });
    for (const status of ["pass", "fail", "unknown"]) {
      actions.append(el("button", {
        type: "button",
        text: statusText(status),
        onclick: () => decideGate(gate.id, status),
      }));
    }
    if (gate.status !== "waived") {
      const reason = el("input", {
        type: "text",
        "aria-label": t("gates.waiveReason", { name: gate.name }),
        placeholder: t("gates.waivePlaceholder"),
      });
      actions.append(
        el("div", { class: "waive-row" },
          reason,
          el("button", {
            type: "button",
            text: t("status.waive"),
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
          el("p", { class: "falsifier-line", text: t("gates.falsifier", { text: gate.falsifier }) }),
          el("p", { class: "hint", text: [
            t("gates.fallback", { fallback: gate.fallback }),
            gate.hard ? t("gates.hard") : null,
            gate.decided_by ? t("gates.decidedBy", { name: gate.decided_by }) : null,
            gate.reason || null,
          ].filter(Boolean).join(" · ") }),
        ),
        side,
      ),
    );
  }
}

async function decideGate(gateId, status, reason) {
  if (!state.data) return;
  const id = state.data.idea.id;
  stageNote(t("stage.recordingGate", { status: statusText(status) }));
  try {
    await api(`/v1/ideas/${id}/gates/${gateId}/decide`, {
      method: "POST",
      body: reason ? { status, reason } : { status },
    });
    await refresh();
    const stampNode = document.querySelector(`#tab-gates .stamp[data-gate="${gateId}"]`);
    if (stampNode) stampNode.classList.add("is-new");
    stageNote(status === "waive" ? t("stage.gateWaived") : t("stage.gateDone", { status: statusText(status) }));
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
        el("p", { class: "hint", text: t("brief.refuses") }),
        blockerItems(readiness.blockers),
        el("p", { class: "hint", text: t("brief.recheck") }),
      );
    } else {
      box.append(el("p", { class: "hint", text: t("brief.intro") }));
    }
    box.append(el("button", { type: "button", class: "primary", text: t("brief.compile"), onclick: compileBrief }));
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
  }, t);
  if (stale) {
    box.prepend(
      el("div", { class: "stale", dataset: { kind: stale.kind } },
        el("strong", { text: t("brief.staleTitle") }),
        el("p", { text: t("brief.staleBody", { detail: stale.detail }) }),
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
      () => box.append(el("p", { class: "hint", text: t("audit.reading") })),
    );
  } catch (error) {
    box.append(el("p", { class: "hint", text: error.message }));
    return;
  }
  if (state.data?.idea?.id !== id) return;
  renderAudit(audit, box);
}

function briefMarkdown(brief) {
  const lines = [`# ${brief.one_liner}`, "", `## ${t("md.problem")}`, brief.problem.text, "", `## ${t("md.approach")}`, brief.approach.text, ""];
  for (const section of brief.sections || []) {
    lines.push(`## ${section.title}`, "", section.text, "");
  }
  if (brief.evidence.length) lines.push(`## ${t("md.evidence")}`, ...brief.evidence.map((item) => `- ${item}`), "");
  if (brief.risks.length) {
    lines.push(`## ${t("md.risks")}`);
    for (const risk of brief.risks) lines.push(`- **${risk.risk}** — ${t("md.trigger")}: ${risk.trigger}; ${t("md.fallback")}: ${risk.fallback}`);
    lines.push("");
  }
  const collision = brief.collision_check;
  if (collision) lines.push(`## ${t("md.novelty")}`, "", `${t("md.status")}: **${collision.status}** — ${collision.note}`, "");
  if (brief.collisions?.length) {
    lines.push(`| ${t("md.kind")} | ${t("md.prior")} | ${t("md.severity")} | ${t("md.note")} |`, "|---|---|---|---|");
    for (const item of brief.collisions) lines.push(`| ${item.kind} | ${item.prior_label} | ${item.severity} | ${item.note} |`);
    lines.push("");
  }
  if (brief.unknowns.length) lines.push(`## ${t("md.unknowns")}`, ...brief.unknowns.map((item) => `- ${item}`), "");
  if (brief.next_steps.length) lines.push(`## ${t("md.nextSteps")}`, ...brief.next_steps.map((item) => `- ${item}`), "");
  if (brief.validators?.length) {
    lines.push(`## ${t("md.validators")}`);
    for (const validator of brief.validators) lines.push(`- ${validator.name}: ${statusText(validator.status)}${validator.detail ? ` — ${validator.detail}` : ""}`);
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
  stageNote(t("brief.compiling"));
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
    stageNote(t("brief.compiled"));
  } catch (error) {
    if (error.status === 409 && error.payload?.error?.details) {
      stageNote(t("brief.blocking", { list: error.payload.error.details.join(", ") }), { error: true });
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
  applyStatic();
  applyPackOptions();
  updateThemeButtons();
  updateLangButtons();
  renderFrames();
  updateFrameCount();
  if (!await connect()) return;
  await loadRuntime();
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

window.addEventListener("hashchange", async () => {
  if (document.body.classList.contains("signed-out")) return;
  const hash = fromHash();
  if (!hash) return;
  await loadSheet();
  if (hash.kind === "idea") await loadIdea(hash.id, { silent: true });
  else await selectFragment(hash.id);
});

boot();
