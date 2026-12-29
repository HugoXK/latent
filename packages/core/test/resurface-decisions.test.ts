/**
 * `#714`: resurfacing is telemetry, not an automatic action. A showing and a
 * person's accept/ignore decision are append-only events; the same
 * `(digest window, idea)` item is recorded once, and the replay counts from the
 * log are the numbers the weekly-digest harness must reproduce.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  ApplicationNotFoundError,
  ApplicationValidationError,
  createApplication,
  resurfacingMetrics,
  resurfacingStableId,
} from "../src/index.js";
import type { Idea, Principal } from "../src/index.js";
import { Store } from "../../store/src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";

const HUMAN: Principal = {
  id: "analyst_resurface1",
  kind: "human",
  ownerId: "local",
};
const AGENT: Principal = {
  id: "agent_resurface1",
  kind: "agent",
  ownerId: "local",
};
const SERVICE: Principal = {
  id: "svc_resurface1",
  kind: "service",
  ownerId: "local",
};

const WINDOW = "2026-W51";
const LATER_WINDOW = "2026-W52";

function makeApp(store: Store, principal: Principal = HUMAN) {
  return createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
    principal,
  });
}

async function ideaFor(
  app: ReturnType<typeof createApplication>,
  text: string,
): Promise<Idea> {
  const fragment = app.capture(text);
  const developed = await app.develop(fragment.id);
  return developed.idea;
}

async function seeded(store: Store, principal: Principal = HUMAN) {
  const app = makeApp(store, principal);
  const idea = await ideaFor(app, "soil biosensor for arsenic");
  return { app, idea };
}

function resurfaceEvents(store: Store, ownerId: string, ideaId?: string) {
  return store
    .listEvents(ownerId, ideaId)
    .filter((event) => event.type.startsWith("resurface."));
}

test("resurface.shown appends once per digest window and idea", async () => {
  const store = new Store(":memory:");
  try {
    const { app, idea } = await seeded(store);
    const before = store.getIdea(idea.id, "local");
    assert.ok(before, "the seeded idea exists");

    const first = app.recordResurfacingShown(idea.id, WINDOW);
    const repeated = app.recordResurfacingShown(idea.id, WINDOW);

    assert.equal(first.type, "resurface.shown");
    assert.equal(repeated.event_id, first.event_id);
    assert.equal(first.stable_id, resurfacingStableId("local", WINDOW, idea.id));

    const events = resurfaceEvents(store, "local", idea.id);
    assert.equal(events.length, 1, "a retry must not append a second showing");
    assert.deepEqual(events[0]!.data, {
      owner_id: "local",
      idea_id: idea.id,
      digest_window: WINDOW,
      stable_id: first.stable_id,
      principal_id: HUMAN.id,
      principal_kind: "human",
    });
    assert.equal(
      events.filter((event) => event.type !== "resurface.shown").length,
      0,
      "showing an item never records an automatic acceptance",
    );
    assert.equal(store.getIdea(idea.id, "local")?.status, before.status);
    assert.equal(store.getIdea(idea.id, "local")?.updated_at, before.updated_at);
  } finally {
    store.close();
  }
});

test("resurfacing decisions require a human origin and refusal writes nothing", async () => {
  for (const actor of [AGENT, SERVICE]) {
    const store = new Store(":memory:");
    try {
      const { app, idea } = await seeded(store, actor);
      app.recordResurfacingShown(idea.id, WINDOW);

      assert.throws(
        () => app.recordResurfacingDecision(idea.id, "accepted", WINDOW),
        (error: unknown) =>
          error instanceof ApplicationValidationError &&
          error.code === "HUMAN_REQUIRED",
      );
      assert.equal(
        resurfaceEvents(store, actor.ownerId, idea.id).filter(
          (event) =>
            event.type === "resurface.accepted" ||
            event.type === "resurface.ignored",
        ).length,
        0,
        `${actor.kind} must not leave a decision event`,
      );

      // The same principal seam the gate decision uses: an explicitly supplied
      // human origin may decide for an agent-owned session.
      const override = app.recordResurfacingDecision(
        idea.id,
        "accepted",
        WINDOW,
        { principal: { id: "analyst_override1", kind: "human" } },
      );
      assert.equal(override.type, "resurface.accepted");
      const decided = store
        .listEvents(actor.ownerId, idea.id)
        .find((event) => event.type === "resurface.accepted");
      assert.equal(
        (decided?.data as { principal_id?: unknown } | undefined)?.principal_id,
        "analyst_override1",
      );
      assert.equal(
        (decided?.data as { principal_kind?: unknown } | undefined)?.principal_kind,
        "human",
      );
    } finally {
      store.close();
    }
  }
});

test("a second, conflicting decision is refused for the same digest window and idea", async () => {
  const store = new Store(":memory:");
  try {
    const { app, idea } = await seeded(store);
    const shown = app.recordResurfacingShown(idea.id, WINDOW);
    const accepted = app.recordResurfacingDecision(idea.id, "accepted", WINDOW);
    const repeated = app.recordResurfacingDecision(idea.id, "accepted", WINDOW);

    assert.equal(accepted.type, "resurface.accepted");
    assert.equal(accepted.stable_id, shown.stable_id);
    assert.equal(repeated.event_id, accepted.event_id);

    assert.throws(
      () => app.recordResurfacingDecision(idea.id, "ignored", WINDOW),
      (error: unknown) =>
        error instanceof ApplicationValidationError &&
        error.code === "RESURFACE_ALREADY_DECIDED",
    );

    const decisions = resurfaceEvents(store, "local", idea.id).filter(
      (event) =>
        event.type === "resurface.accepted" ||
        event.type === "resurface.ignored",
    );
    assert.equal(decisions.length, 1, "one decision per (window, idea)");
    assert.deepEqual(decisions[0]!.data, {
      owner_id: "local",
      idea_id: idea.id,
      digest_window: WINDOW,
      stable_id: shown.stable_id,
      principal_id: HUMAN.id,
      principal_kind: "human",
    });
  } finally {
    store.close();
  }
});

test("an unknown decision or empty digest window is refused without an event", async () => {
  const store = new Store(":memory:");
  try {
    const { app, idea } = await seeded(store);
    const before = resurfaceEvents(store, "local", idea.id).length;

    assert.throws(
      () =>
        app.recordResurfacingDecision(
          idea.id,
          "maybe" as never,
          WINDOW,
        ),
      (error: unknown) =>
        error instanceof ApplicationValidationError &&
        error.code === "UNKNOWN_RESURFACE_DECISION",
    );
    assert.throws(
      () => app.recordResurfacingShown(idea.id, "   "),
      (error: unknown) =>
        error instanceof ApplicationValidationError &&
        error.code === "INVALID_DIGEST_WINDOW",
    );
    assert.throws(
      () => app.recordResurfacingDecision(idea.id, "accepted", "   "),
      (error: unknown) =>
        error instanceof ApplicationValidationError &&
        error.code === "INVALID_DIGEST_WINDOW",
    );
    assert.equal(resurfaceEvents(store, "local", idea.id).length, before);
  } finally {
    store.close();
  }
});

test("inherited Object property names are not resurfacing decisions", async () => {
  const store = new Store(":memory:");
  try {
    const { app, idea } = await seeded(store);
    const before = resurfaceEvents(store, "local", idea.id).length;

    for (const decision of [
      "toString",
      "constructor",
      "__proto__",
      "hasOwnProperty",
      "valueOf",
    ]) {
      assert.throws(
        () => app.recordResurfacingDecision(idea.id, decision as never, WINDOW),
        (error: unknown) =>
          error instanceof ApplicationValidationError &&
          error.code === "UNKNOWN_RESURFACE_DECISION",
        `${decision} must be an unknown decision, not an inherited property`,
      );
    }
    assert.equal(resurfaceEvents(store, "local", idea.id).length, before);
  } finally {
    store.close();
  }
});

test("resurfacing events and stable ids stay within their owner", async () => {
  const store = new Store(":memory:");
  try {
    const ownerA: Principal = {
      id: "analyst_owner_a",
      kind: "human",
      ownerId: "owner_a",
    };
    const ownerB: Principal = {
      id: "analyst_owner_b",
      kind: "human",
      ownerId: "owner_b",
    };
    const { app: appA, idea: ideaA } = await seeded(store, ownerA);
    const { app: appB, idea: ideaB } = await seeded(store, ownerB);

    const shownA = appA.recordResurfacingShown(ideaA.id, WINDOW);
    appA.recordResurfacingDecision(ideaA.id, "accepted", WINDOW);
    appB.recordResurfacingShown(ideaB.id, WINDOW);

    assert.equal(resurfaceEvents(store, "owner_a").length, 2);
    assert.equal(resurfaceEvents(store, "owner_b").length, 1);
    assert.equal(
      resurfaceEvents(store, "owner_b").some((event) => event.subject === ideaA.id),
      false,
      "another owner's events are not visible through their log",
    );
    assert.throws(
      () => appB.recordResurfacingDecision(ideaA.id, "accepted", WINDOW),
      (error: unknown) => error instanceof ApplicationNotFoundError,
    );
    assert.notEqual(
      shownA.stable_id,
      resurfacingStableId("owner_b", WINDOW, ideaA.id),
    );
  } finally {
    store.close();
  }
});

test("replay from events reproduces the weekly-digest fixture counts", async () => {
  const store = new Store(":memory:");
  try {
    const app = makeApp(store);
    const first = await ideaFor(app, "soil biosensor for arsenic");
    const second = await ideaFor(app, "water filter for fluoride");
    const third = await ideaFor(app, "paper test for lead");

    const firstShown = app.recordResurfacingShown(first.id, WINDOW);
    app.recordResurfacingDecision(first.id, "accepted", WINDOW);
    app.recordResurfacingShown(second.id, WINDOW);
    app.recordResurfacingDecision(second.id, "ignored", WINDOW);
    app.recordResurfacingShown(third.id, WINDOW);
    const laterShown = app.recordResurfacingShown(first.id, LATER_WINDOW);
    assert.notEqual(firstShown.stable_id, laterShown.stable_id);

    const events = store.listEvents("local");
    assert.deepEqual(
      resurfacingMetrics(events, { digestWindow: WINDOW }),
      {
        shown: 3,
        accepted: 1,
        ignored: 1,
        accept_rate: 0.3333,
        sample_size: 3,
      },
    );
    assert.deepEqual(
      resurfacingMetrics(events, { digestWindow: LATER_WINDOW }),
      {
        shown: 1,
        accepted: 0,
        ignored: 0,
        accept_rate: 0,
        sample_size: 1,
      },
      "a zero-accepted window is reported with its real sample size",
    );
    assert.deepEqual(resurfacingMetrics(events), {
      shown: 4,
      accepted: 1,
      ignored: 1,
      accept_rate: 0.25,
      sample_size: 4,
    });
    assert.deepEqual(
      resurfacingMetrics(events, { digestWindow: WINDOW }),
      resurfacingMetrics(events, { digestWindow: WINDOW }),
      "the replay is deterministic",
    );
    for (const idea of [first, second, third]) {
      assert.equal(store.getIdea(idea.id, "local")?.status, idea.status);
      assert.equal(store.getIdea(idea.id, "local")?.updated_at, idea.updated_at);
    }
  } finally {
    store.close();
  }
});
