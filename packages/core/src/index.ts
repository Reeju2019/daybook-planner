import type { Job, JobKind, JobStage, Task } from "./types.js";
import { isValidIsoDate, parseValidDateMs } from "./time.js";
export * from "./types.js";
export * from "./time.js";
export * from "./recurrence.js";
export * from "./planner.js";
export * from "./sleep.js";
export * from "./parser.js";
export * from "./learning.js";
export * from "./chat.js";
export { companiesWithNews } from "./job-questions.js";
export * from "./natural-time.js";
export * from "./follow-up.js";
export * from "./sync.js";
export * from "./watch.js";
export * from "./steps.js";
export * from "./body.js";
export * from "./region.js";
export * from "./places.js";
export * from "./email.js";
export * from "./letter.js";
export * from "./lights.js";
export * from "./sheet-import.js";
export * from "./xlsx.js";
export * from "./learn.js";
export * from "./money.js";
export * from "./income.js";
export * from "./outings.js";
export * from "./errands.js";
export * from "./trips.js";
export * from "./away.js";
export * from "./phone.js";
export * from "./habits.js";
export * from "./ai-model.js";

function parseJobDateMs(value: string): number {
  if (isValidIsoDate(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day).getTime();
  }
  return Date.parse(value);
}

export function isSafeHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function detectJobDuplicate(
  jobs: Job[],
  company: string,
  role: string,
): Job | undefined {
  const norm = (value: string) =>
    value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
  return jobs.find(
    (job) =>
      norm(job.company) === norm(company) && norm(job.role) === norm(role),
  );
}

export function changeJobStage(job: Job, stage: JobStage, at: string): Job {
  return { ...job, stage, history: [...job.history, { stage, at }] };
}

export function computeJobStats(
  jobs: Job[],
  kind: JobKind,
  nowMs = Date.now(),
): {
  appliedThisWeek: number;
  waiting: number;
  replies: number;
  interviews: number;
} {
  const scoped = jobs.filter((job) => job.kind === kind);
  const weekMs = 7 * 86400000;
  // The screen's clock moves in steps, so something recorded just now can be a little ahead of it.
  const inWeek = (at: number) => nowMs - at > -5 * 60_000 && nowMs - at < weekMs;
  const appliedThisWeek = scoped.filter((job) => {
    const hasApplied =
      job.stage === "applied" ||
      job.stage === "interview" ||
      job.stage === "offer" ||
      job.stage === "rejected" ||
      job.history.some((entry) => entry.stage === "applied");
    if (!hasApplied) return false;
    const explicitDate =
      job.kind === "phd" ? (job.phdSentAt ?? job.appliedAt) : job.appliedAt;
    if (explicitDate) {
      const at = parseJobDateMs(explicitDate);
      if (Number.isFinite(at)) return inWeek(at);
    }
    return job.history.some((entry) => {
      if (entry.stage !== "applied") return false;
      const at = Date.parse(entry.at);
      return Number.isFinite(at) && inWeek(at);
    });
  }).length;
  const waiting = scoped.filter((job) => job.stage === "applied").length;
  const interviews = scoped.filter(
    (job) => job.stage === "interview" || job.stage === "offer",
  ).length;
  const replies = scoped.filter(
    (job) =>
      job.stage === "interview" ||
      job.stage === "offer" ||
      job.stage === "rejected" ||
      Boolean(job.phdReply?.trim()),
  ).length;
  return { appliedThisWeek, waiting, replies, interviews };
}

export function parseJobText(
  text: string,
): Pick<
  Job,
  "company" | "role" | "place" | "salary" | "link" | "deadline" | "source" | "notes"
> {
  const rawLink = text.match(/https?:\/\/\S+/)?.[0];
  const trimmedLink = rawLink?.replace(/[.,;)\]]+$/, "");
  const link =
    trimmedLink && isSafeHttpUrl(trimmedLink) ? trimmedLink : undefined;
  const salary = text.match(
    /(?:[$€£]\s?\d[\d,.]*(?:\s?[-–]\s?[$€£]?\d[\d,.]*)?(?:\s*(?:per|\/|a)\s*(?:year|month|hour|annum|hr))?)/i,
  )?.[0];
  const place = text.match(/(?:location|place)\s*:\s*([^\n,]+)/i)?.[1]?.trim();
  const company = text.match(/company\s*:\s*([^\n]+)/i)?.[1]?.trim() ?? "";
  const role =
    text.match(/(?:role|title|position)\s*:\s*([^\n]+)/i)?.[1]?.trim() ?? "";
  const source = text.match(/source\s*:\s*([^\n]+)/i)?.[1]?.trim();
  const rawDeadline = text.match(/deadline\s*:\s*([^\n]+)/i)?.[1]?.trim();
  let deadline: string | undefined;
  if (rawDeadline) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDeadline)) {
      deadline = isValidIsoDate(rawDeadline) ? rawDeadline : undefined;
    } else {
      const parsed = parseValidDateMs(rawDeadline);
      if (parsed !== null) {
        if (/Z$|[+-]\d{2}:?\d{2}$/i.test(rawDeadline)) {
          deadline = new Date(parsed).toISOString().slice(0, 10);
        } else {
          const date = new Date(parsed);
          const y = date.getFullYear();
          const m = String(date.getMonth() + 1).padStart(2, "0");
          const d = String(date.getDate()).padStart(2, "0");
          deadline = `${y}-${m}-${d}`;
        }
      }
    }
  }
  return {
    company,
    role,
    ...(place ? { place } : {}),
    ...(salary ? { salary } : {}),
    ...(link ? { link } : {}),
    ...(deadline ? { deadline } : {}),
    ...(source ? { source } : {}),
    notes: text.trim(),
  };
}
export function makeTask(title: string, minutes = 30): Task {
  return {
    id: crypto.randomUUID(),
    kind: "task",
    title: title.trim(),
    minutes: Math.max(1, minutes),
    priority: 2,
    done: false,
    dependsOn: [],
    createdAt: new Date().toISOString(),
  };
}
export * from "./assistant.js";
export * from "./day-plan.js";
export * from "./sure-reminders.js";
export * from "./everyday-wording.js";
export * from "./study.js";
export * from "./visits.js";
export * from "./together.js";
