import { canonicalize } from "./canon.js";
import { highConfidenceHits } from "./blast.js";
import type { SequenceHit } from "./blast.js";
import type { NoveltyGraph } from "./graph.js";
import type {
  CandidateMechanism,
  CollisionEvidence,
  CollisionHit,
  CollisionReport,
} from "./types.js";
import type { NoveltyNode } from "./types.js";

/**
 * Collision semantics (#177):
 *
 * - A tuple axis is `unknown` unless **both** sides state it. Unknown is not
 *   equality: two absences are not evidence of a shared interface, and an axis
 *   only the candidate states cannot make a prior "the same".
 * - `matched` says a prior carries the same mechanism. `blocks` says that fact
 *   alone blocks the candidate. A hit never blocks on an unknown axis.
 * - Every hit names its evidence; a hit with neither a snapshot hash nor a span
 *   is marked `unverified` instead of being dropped or trusted.
 */

const TUPLE_AXES = ["interface", "host", "readout", "substrate"] as const;
type TupleAxis = (typeof TUPLE_AXES)[number];

const AXIS_BY_KIND: Record<string, TupleAxis> = {
  host: "host",
  readout: "readout",
  substrate: "substrate",
};

function stringProperty(
  node: NoveltyNode,
  key: string,
): string | undefined {
  const value = node.properties?.[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A value the record actually states; blank is unknown, not empty. */
function stated(value: string | undefined): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function priorFromNode(
  node: NoveltyNode,
): CandidateMechanism & { label: string } {
  return {
    mechanism: stringProperty(node, "mechanism") ?? "",
    interface: stringProperty(node, "interface") ?? "",
    host: stringProperty(node, "host") ?? "",
    readout: stringProperty(node, "readout") ?? "",
    substrate: stringProperty(node, "substrate"),
    sequence_hash: stringProperty(node, "sequence_hash"),
    label: node.label,
  };
}

function evidenceFor(node: NoveltyNode): CollisionEvidence {
  const snapshot_hash = stringProperty(node, "snapshot_hash");
  const span = stringProperty(node, "span") ?? stringProperty(node, "url");
  return {
    prior_id: node.id,
    ...(snapshot_hash ? { snapshot_hash } : {}),
    ...(span ? { span } : {}),
  };
}

function withEvidence(
  hit: Omit<CollisionHit, "evidence" | "unverified">,
  evidence: CollisionEvidence,
): CollisionHit {
  return {
    ...hit,
    evidence,
    ...(evidence.snapshot_hash || evidence.span ? {} : { unverified: true }),
  };
}

function projectHits(
  candidate: CandidateMechanism,
  node: NoveltyNode,
  hits: CollisionHit[],
): void {
  const prior = priorFromNode(node);

  // A sequence hash needs no mechanism: the same part is the same part.
  if (
    stated(candidate.sequence_hash) &&
    stated(prior.sequence_hash) &&
    candidate.sequence_hash === prior.sequence_hash
  ) {
    hits.push(
      withEvidence(
        {
          kind: "sequence",
          prior_id: node.id,
          prior_label: node.label,
          severity: "high",
          note: "the prior carries the candidate's sequence hash",
          matched: false,
          blocks: true,
          matched_axes: ["sequence"],
        },
        evidenceFor(node),
      ),
    );
  }

  // A prior that does not state a mechanism cannot collide on one.
  if (!stated(prior.mechanism)) return;

  const tuple = canonicalize(candidate);
  const priorTuple = canonicalize(prior);
  if (tuple.mechanism !== priorTuple.mechanism) return;

  const candidateStated: Record<TupleAxis, boolean> = {
    interface: stated(candidate.interface),
    host: stated(candidate.host),
    readout: stated(candidate.readout),
    substrate: stated(candidate.substrate),
  };
  const priorStated: Record<TupleAxis, boolean> = {
    interface: stated(prior.interface),
    host: stated(prior.host),
    readout: stated(prior.readout),
    substrate: stated(prior.substrate),
  };

  const matchedAxes: string[] = ["mechanism"];
  const different: TupleAxis[] = [];
  const unknown: TupleAxis[] = [];
  // AC4: blocking rests on the mechanism plus the three core axes. Substrate
  // is optional, so one side stating it must not weaken the verdict — the
  // more specific the candidate, the less it could ever be blocked otherwise
  // (review finding 2).
  for (const axis of TUPLE_AXES) {
    if (axis === "substrate") continue;
    if (!candidateStated[axis] || !priorStated[axis]) {
      unknown.push(axis);
      continue;
    }
    if (tuple[axis] === priorTuple[axis]) matchedAxes.push(axis);
    else different.push(axis);
  }
  let substrateNote = "";
  if (candidateStated.substrate && priorStated.substrate) {
    if (tuple.substrate === priorTuple.substrate) matchedAxes.push("substrate");
    else substrateNote = "; substrate differs, which is optional";
  } else if (candidateStated.substrate || priorStated.substrate) {
    substrateNote = "; substrate is stated on one side only, which is optional";
  }

  const list = (axes: readonly string[]): string => axes.join(", ");
  if (different.length === 0 && unknown.length === 0) {
    hits.push(
      withEvidence(
        {
          kind: "mechanism",
          prior_id: node.id,
          prior_label: node.label,
          severity: "high",
          note: `the mechanism and every core axis collide${substrateNote}`,
          matched: true,
          blocks: true,
          matched_axes: matchedAxes,
        },
        evidenceFor(node),
      ),
    );
    return;
  }
  const note =
    (different.length > 0
      ? `mechanism collides; the interface differs on ${list(different)}`
      : `mechanism collides; ${list(unknown)} is unknown, so identity cannot be claimed`) +
    substrateNote;
  hits.push(
    withEvidence(
      {
        kind: "interface",
        prior_id: node.id,
        prior_label: node.label,
        severity: "medium",
        note,
        matched: true,
        blocks: false,
        matched_axes: matchedAxes,
      },
      evidenceFor(node),
    ),
  );
}

function typedNodeHit(
  candidate: CandidateMechanism,
  node: NoveltyNode,
  hits: CollisionHit[],
): void {
  if (node.kind === "mechanism") {
    const priorMechanism = stringProperty(node, "mechanism") ?? node.label;
    if (!stated(candidate.mechanism) || !stated(priorMechanism)) return;
    if (
      canonicalize(candidate).mechanism !==
      canonicalize({ ...candidate, mechanism: priorMechanism }).mechanism
    ) {
      return;
    }
    hits.push(
      withEvidence(
        {
          kind: "interface",
          prior_id: node.id,
          prior_label: node.label,
          severity: "medium",
          note: "a mechanism node carries the candidate's mechanism; its interface is not stated",
          matched: true,
          blocks: false,
          matched_axes: ["mechanism"],
        },
        evidenceFor(node),
      ),
    );
    return;
  }

  if (node.kind === "part") {
    const priorHash = stringProperty(node, "sequence_hash");
    if (
      stated(candidate.sequence_hash) &&
      priorHash !== undefined &&
      candidate.sequence_hash === priorHash
    ) {
      hits.push(
        withEvidence(
          {
            kind: "sequence",
            prior_id: node.id,
            prior_label: node.label,
            severity: "high",
            note: "the part carries the candidate's sequence hash",
            matched: false,
            blocks: true,
            matched_axes: ["sequence"],
          },
          evidenceFor(node),
        ),
      );
    }
    return;
  }

  const axis = AXIS_BY_KIND[node.kind];
  if (axis === undefined) return;
  const value = candidate[axis];
  const priorValue = stringProperty(node, axis) ?? node.label;
  if (!stated(value) || !stated(priorValue)) return;
  const same =
    canonicalize({ ...candidate, [axis]: priorValue } as CandidateMechanism)[
      axis
    ] === canonicalize(candidate)[axis];
  if (!same) return;
  hits.push(
    withEvidence(
      {
        kind: "interface",
        prior_id: node.id,
        prior_label: node.label,
        severity: "medium",
        note: `the same ${axis} is already used by this prior`,
        matched: false,
        blocks: false,
        matched_axes: [axis],
      },
      evidenceFor(node),
    ),
  );
}

export interface CollisionOptions {
  /** BLAST hits for the candidate's sequence (the adapter's output). */
  sequenceHits?: SequenceHit[];
}

function sequenceHitsFromBlast(
  candidate: CandidateMechanism,
  sequenceHits: readonly SequenceHit[],
  out: CollisionHit[],
): void {
  const strong = highConfidenceHits([...sequenceHits]);
  for (const hit of strong) {
    // A BLAST tabular line names the subject; it carries nothing about that
    // subject's own record. Hashing the candidate's sequence here would claim
    // prior evidence that was never checked (review finding 1), so the hit is
    // reported with `unverified: true` until the prior states its own span.
    const evidence: CollisionEvidence = { prior_id: hit.part_id };
    out.push(
      withEvidence(
        {
          kind: "sequence",
          prior_id: hit.part_id,
          prior_label: hit.description || hit.part_id,
          severity: "high",
          note: `BLAST aligns the candidate to this part at ${(hit.identity * 100).toFixed(1)}% identity over ${(hit.coverage * 100).toFixed(0)}% coverage`,
          matched: false,
          blocks: true,
          matched_axes: ["sequence"],
        },
        evidence,
      ),
    );
  }
}

function dedupe(hits: CollisionHit[]): CollisionHit[] {
  const byKey = new Map<string, CollisionHit>();
  for (const hit of hits) {
    const key = `${hit.kind}:${hit.prior_id}`;
    const seen = byKey.get(key);
    if (!seen) {
      byKey.set(key, hit);
      continue;
    }
    const mergedEvidence: CollisionEvidence = {
      ...seen.evidence,
      ...(seen.evidence.snapshot_hash || seen.evidence.span
        ? {}
        : {
            ...(hit.evidence.snapshot_hash
              ? { snapshot_hash: hit.evidence.snapshot_hash }
              : {}),
            ...(hit.evidence.span ? { span: hit.evidence.span } : {}),
          }),
    };
    byKey.set(key, {
      ...seen,
      severity:
        seen.severity === "high" || hit.severity === "high" ? "high" : "medium",
      blocks: seen.blocks || hit.blocks,
      matched: seen.matched || hit.matched,
      matched_axes: [...new Set([...seen.matched_axes, ...hit.matched_axes])],
      evidence: mergedEvidence,
      ...(mergedEvidence.snapshot_hash || mergedEvidence.span
        ? { unverified: undefined }
        : { unverified: true }),
    });
  }
  return [...byKey.values()];
}

export function findCollisions(
  candidate: CandidateMechanism,
  graph: NoveltyGraph,
  options: CollisionOptions = {},
): CollisionHit[] {
  const hits: CollisionHit[] = [];
  for (const node of graph.nodes()) {
    if (node.kind === "project") projectHits(candidate, node, hits);
    else typedNodeHit(candidate, node, hits);
  }
  sequenceHitsFromBlast(candidate, options.sequenceHits ?? [], hits);
  return dedupe(hits);
}

export function collisionReport(
  candidate: CandidateMechanism,
  graph: NoveltyGraph,
  options: CollisionOptions = {},
): CollisionReport {
  const hits = findCollisions(candidate, graph, options);
  const mechanism = hits.filter((hit) => hit.kind === "mechanism").length;
  const sequence = hits.filter((hit) => hit.kind === "sequence").length;
  const iface = hits.filter((hit) => hit.kind === "interface").length;
  const blocking = hits.filter((hit) => hit.blocks).length;
  const verdict =
    blocking > 0 ? "blocked" : iface > 0 ? "interface" : "novel";
  const noveltyArgument =
    verdict === "blocked"
      ? "The mechanism and interface collide with prior work; change the mechanism or kill it."
      : verdict === "interface"
        ? "The mechanism is known; argue novelty in the interface (host, readout, sample or quantification)."
        : "No mechanism or interface collision was found in the indexed prior art; confirm the corpus covers the domain.";

  return {
    candidate,
    hits,
    mechanism_collisions: mechanism,
    interface_whitespace: iface,
    sequence_collisions: sequence,
    verdict,
    novelty_argument: noveltyArgument,
  };
}
