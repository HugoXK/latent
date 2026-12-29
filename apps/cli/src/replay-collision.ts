import type { Idea, ReplayCase, ReplayCollision } from "@latent/core";
import { collisionReport, graphFromPriorArt } from "@latent/novelty";

/**
 * Replay prior art has no host/readout, so those axes stay unknown and a
 * matching mechanism becomes an `interface` hit, never a fabricated
 * `mechanism` hit. Labels are never read here.
 */
export function createReplayCollisionDetector() {
  return {
    async detect({
      case: replay,
      idea,
    }: {
      case: ReplayCase;
      idea: Idea;
    }): Promise<ReplayCollision[]> {
      const graph = graphFromPriorArt(
        replay.prior_art.map((prior) => ({
          id: prior.id,
          label: prior.title,
          mechanism: prior.mechanism,
          interface: prior.interface,
          host: "",
          readout: "",
          url: prior.url,
        })),
      );
      const hits = new Map<string, ReplayCollision>();
      for (const hypothesis of idea.hypotheses) {
        const { hits: found } = collisionReport(
          {
            id: hypothesis.id,
            mechanism: hypothesis.statement,
            interface: "",
            host: "",
            readout: "",
          },
          graph,
        );
        for (const hit of found) {
          const key = `${hit.kind}:${hit.prior_id}`;
          if (hits.has(key)) continue;
          hits.set(key, {
            id: `col_${hit.kind}-${hits.size + 1}`,
            kind: hit.kind,
            prior_art_id: hit.prior_id,
            note: hit.note,
          });
        }
      }
      return [...hits.values()];
    },
  };
}
