/**
 * One table for the ways a request can be wrong before an application error is
 * ever raised: the body was not JSON, the content type was not one we read, the
 * body was too large, a field failed its schema, or something threw that we did
 * not plan for.
 *
 * `#169` AC1 asks for stable codes and for the `500` to stop echoing its message.
 * The Fastify defaults already choose good status codes; what they do not do is
 * name the case in our vocabulary, and their `500` carries the exception's text
 * — which for a store failure is a file path or a lock description the caller has
 * no business reading.
 */

export interface ErrorEnvelope {
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

interface FastifyLikeError {
  code?: unknown;
  statusCode?: unknown;
  validation?: unknown;
  message?: unknown;
}

/** Field paths from a Fastify/Ajv validation error, as `["content"]`. */
function validationDetails(validation: unknown): { path: string; message: string }[] {
  if (!Array.isArray(validation)) return [];
  return validation.map((issue) => {
    const item = (issue ?? {}) as { instancePath?: unknown; params?: unknown; message?: unknown };
    const params = (item.params ?? {}) as { missingProperty?: unknown };
    const path =
      typeof params.missingProperty === "string"
        ? params.missingProperty
        : String(item.instancePath ?? "").replace(/^\//, "").replace(/\//g, ".");
    return { path, message: String(item.message ?? "is invalid") };
  });
}

/**
 * `null` means "not a transport error": the caller's handler owns it, because the
 * application has something specific to say (a 409 for a gate, a 404 for a miss).
 */
export function classifyError(
  error: unknown,
  requestTimeoutMs?: number,
): ErrorEnvelope | null {
  const candidate = (error ?? {}) as FastifyLikeError;
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const status =
    typeof candidate.statusCode === "number" ? candidate.statusCode : undefined;

  if (code === "FST_ERR_CTP_INVALID_JSON_BODY" || code === "FST_ERR_CTP_EMPTY_JSON_BODY") {
    return {
      status: 400,
      code: "MALFORMED_JSON",
      message: "the request body is not valid JSON",
    };
  }
  if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE" || status === 415) {
    return {
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "send application/json",
    };
  }
  if (code === "FST_ERR_CTP_BODY_TOO_LARGE" || status === 413) {
    return {
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: "the request body is larger than this route accepts",
    };
  }
  if (status === 408 || code === "FST_ERR_REQUEST_TIMEOUT") {
    return {
      status: 408,
      code: "REQUEST_TIMEOUT",
      message:
        requestTimeoutMs === undefined
          ? "the request did not finish within its deadline"
          : `the request did not finish within ${String(requestTimeoutMs)} ms`,
    };
  }
  if (code === "FST_ERR_BAD_URL") {
    return {
      status: 400,
      code: "INVALID_URL",
      message: "the request URL is malformed",
    };
  }
  if (candidate.validation !== undefined) {
    const details = validationDetails(candidate.validation);
    return {
      status: 400,
      code: "INVALID_INPUT",
      message: "the request body does not match the route's schema",
      details,
    };
  }
  // Anything else that carries a 4xx is deliberate and keeps its own words; only
  // the unplanned case is rewritten, and it never includes the original message.
  if (status !== undefined && status >= 400 && status < 500) return null;
  return { status: 500, code: "INTERNAL", message: "internal error" };
}
