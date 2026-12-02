export type ReportReason = "spam" | "abuse" | "inappropriate" | "impersonation" | "other" | "duplicate";
export type ReportOk = { ok: true };

export type SuspendResult = { suspended: boolean };
