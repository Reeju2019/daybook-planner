import { describe, expect, it } from "vitest";
import { companiesWithNews, parseChatAction, parseWithFallbackDetailed, validateChatAction, type Job, type JobStage } from "./index.js";

const now = new Date("2026-12-29T09:00:00Z");
const read = (text: string) => parseChatAction(text, now, [], [], "Europe/Berlin", []);

describe("questions about applications", () => {
  it.each([
    ["which companies rejected me?", "rejected"],
    ["Which companies have rejected me", "rejected"],
    ["who rejected me?", "rejected"],
    ["who has rejected my application?", "rejected"],
    ["how many companies turned me down?", "rejected"],
    ["has anyone rejected me?", "rejected"],
    ["who's rejected me", "rejected"],
    ["whos rejected me", "rejected"],
    ["which of them rejected me", "rejected"],
    ["tell me who rejected me", "rejected"],
    ["can you show me which companies rejected me?", "rejected"],
    ["list companies that rejected me", "rejected"],
    ["who just rejected me", "rejected"],
    ["did anyone reject me?", "rejected"],
    ["which companies rejected me so far?", "rejected"],
    ["wer hat mir abgesagt?", "rejected"],
    ["welche Firmen haben mich abgelehnt?", "rejected"],
    ["who invited me?", "interview"],
    ["which companies invited me to an interview?", "interview"],
    ["wer hat mich eingeladen?", "interview"],
    ["has anyone invited me to an interview", "interview"],
    ["who offered me a job?", "offer"],
    ["which company made me an offer?", "offer"],
  ])("answers “%s” from the saved applications", (text, only) => {
    expect(read(text)).toEqual({ type: "query-applications", only });
  });

  it.each([
    "who has not answered?", "Acme rejected me?", "did Acme reject me?", "has Acme rejected me", "rejected by who?", "got an offer from who",
    "rejected by who so far", "absage von wem bisher", "no one rejected me", "none of them rejected me", "got an offer from anyone",
    "which other companies rejected me", "which German companies rejected me", "which companies in Berlin rejected me this week",
    "who rejected me this week", "tell me who rejected me yesterday", "who invited me to an interview this week",
    "which companies invited me to an interview on Monday", "who invited me for an interview tomorrow at 10?",
    "interview with who?", "interview with who on Monday at 10?", "interview mit wem am Montag um 10?", "got an offer from Acme?",
    "applied to Acme?", "applied to who", "applied to which companies", "I applied to Acme as data analyst?", "who invited me to the party on Monday?",
  ])("saves nothing because of “%s”", async (text) => {
    // As typed into the chat, where the sentence is reworded first.
    const { action } = await parseWithFallbackDetailed(text, undefined, now, [], [], "Europe/Berlin");
    expect(action.type).toMatch(/^(?:clarify|query-applications|query-silent)$/);
  });

  it.each([
    ["Who's Next GmbH rejected me", "Who's Next GmbH", "rejected"],
    ["Who’s Next GmbH rejected me", "Who's Next GmbH", "rejected"],
    ["Which? rejected me", "Which?", "rejected"],
    ["What Works Ltd rejected me", "What Works Ltd", "rejected"],
    ["got an offer from Who's Next GmbH", "Who's Next GmbH", "offer"],
    ["Whoop rejected my application", "Whoop", "rejected"],
    ["Where Food Comes From rejected me", "Where Food Comes From", "rejected"],
    ["Which Company Ltd rejected me", "Which Company Ltd", "rejected"],
    ["Who's Who rejected me", "Who's Who", "rejected"],
    ["got an offer from Show Me Books", "Show Me Books", "offer"],
    ["WHO rejected me", "WHO", "rejected"],
    ["rejected by the WHO", "the WHO", "rejected"],
    ["got an offer from WHO", "WHO", "offer"],
  ])("still reads the company in “%s”", (text, company, stage) => {
    expect(read(text)).toEqual({ type: "update-job", company, stage });
  });

  it.each(["interview with WHO on Monday at 10", "interview with Acme on Monday at 10?", "Who's Next GmbH invited me to an interview on Monday at 10"])(
    "still records the interview in “%s”",
    async (text) => {
      const { action } = await parseWithFallbackDetailed(text, undefined, now, [], [], "Europe/Berlin");
      expect(action).toMatchObject({ type: "update-job", stage: "interview", interviewAt: "2027-01-04T09:00:00.000Z" });
    },
  );

  it("reads a long line quickly", () => {
    const start = performance.now();
    read(`who x${"?!. ".repeat(5_000)}x`);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("finds the companies, also of closed applications", () => {
    const at = "2026-12-01T09:00:00.000Z";
    const job = (company: string, ...stages: JobStage[]): Job =>
      ({ id: company, kind: "career", company, role: "data analyst", stage: stages.at(-1)!, history: stages.map((stage) => ({ stage, at })) });
    const jobs = [
      job("Acme GmbH", "applied", "rejected"), job("acme gmbh", "applied", "interview", "rejected"), job("Muster AG", "applied", "rejected", "closed"),
      job("Beispiel AG", "applied", "interview", "offer", "closed"), job("Example Ltd", "applied", "closed"), job("Corrected Ltd", "rejected", "applied"),
    ];
    expect(companiesWithNews(jobs, "rejected")).toEqual(["acme gmbh", "Muster AG"]);
    expect(companiesWithNews(jobs, "interview")).toEqual(["acme gmbh", "Beispiel AG"]);
    expect(companiesWithNews(jobs, "offer")).toEqual(["Beispiel AG"]);
    expect(companiesWithNews([], "offer")).toEqual([]);
  });

  it("keeps only a known stage of a suggested question", () => {
    expect(validateChatAction({ type: "query-applications", only: "rejected" })).toEqual({ type: "query-applications", only: "rejected" });
    expect(validateChatAction({ type: "query-applications", only: "everything" })).toEqual({ type: "query-applications" });
  });
});
