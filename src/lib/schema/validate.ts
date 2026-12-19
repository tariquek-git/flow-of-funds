import { FlowOfFundsSchema, FlowRequestBoundsSchema, type FlowOfFunds } from "./flow";

export type ValidationResult =
  | { ok: true; flow: FlowOfFunds }
  | { ok: false; errors: string[] };

export function validateFlow(candidate: unknown): ValidationResult {
  const result = FlowOfFundsSchema.safeParse(candidate);
  if (result.success) return { ok: true, flow: result.data };
  return {
    ok: false,
    errors: result.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    ),
  };
}

/**
 * Validate a CLIENT-SUPPLIED flow at the API boundary: the full structural
 * schema plus the size bounds in FlowRequestBoundsSchema (security review H3).
 * Use this for request payloads, never for model output.
 */
export function validateRequestFlow(candidate: unknown): ValidationResult {
  const bounds = FlowRequestBoundsSchema.safeParse(candidate);
  if (!bounds.success) {
    return {
      ok: false,
      errors: bounds.error.issues.map(
        (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
      ),
    };
  }
  return validateFlow(candidate);
}
