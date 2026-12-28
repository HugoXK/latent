import assert from "node:assert/strict";
import test from "node:test";
import type { Idea, ReplayCase } from "@latent/core";
import { createReplayCollisionDetector } from "../src/replay-collision.js";

function replayCase(priorArt: unknown[]): ReplayCase {
  return { prior_art: priorArt } as unknown as ReplayCase;
}

function idea(...statements: string[]): Idea {
  return { hypotheses: statements.map((statement, index) => ({ id: `hyp_${index}`, statement })) } as unknown as Idea;
}

function prior(id: string, mechanism: string) {
  return { id, title: id, url: "https://example.org", mechanism, interface: "interface" };
}

const detector = createReplayCollisionDetector();

test("hypotheses map to mechanisms and hits dedupe by kind:prior id", async () => {
  const hits = await detector.detect({
    case: replayCase([
      prior("pa_one", "colorimetric"),
      prior("pa_two", "colorimetric"),
      prior("pa_missing", ""),
    ]),
    idea: idea("colorimetric", "colorimetric", "unrelated"),
  });

  assert.deepEqual(hits.map((hit) => [hit.kind, hit.prior_art_id]), [
    ["interface", "pa_one"],
    ["interface", "pa_two"],
  ]);
  assert.equal(new Set(hits.map((hit) => hit.id)).size, hits.length);
});

test("empty prior art and a prior without a mechanism produce no hit", async () => {
  assert.deepEqual(
    await detector.detect({ case: replayCase([]), idea: idea("colorimetric") }),
    [],
  );
  assert.deepEqual(
    await detector.detect({
      case: replayCase([prior("pa_missing", "")]),
      idea: idea("colorimetric"),
    }),
    [],
  );
});
test("removing or mutating labels does not change detections", async () => {
  const input = idea("colorimetric");
  const labelled = {
    ...replayCase([prior("pa_one", "colorimetric")]),
    collisions: [{ id: "labelled", kind: "mechanism", prior_art_id: "pa_one", note: "x" }],
    expected_candidates: [{ id: "cand_label", statement: "colorimetric", mechanism: "colorimetric", interface: "", host: "", readout: "" }],
  } as ReplayCase;
  const baseline = await detector.detect({ case: labelled, idea: input });
  (labelled as { collisions?: unknown }).collisions = [{ id: "mutated", kind: "interface", prior_art_id: "pa_two", note: "y" }];
  (labelled as { expected_candidates?: unknown }).expected_candidates = [{ id: "cand_other", statement: "unrelated", mechanism: "unrelated", interface: "", host: "", readout: "" }];
  assert.deepEqual(await detector.detect({ case: labelled, idea: input }), baseline);
  delete (labelled as { collisions?: unknown }).collisions;
  delete (labelled as { expected_candidates?: unknown }).expected_candidates;
  assert.deepEqual(await detector.detect({ case: labelled, idea: input }), baseline);
});
