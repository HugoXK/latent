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
  listFragments(limit?: number): Fragment[];
  listIdeas(): Idea[];
  listClaims(ideaId: string): Claim[];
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
export function documentsFromStore(store: StoreCorpusSource): RetrievalDocument[] {
  const documents: RetrievalDocument[] = [];
  for (const fragment of store.listFragments(STORE_CORPUS_LIMIT)) {
    documents.push({
      id: `fragment:${fragment.id}`,
      title: firstLine(fragment.content),
      text: fragment.content,
      url: `latent://fragment/${fragment.id}`,
      metadata: { source: "fragment", kind: fragment.kind },
      snapshot_hash: hashContent(fragment.content),
    });
  }
  for (const idea of store.listIdeas()) {
    for (const claim of store.listClaims(idea.id)) {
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
  return documents;
}

/**
 * Build the in-process index over the store, or `null` when the store holds
 * nothing to search. `null` is not an error: an empty corpus answers "no
 * evidence", which is the honest answer, not a 5xx (#172).
 */
export async function buildStoreIndex(
  store: StoreCorpusSource,
): Promise<LocalRetrievalIndex | null> {
  const documents = documentsFromStore(store);
  if (documents.length === 0) return null;
  return LocalRetrievalIndex.build(documents);
}
