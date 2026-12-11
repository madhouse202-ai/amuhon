function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export type PrivateDemoModerationInput = {
  scopeType: "author" | "work";
  subjectId: string;
  decision: "ng" | "restore";
  reason: string;
};

export function parsePrivateDemoModerationInput(value: unknown): PrivateDemoModerationInput | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !["scopeType", "subjectId", "decision", "reason"].includes(key))) return null;
  if ((value.scopeType !== "author" && value.scopeType !== "work") || typeof value.subjectId !== "string" ||
      !/^\d{1,12}$/u.test(value.subjectId) || (value.decision !== "ng" && value.decision !== "restore") ||
      typeof value.reason !== "string") return null;
  const reason = value.reason.trim();
  if (reason.length < 1 || reason.length > 500 || /[\u0000-\u001f\u007f]/u.test(reason)) return null;
  return { scopeType: value.scopeType, subjectId: value.subjectId, decision: value.decision, reason };
}
