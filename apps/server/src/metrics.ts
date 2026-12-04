/**
 * #205 AC1/AC2: a process-local metrics registry with a Prometheus text
 * renderer. No client library and no push — one `GET /metrics` reads
 * aggregates only, so any collector can scrape it.
 *
 * Buckets are the card's millisecond ladder. `p95()` reports the smallest
 * bucket whose cumulative count covers the 95th percentile, or `null` when that
 * percentile falls past the last finite bucket: an outlier above 2500 ms is not
 * "2500", and a number that lies is worse than an honest gap.
 */
export const DURATION_BUCKETS_MS = [50, 100, 250, 500, 1000, 2500] as const;

type Labels = Record<string, string>;

const labelKey = (labels: Labels): string =>
  Object.keys(labels)
    .sort()
    .map((name) => `${name}="${labels[name]}"`)
    .join(",");

const renderLabels = (labels: Labels): string => {
  const key = labelKey(labels);
  return key === "" ? "" : `{${key}}`;
};

/** Counters keyed by their rendered label set, so the order is stable. */
class Counter {
  readonly #values = new Map<string, { labels: Labels; value: number }>();

  add(labels: Labels, amount = 1): void {
    const key = labelKey(labels);
    const current = this.#values.get(key);
    if (current === undefined) this.#values.set(key, { labels: { ...labels }, value: amount });
    else current.value += amount;
  }

  lines(name: string, help: string): string[] {
    const out = [`# HELP ${name} ${help}`, `# TYPE ${name} counter`];
    for (const { labels, value } of this.#values.values()) {
      out.push(`${name}${renderLabels(labels)} ${value}`);
    }
    return out;
  }
}

class Histogram {
  readonly #series = new Map<
    string,
    { labels: Labels; counts: number[]; sum: number; count: number }
  >();

  observe(labels: Labels, value: number): void {
    const key = labelKey(labels);
    let series = this.#series.get(key);
    if (series === undefined) {
      series = { labels: { ...labels }, counts: DURATION_BUCKETS_MS.map(() => 0), sum: 0, count: 0 };
      this.#series.set(key, series);
    }
    series.sum += value;
    series.count += 1;
    const bucket = DURATION_BUCKETS_MS.findIndex((bound) => value <= bound);
    // Past the last finite bucket the sample still belongs to the +Inf one,
    // which is `count` itself; no per-series slot is needed for it.
    if (bucket >= 0) series.counts[bucket] = (series.counts[bucket] ?? 0) + 1;
  }

  /** Upper bound of the bucket holding the 95th percentile, or null. */
  p95(labels: Labels): number | null {
    const series = this.#series.get(labelKey(labels));
    if (series === undefined || series.count === 0) return null;
    const rank = Math.ceil(0.95 * series.count);
    let cumulative = 0;
    for (let index = 0; index < series.counts.length; index += 1) {
      cumulative += series.counts[index] ?? 0;
      if (cumulative >= rank) return DURATION_BUCKETS_MS[index] ?? null;
    }
    return null;
  }

  lines(name: string, help: string): string[] {
    const out = [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`];
    for (const { labels, counts, sum, count } of this.#series.values()) {
      let cumulative = 0;
      for (let index = 0; index < DURATION_BUCKETS_MS.length; index += 1) {
        cumulative += counts[index] ?? 0;
        out.push(
          `${name}_bucket${renderLabels({ ...labels, le: String(DURATION_BUCKETS_MS[index]) })} ${cumulative}`,
        );
      }
      out.push(`${name}_bucket${renderLabels({ ...labels, le: "+Inf" })} ${count}`);
      out.push(`${name}_sum${renderLabels(labels)} ${sum}`);
      out.push(`${name}_count${renderLabels(labels)} ${count}`);
    }
    return out;
  }
}

export interface Metrics {
  httpRequest(route: string, status: number, durationMs: number): void;
  modelCall(provider: string, outcome: "ok" | "error"): void;
  retrievalSearch(result: "hit" | "empty" | "invalid"): void;
  render(): string;
  p95(route: string): number | null;
}

export function createMetrics(): Metrics {
  const requests = new Counter();
  const modelCalls = new Counter();
  const searches = new Counter();
  const duration = new Histogram();

  return {
    httpRequest(route, status, durationMs) {
      requests.add({ route, status: String(status) });
      duration.observe({ route }, durationMs);
    },
    modelCall(provider, outcome) {
      modelCalls.add({ provider, outcome });
    },
    retrievalSearch(result) {
      searches.add({ result });
    },
    p95(route) {
      return duration.p95({ route });
    },
    render() {
      return [
        ...requests.lines("http_requests_total", "HTTP requests served, by route and status."),
        ...duration.lines("http_request_duration_ms", "HTTP request duration in milliseconds."),
        ...modelCalls.lines("model_calls_total", "Model calls, by provider and outcome."),
        ...searches.lines("retrieval_searches_total", "Retrieval searches, by result."),
        "",
      ].join("\n");
    },
  };
}
