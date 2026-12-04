/**
 * #205 AC5: SLO readings for an operator. The counters live inside the server
 * process, so this module reads the scrape the server already exposes and turns
 * it into the four numbers the card names. Nothing here invents a sample: a
 * series that was never observed yields `null`, not zero.
 *
 * p95 uses the histogram's buckets: the smallest `le` whose cumulative count
 * covers the 95th percentile of all routes. When that percentile falls past the
 * last finite bucket the answer is `null` — the same rule the server's own
 * `p95()` applies, so the two cannot disagree about what "above 2500 ms" means.
 */

export interface SloReading {
  window: { scraped_at: string };
  requests: number;
  availability: number | null;
  error_rate: number | null;
  p95_ms: number | null;
  cost_cny: number;
  targets: { availability: number; error_rate: number; p95_ms: number; cost_cny: number };
}

export interface MetricsSample {
  route: string;
  status: number;
  count: number;
}

const LINE = /^([a-zA-Z_][a-zA-Z0-9_]*)(?:\{([^}]*)\})? (\d+(?:\.\d+)?)$/;

function labels(raw: string | undefined): Record<string, string> {
  if (raw === undefined) return {};
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const match = /^([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"$/.exec(pair.trim());
    if (match !== null) out[match[1] as string] = (match[2] as string).replace(/\\"/g, '"');
  }
  return out;
}

/** Only aggregate series are read; a malformed line is skipped, not guessed. */
export function parseMetrics(text: string): {
  requests: MetricsSample[];
  buckets: Array<{ route: string; le: string; count: number }>;
} {
  const requests: MetricsSample[] = [];
  const buckets: Array<{ route: string; le: string; count: number }> = [];
  for (const line of text.split("\n")) {
    const match = LINE.exec(line.trim());
    if (match === null) continue;
    const name = match[1] as string;
    const values = labels(match[2]);
    const count = Number(match[3]);
    if (name === "http_requests_total") {
      requests.push({
        route: values.route ?? "",
        status: Number(values.status ?? 0),
        count,
      });
    } else if (name === "http_request_duration_ms_bucket") {
      buckets.push({ route: values.route ?? "", le: values.le ?? "", count });
    }
  }
  return { requests, buckets };
}

const SLO_TARGETS = {
  availability: 0.995,
  error_rate: 0.005,
  p95_ms: 2500,
  cost_cny: 200,
} as const;

export function computeSlo(
  text: string,
  costCny: number,
  scrapedAt: string,
): SloReading {
  const { requests, buckets } = parseMetrics(text);
  // `/metrics` itself is excluded from the server's counter, but a scrape of an
  // older build may still carry it; drop it so a reading is comparable.
  const served = requests.filter((sample) => sample.route !== "/metrics");
  const total = served.reduce((sum, sample) => sum + sample.count, 0);
  const failures = served
    .filter((sample) => sample.status >= 500)
    .reduce((sum, sample) => sum + sample.count, 0);
  const clientErrors = served
    .filter((sample) => sample.status >= 400 && sample.status < 500)
    .reduce((sum, sample) => sum + sample.count, 0);

  const routeTotals = new Map<string, number>();
  for (const sample of served) {
    routeTotals.set(sample.route, (routeTotals.get(sample.route) ?? 0) + sample.count);
  }
  const rank = (count: number): number => Math.ceil(0.95 * count);
  let p95: number | null = null;
  for (const [route, routeCount] of routeTotals) {
    const series = buckets
      .filter((bucket) => bucket.route === route)
      .map((bucket) => ({ le: bucket.le === "+Inf" ? Infinity : Number(bucket.le), count: bucket.count }))
      .sort((a, b) => a.le - b.le);
    if (series.length === 0) continue;
    const wanted = rank(routeCount);
    let cumulative = 0;
    let value: number | null = null;
    for (const bucket of series) {
      cumulative = bucket.count;
      if (cumulative >= wanted) {
        value = Number.isFinite(bucket.le) ? bucket.le : null;
        break;
      }
    }
    // The slowest route sets the SLO, and `null` (past the last bucket) wins
    // over any number because the true p95 could be arbitrarily larger.
    if (value === null) {
      p95 = null;
      break;
    }
    p95 = p95 === null ? value : Math.max(p95, value);
  }

  return {
    window: { scraped_at: scrapedAt },
    requests: total,
    availability: total === 0 ? null : (total - failures) / total,
    error_rate: total === 0 ? null : (failures + clientErrors) / total,
    p95_ms: total === 0 ? null : p95,
    cost_cny: costCny,
    targets: { ...SLO_TARGETS },
  };
}
