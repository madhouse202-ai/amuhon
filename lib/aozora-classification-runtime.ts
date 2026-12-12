import { createHash } from "node:crypto";

/**
 * Bump the relevant version whenever its implementation semantics change.
 * Existing assessment snapshots without an exact runtime match are stale and
 * must be regenerated before they can be considered by future cohort flows.
 */
export const AOZORA_COMMERCIAL_RIGHTS_CLASSIFIER_VERSION = "2.0.0";
export const AOZORA_RIGHTS_REVIEW_CLASSIFIER_VERSION = "1.0.0";
export const AOZORA_URL_VALIDATION_VERSION = "2.0.0";

const RULE_MANIFEST = {
  schema: "amuhon-aozora-classification-rules/v1",
  commercialRights: {
    protectedFlag: "any-work-or-person-flag-あり-is-C",
    candidate: "exactly-one-work-flag-none-and-all-person-flags-none-with-no-missing-or-conflicting-rows",
    identity: "complete-work-id-title-contributors-and-book-metadata",
    contributorScope: "coauthor-translation-or-other-role-alone-does-not-change-rights-class",
    unknown: "B",
    technicalIssues: "source-url-validation-is-recorded-as-technical-status-not-rights-class",
  },
  reviewScreening: {
    protectedFlag: "any-work-or-contributor-flag-あり-is-C",
    candidateScope: "one-complete-author-contributor-no-translation-adaptation-or-joint-work",
    sourceUrls: "card-text-and-xhtml-must-pass-current-url-validator",
  },
  urlValidation: {
    protocol: "https-only",
    hosts: ["www.aozora.gr.jp", "aozora.gr.jp"],
    reject: ["redirect", "query", "fragment", "credentials", "non-default-port", "path-traversal"],
    card: "/cards/{catalog-folder}/card{work-id}.html",
    text: "/cards/{catalog-folder}/files/{work-id}_{suffix}.(txt|zip)",
    xhtml: [
      "/cards/{catalog-folder}/files/{work-id}_{suffix}.(html|xhtml)",
      "/cards/{catalog-folder}/files/{work-id}.html (folder must match card and official person ID)",
    ],
    response: "fixed-host-fetch-redirect-error-bounded-size-and-timeout-html-main_text-check",
  },
} as const;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const RULES_SHA256 = createHash("sha256").update(stableJson({
  classifierVersions: {
    commercialRights: AOZORA_COMMERCIAL_RIGHTS_CLASSIFIER_VERSION,
    rightsReview: AOZORA_RIGHTS_REVIEW_CLASSIFIER_VERSION,
    urlValidation: AOZORA_URL_VALIDATION_VERSION,
  },
  rules: RULE_MANIFEST,
})).digest("hex");

export type AozoraClassificationRuntime = {
  schema: "amuhon-aozora-classification-runtime/v1";
  commercialRightsClassifierVersion: string;
  rightsReviewClassifierVersion: string;
  urlValidationVersion: string;
  rulesSha256: string;
};

export function getAozoraClassificationRuntime(): AozoraClassificationRuntime {
  return {
    schema: "amuhon-aozora-classification-runtime/v1",
    commercialRightsClassifierVersion: AOZORA_COMMERCIAL_RIGHTS_CLASSIFIER_VERSION,
    rightsReviewClassifierVersion: AOZORA_RIGHTS_REVIEW_CLASSIFIER_VERSION,
    urlValidationVersion: AOZORA_URL_VALIDATION_VERSION,
    rulesSha256: RULES_SHA256,
  };
}

export function isCurrentAozoraClassificationRuntime(value: unknown): value is AozoraClassificationRuntime {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const runtime = value as Partial<AozoraClassificationRuntime>;
  const current = getAozoraClassificationRuntime();
  return runtime.schema === current.schema &&
    runtime.commercialRightsClassifierVersion === current.commercialRightsClassifierVersion &&
    runtime.rightsReviewClassifierVersion === current.rightsReviewClassifierVersion &&
    runtime.urlValidationVersion === current.urlValidationVersion &&
    runtime.rulesSha256 === current.rulesSha256;
}
