import { hashContent } from "@latent/core";
import type { Claim, Fragment, Idea } from "@latent/core";
import { LocalRetrievalIndex } from "./index.js";
import type { RetrievalDocument } from "./index.js";

/**
 * The slice of the store this builder reads (#172). It is structural on
 * purpose: `@latent/retrieval` must not depend on `@latent/store`, so the
 * caller passes the store it already has and the shape is checked here.
 */
export interface StoreCorpusSource {
  listFragments(ownerId: string, limit?: number): Fragment[];
  listIdeas(ownerId: string): Idea[];
  listClaims(ideaId: string, ownerId: string): Claim[];
}

/**
 * How many fragments one index build reads. The card's assumption A1 is that
 * the corpus is small enough to rebuild in process; this cap is the point where
 * that assumption is checked instead of silently ignored — a corpus past it is
 * a signal for the persistent index (#171), not something to page through.
 */
export const STORE_CORPUS_LIMIT = 200;

function firstLine(text: string, limit = 80): string {
  const line = (text.split("\n")[0] ?? "").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/**
 * The corpus a person can already see: their fragments and the claims attached
 * to their ideas. The query is answered from what the store holds — no vertical
 * pack, no crawl, no network — which is what "personal evidence" means here.
 *
 * A document needs a `snapshot_hash` to survive ranking (#174); for text the
 * store holds directly, the hash of that text is the snapshot it names.
 */
export function documentsFromStore(
  store: StoreCorpusSource,
  ownerId: string,
): {
  documents: RetrievalDocument[];
  truncated: boolean;
} {
  const documents: RetrievalDocument[] = [];
  // #356: read one past the cap so the cut is declared instead of inferred
  // later. `listFragments` orders by recency, so the rows past the cap are the
  // oldest ones and the signal is deterministic, not a race.
  const rows = store.listFragments(ownerId, STORE_CORPUS_LIMIT + 1);
  const truncated = rows.length > STORE_CORPUS_LIMIT;
  for (const fragment of rows.slice(0, STORE_CORPUS_LIMIT)) {
    documents.push({
      id: `fragment:${fragment.id}`,
      title: firstLine(fragment.content),
      text: fragment.content,
      url: `latent://fragment/${fragment.id}`,
      metadata: { source: "fragment", kind: fragment.kind },
      snapshot_hash: hashContent(fragment.content),
    });
  }
  for (const idea of store.listIdeas(ownerId)) {
    for (const claim of store.listClaims(idea.id, ownerId)) {
      documents.push({
        id: `claim:${claim.id}`,
        title: firstLine(claim.text),
        text: claim.text,
        url: `latent://claim/${claim.id}`,
        metadata: { source: "claim", idea_id: idea.id, status: claim.status },
        snapshot_hash: hashContent(claim.text),
      });
    }
  }
  return { documents, truncated };
}

/**
 * Build the in-process index over the store, or `null` when the store holds
 * nothing to search. `null` is not an error: an empty corpus answers "no
 * evidence", which is the honest answer, not a 5xx (#172). `truncated` says
 * whether the store held more fragments than the cap, so a caller can tell
 * "nothing matched in what we read" from "nothing matched anywhere" (#356).
 */
export async function buildStoreIndex(
  store: StoreCorpusSource,
  ownerId: string,
): Promise<{
  index: LocalRetrievalIndex | null;
  truncated: boolean;
}> {
  const { documents, truncated } = documentsFromStore(store, ownerId);
  if (documents.length === 0) return { index: null, truncated: false };
  return { index: await LocalRetrievalIndex.build(documents), truncated };
}
