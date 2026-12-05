import type { SearchHit, SearchProvider } from "@latent/core";
import { Bm25Index } from "./bm25.js";
import type { Bm25Options } from "./bm25.js";
import { HashingEmbeddingProvider, cosine } from "./embeddings.js";
import type { EmbeddingProvider } from "./embeddings.js";
import { fuseRanks } from "./rerank.js";
import { tokenize } from "./tokenize.js";

export * from "./bm25.js";
export * from "./embeddings.js";
export * from "./persistent.js";
export * from "./rerank.js";
export * from "./tokenize.js";

export type RetrievalMetadata = Record<
  string,
  string | number | boolean | undefined
>;

export interface RetrievalDocument {
  id: string;
  title: string;
  text: string;
  url: string;
  metadata: RetrievalMetadata;
  snapshot_hash?: string;
}

export interface RetrievalQuery {
  text: string;
  filters?: Record<string, string | number | boolean>;
  limit?: number;
  /** A hit scoring below this is weak evidence, not a hit (#172). */
  minScore?: number;
}

/**
 * Below this a match is weak evidence; `LATENT_RETRIEVAL_MIN_SCORE` overrides.
 *
 * The score is coverage of the query's distinctive vocabulary scaled into
 * [0, 1], so the floor is comparable across corpora and embedding providers;
 * 0.15 means "the document covers about a seventh of what was asked".
 */
export const DEFAULT_MIN_SCORE = 0.15;

export type EvidenceSufficiency = "sufficient" | "weak" | "none";

/**
 * How much evidence a query actually found (#172). `hits` are the matches above
 * the floor, `weak` the ones below it — kept so a caller can say "the corpus
 * mentions this once, weakly" instead of "no evidence" or a false hit.
 */
export interface RetrievalEvidence {
  hits: RetrievalHit[];
  weak: RetrievalHit[];
  no_match: boolean;
  evidence_sufficiency: EvidenceSufficiency;
  /** Ranked candidates thrown away because they name no snapshot (#174). */
  dropped_without_snapshot: number;
}

/** Read the floor from the environment; a malformed value is a refusal, not 0. */
export function minScoreFromEnv(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.LATENT_RETRIEVAL_MIN_SCORE;
  if (raw === undefined || raw.trim() === "") return DEFAULT_MIN_SCORE;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(
      `LATENT_RETRIEVAL_MIN_SCORE must be a number between 0 and 1, got "${raw}"`,
    );
  }
  return value;
}

export interface RetrievalHit {
  id: string;
  title: string;
  url: string;
  snippet: string;
  /**
   * The snapshot the text was read from (#174). A hit without one names text
   * nobody can re-read, so it is dropped rather than returned.
   */
  snapshot_hash: string;
  score: number;
  bm25: number;
  vector: number;
  rerank: number;
  metadata: RetrievalMetadata;
}

export interface LocalRetrievalIndexOptions {
  embedding?: EmbeddingProvider;
  bm25?: Bm25Options;
  /** Maximum candidates from each ranking before fusion. */
  candidateLimit?: number;
  /** Floor below which a match counts as weak evidence; default 0.15. */
  minScore?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 1 ? 1 : value;
}

function snippet(text: string, tokens: string[], maxLength = 200): string {
  if (text.length <= maxLength) return text;
  const lower = text.toLowerCase();
  let index = -1;
  for (const token of tokens) {
    const found = lower.indexOf(token);
    if (found !== -1 && (index === -1 || found < index)) index = found;
  }
  const start = Math.max(0, (index === -1 ? 0 : index) - 60);
  const end = Math.min(text.length, start + maxLength);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${
    end < text.length ? "…" : ""
  }`;
}

/**
 * A deterministic, local hybrid index: BM25, an embedding provider and
 * reciprocal rank fusion. The default embedding is lexical feature hashing;
 * pass `HttpEmbeddingProvider` for a semantic provider.
 */
export class LocalRetrievalIndex implements SearchProvider {
  readonly #documents: Map<string, RetrievalDocument>;
  readonly #bm25: Bm25Index;
  readonly #vectors: Map<string, number[]>;
  readonly #embedding: EmbeddingProvider;
  readonly #candidateLimit: number;
  readonly #minScore: number;
  readonly #tokenSets: Map<string, Set<string>>;
  readonly #documentFrequency: Map<string, number>;

  private constructor(
    documents: Map<string, RetrievalDocument>,
    bm25: Bm25Index,
    vectors: Map<string, number[]>,
    embedding: EmbeddingProvider,
    candidateLimit: number,
    minScore: number,
    tokenSets: Map<string, Set<string>>,
    documentFrequency: Map<string, number>,
  ) {
    this.#documents = documents;
    this.#bm25 = bm25;
    this.#vectors = vectors;
    this.#embedding = embedding;
    this.#candidateLimit = candidateLimit;
    this.#minScore = minScore;
    this.#tokenSets = tokenSets;
    this.#documentFrequency = documentFrequency;
  }

  static async build(
    documents: RetrievalDocument[],
    options: LocalRetrievalIndexOptions = {},
  ): Promise<LocalRetrievalIndex> {
    if (documents.length === 0) {
      throw new Error("at least one retrieval document is required");
    }
    const unique = new Map<string, RetrievalDocument>();
    for (const document of documents) {
      if (unique.has(document.id)) {
        throw new Error(`duplicate retrieval document ${document.id}`);
      }
      unique.set(document.id, document);
    }

    const bm25 = new Bm25Index(
      [...unique.values()].map((document) => ({
        id: document.id,
        tokens: [
          ...tokenize(document.title),
          ...tokenize(document.title),
          ...tokenize(document.text),
        ],
      })),
      options.bm25,
    );

    const embedding = options.embedding ?? new HashingEmbeddingProvider();
    const values = await embedding.embed(
      [...unique.values()].map(
        (document) => `${document.title}\n${document.text}`,
      ),
    );
    if (values.length !== unique.size) {
      throw new Error("embedding provider returned the wrong number of vectors");
    }
    const dimension = values[0]?.length ?? 0;
    if (dimension === 0) {
      throw new Error("embedding vectors must not be empty");
    }
    const vectors = new Map<string, number[]>();
    [...unique.keys()].forEach((id, index) => {
      const vector = values[index];
      if (!vector || vector.length !== dimension) {
        throw new Error(`embedding dimension mismatch for ${id}`);
      }
      vectors.set(id, vector);
    });

    // Which tokens are distinctive, and which document carries which token.
    // A token in most documents ("in", "the" after the stopword list) says
    // nothing about relevance, so it cannot make a document evidence (#172).
    const tokenSets = new Map<string, Set<string>>();
    const documentFrequency = new Map<string, number>();
    const seen = new Map<string, Set<string>>();
    for (const document of unique.values()) {
      const tokens = new Set([
        ...tokenize(document.title),
        ...tokenize(document.text),
      ]);
      tokenSets.set(document.id, tokens);
      for (const token of tokens) {
        if (!seen.has(token)) seen.set(token, new Set());
        seen.get(token)?.add(document.id);
      }
    }
    for (const [token, ids] of seen) documentFrequency.set(token, ids.size);

    return new LocalRetrievalIndex(
      unique,
      bm25,
      vectors,
      embedding,
      options.candidateLimit ?? 50,
      options.minScore ?? minScoreFromEnv(),
      tokenSets,
      documentFrequency,
    );
  }

  /**
   * Assemble an index from documents whose vectors are already known (#171).
   *
   * This is what a reopened persistent index needs: the ranking must be the one
   * `build()` produces, but the corpus must not be embedded again. It is public
   * because the persistent index lives in another module, and it is the only way
   * to enter the class without an embedding call — a caller that wants `build()`
   * keeps using it.
   */
  static fromStored(
    documents: RetrievalDocument[],
    vectors: Map<string, number[]>,
    options: LocalRetrievalIndexOptions = {},
  ): LocalRetrievalIndex {
    if (documents.length === 0) {
      throw new Error("at least one retrieval document is required");
    }
    const unique = new Map<string, RetrievalDocument>();
    for (const document of documents) {
      if (unique.has(document.id)) {
        throw new Error(`duplicate retrieval document ${document.id}`);
      }
      if (!vectors.has(document.id)) {
        throw new Error(`missing vector for ${document.id}`);
      }
      unique.set(document.id, document);
    }
    const bm25 = new Bm25Index(
      [...unique.values()].map((document) => ({
        id: document.id,
        tokens: [
          ...tokenize(document.title),
          ...tokenize(document.title),
          ...tokenize(document.text),
        ],
      })),
      options.bm25,
    );
    const tokenSets = new Map<string, Set<string>>();
    const documentFrequency = new Map<string, number>();
    const seen = new Map<string, Set<string>>();
    for (const document of unique.values()) {
      const tokens = new Set([
        ...tokenize(document.title),
        ...tokenize(document.text),
      ]);
      tokenSets.set(document.id, tokens);
      for (const token of tokens) {
        if (!seen.has(token)) seen.set(token, new Set());
        seen.get(token)?.add(document.id);
      }
    }
    for (const [token, ids] of seen) documentFrequency.set(token, ids.size);
    return new LocalRetrievalIndex(
      unique,
      bm25,
      vectors,
      options.embedding ?? new HashingEmbeddingProvider(),
      options.candidateLimit ?? 50,
      options.minScore ?? minScoreFromEnv(),
      tokenSets,
      documentFrequency,
    );
  }

  async searchDetailed(query: RetrievalQuery): Promise<RetrievalHit[]> {
    return (await this.#rank(query)).hits;
  }

  async #rank(
    query: RetrievalQuery,
  ): Promise<{ hits: RetrievalHit[]; dropped: number }> {
    const tokens = tokenize(query.text);
    // A query of stopwords only asks for nothing; it is not an error (#172).
    if (tokens.length === 0) return { hits: [], dropped: 0 };
    const filters = query.filters ?? {};
    const allowed = new Set(
      [...this.#documents.values()]
        .filter((document) =>
          Object.entries(filters).every(
            ([key, value]) => document.metadata[key] === value,
          ),
        )
        .map((document) => document.id),
    );
    if (allowed.size === 0) return { hits: [], dropped: 0 };

    const lexical = new Map(
      [...this.#bm25.score(tokens)]
        .filter(([id]) => allowed.has(id))
        .sort((left, right) => right[1] - left[1])
        .slice(0, this.#candidateLimit),
    );
    // A provider may embed a query differently from a document (a prefix, an
    // instruction, a different model); the persistent index counts the two
    // separately for exactly that reason (#171).
    const queryVector = this.#embedding.embedQuery
      ? await this.#embedding.embedQuery(query.text)
      : (await this.#embedding.embed([query.text]))[0];
    if (!queryVector) {
      throw new Error("embedding provider returned no query vector");
    }
    const vector = new Map<string, number>();
    for (const id of allowed) {
      const documentVector = this.#vectors.get(id);
      if (documentVector) {
        vector.set(id, cosine(queryVector, documentVector));
      }
    }
    const semantic = new Map(
      [...vector.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, this.#candidateLimit),
    );
    // Every document gets a cosine rank, so an unrelated query would "match"
    // the whole corpus. Only a positive lexical or positive cosine signal is
    // evidence at all; the rest is not a weak hit, it is no hit (#172).
    const lexicalEvidence = new Map([...lexical].filter(([, value]) => value > 0));
    const semanticEvidence = new Map([...semantic].filter(([, value]) => value > 0));
    if (lexicalEvidence.size === 0 && semanticEvidence.size === 0) {
      return { hits: [], dropped: 0 };
    }

    const fused = fuseRanks(lexicalEvidence, semanticEvidence);
    const limit = query.limit ?? 10;
    const documentCount = this.#documents.size;
    // The tokens of this query that the corpus does not use everywhere: a match
    // on "in" is not evidence, a match on "arsenic" is.
    const distinctive = tokens.filter(
      (token) =>
        (this.#documentFrequency.get(token) ?? 0) <= documentCount / 2,
    );
    const meaningful = distinctive.length > 0 ? distinctive : tokens;
    const coverageOf = (id: string): number => {
      const tokenSet = this.#tokenSets.get(id);
      if (!tokenSet) return 0;
      let matched = 0;
      for (const token of meaningful) if (tokenSet.has(token)) matched += 1;
      return matched / meaningful.length;
    };
    const scoreOf = (id: string): number =>
      clamp01(
        coverageOf(id) * (0.5 + 0.5 * clamp01(semanticEvidence.get(id) ?? 0)),
      );
    const ids = [...fused.keys()]
      .map((id) => ({ id, coverage: coverageOf(id), score: scoreOf(id) }))
      .filter((candidate) => candidate.coverage > 0)
      .sort((left, right) => {
        // The page is ordered by the score it reports; fusion and coverage are
        // tie-breakers only, so `hits[i].score >= hits[i + 1].score` holds.
        if (right.score !== left.score) return right.score - left.score;
        const byFusion =
          (fused.get(right.id) ?? 0) - (fused.get(left.id) ?? 0);
        if (byFusion !== 0) return byFusion;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      })
      .map((candidate) => candidate.id);
    // A hit without a snapshot names text nobody can re-read, so it is dropped
    // before the limit is applied: a page of five must not become three (#174).
    const withSnapshot = ids.filter((id) => {
      const document = this.#documents.get(id);
      return typeof document?.snapshot_hash === "string" && document.snapshot_hash.length > 0;
    });
    const dropped = ids.length - withSnapshot.length;
    const page = withSnapshot.slice(0, limit);

    const hits = page.map((id): RetrievalHit => {
      const document = this.#documents.get(id);
      if (!document) throw new Error(`missing retrieval document ${id}`);
      const snapshotHash = document.snapshot_hash;
      if (!snapshotHash) throw new Error(`missing snapshot for ${id}`);
      // Strength, normalised to [0, 1]: how much of the query's distinctive
      // vocabulary this document covers, scaled by how close it is. Coverage
      // alone would rate a document that repeats one query word as strong
      // evidence; similarity alone can be carried by a shared common word.
      const score = scoreOf(id);
      return {
        id,
        title: document.title,
        url: document.url,
        snippet: snippet(document.text, tokens),
        score,
        bm25: lexical.get(id) ?? 0,
        vector: semantic.get(id) ?? 0,
        rerank: fused.get(id) ?? 0,
        metadata: document.metadata,
        snapshot_hash: snapshotHash,
      };
    });
    return { hits, dropped };
  }

  /**
   * Search and classify what was found (#172): the hits above the floor, the
   * weak ones below it, and whether there was no evidence at all.
   */
  async searchEvidence(query: RetrievalQuery): Promise<RetrievalEvidence> {
    const minScore = query.minScore ?? this.#minScore;
    const { hits: found, dropped } = await this.#rank(query);
    const hits: RetrievalHit[] = [];
    const weak: RetrievalHit[] = [];
    for (const hit of found) {
      if (hit.score >= minScore) hits.push(hit);
      else weak.push(hit);
    }
    return {
      hits,
      weak,
      no_match: hits.length === 0,
      evidence_sufficiency:
        hits.length > 0 ? "sufficient" : weak.length > 0 ? "weak" : "none",
      dropped_without_snapshot: dropped,
    };
  }

  /** The floor this index applies when a query does not name one. */
  get minScore(): number {
    return this.#minScore;
  }

  /**
   * The port-compatible call: only evidence at or above the floor is returned,
   * so a query the corpus says nothing about answers with an empty page (#172).
   * `searchDetailed` is the raw ranking; `searchEvidence` keeps the weak ones.
   */
  async search(
    query: string,
    limitOrOptions: number | { limit?: number; minScore?: number } = 10,
  ): Promise<SearchHit[]> {
    const options =
      typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;
    const minScore = options.minScore ?? this.#minScore;
    const { hits } = await this.#rank({ text: query, limit: options.limit ?? 10 });
    return hits
      .filter((hit) => hit.score >= minScore)
      .map((hit) => ({
        id: hit.id,
        title: hit.title,
        url: hit.url,
        snippet: hit.snippet,
      }));
  }
}

export * from "./corpus.js";

export * from "./store-corpus.js";
