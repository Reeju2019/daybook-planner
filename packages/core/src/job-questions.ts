import type { Job } from "./types.js";

/** What a question about applications can ask for. */
export type ApplicationNews = "rejected" | "interview" | "offer";

const ASK = "(?:who(?:'?s)?|whom|whose|which|what|when|where|why|how|wer|wem|wen|was|wann|wo|warum|wie|welche[rsnm]?)";
const EMPLOYER = "(?:compan(?:y|ies)|firms?|employers?|start-?ups?|recruiters?|firm(?:a|en)|unternehmen|arbeitgeber)";
const SMALL_WORD =
  "(?:has|have|had|is|are|was|were|just|actually|also|already|ever|else|other|all|recently|so|far|yet|of|them|these|those|the|many|on|in|at" +
  "|this|last|next|weeks?|month|year|today|yesterday|now" +
  "|bisher|schon|noch|hat|haben|diese[nmrs]?|letzte[nmrs]?|woche|monat|jahr|heute|gestern)";
const NOBODY = `(?:no ?one|nobody|none|any(?:one|body)|no ${EMPLOYER}|any ${EMPLOYER}|niemand|keiner|jemand|keine ${EMPLOYER})`;
/** "tell me", "can you show me", "do you know": what comes before the question itself. */
const LEAD = /^(?:please |hey |ok )?(?:(?:can|could|would) you )?(?:please )?(?:(?:tell|show) me|do you know|list|is there|are there)(?: all)?(?: the)? /i;
const ASKS_FOR_A_NAME = new RegExp(
  `^(?:${ASK}(?: ${SMALL_WORD})*` +
    `|${ASK} .*\\b(?:${EMPLOYER}|jobs?|applications?|ones?|places?)\\b.*` +
    `|(?:has|have|did|does|hat|why|warum) .+` +
    `|${NOBODY}(?: (?:of|who|that) .+| (?:has|have))?` +
    `|${EMPLOYER} (?:that|who|which).*)$`,
  "i",
);
const LEGAL_FORM = /\b(?:gmbh|ag|kg|ug|se|ohg|ltd|limited|llc|inc|corp|plc|co|group|pvt)\.?$/i;

/** "Who's Who" and "Show Me Books", but not "Which companies" or "Has Acme". */
const TITLE = /^(?!(?:Has|Did|Does|Hat) )\p{Lu}\S*(?: [\p{Lu}\d&]\S*)+$/u;

/**
 * "which companies" and "tell me who" ask for a company. "Who's Next GmbH", "What Works" and the
 * health organisation WHO are companies, unless the whole sentence is in capitals.
 */
export function asksForAName(name: string, sentence = name): boolean {
  if ((/^(?:the )?WHO$/.test(name) || TITLE.test(name)) && sentence !== sentence.toUpperCase()) return false;
  if (LEGAL_FORM.test(name)) return false;
  return LEAD.test(`${name} `) || ASKS_FOR_A_NAME.test(name);
}

const SUBJECT =
  `(?:who(?:'?s)?(?: else)?|(?:which|what|how many)(?: ${EMPLOYER}| of (?:them|these|those))` +
  `|(?:(?:has |have |did )?any(?:one|body| ${EMPLOYER})|${EMPLOYER})(?: who| that)?)`;
const HELPERS = "(?: (?:has|have|already|just|actually|also|ever))*";
const TAIL = "(?: (?:so far|yet|already|until now))?";
const ENGLISH = new RegExp(
  `^${SUBJECT}${HELPERS} (?:` +
    "(?<rejected>(?:reject(?:ed)?|declined?|turn(?:ed)? down) (?:me|my applications?)|turn(?:ed)? me down)" +
    "|(?<interview>invited? me(?: (?:to|for) (?:an? )?(?:job )?interviews?)?)" +
    `|(?<offer>offer(?:ed)? me (?:a|the) job|ma(?:de|ke) me an offer))${TAIL}$`,
  "i",
);
const GERMAN = new RegExp(
  `^(?:wer|(?:welche|wie viele) ${EMPLOYER}) (?:hat|haben) (?:mir|mich)(?: (?:schon|bisher))? ` +
    "(?:(?<rejected>abgesagt|abgelehnt)" +
    "|(?<interview>(?:(?:zum|zu einem) (?:interview|vorstellungsgespräch) )?eingeladen)" +
    "|(?<offer>zugesagt))$",
  "i",
);

/** "which companies rejected me?", "tell me who invited me", "wer hat mir abgesagt?" */
export function parseApplicationNews(sentence: string): ApplicationNews | null {
  if (sentence.length > 200) return null;
  const said = sentence.replace(/[?!.]+$/, "").trim();
  const subject = /^(.+?) (?:rejected|declined|turned|invited|offered|made) /i.exec(said)?.[1];
  if (subject && !sentence.endsWith("?") && !asksForAName(subject, sentence)) return null;
  const asked = said.replace(LEAD, "");
  const groups = (ENGLISH.exec(asked) ?? GERMAN.exec(asked))?.groups;
  return groups ? (["rejected", "interview", "offer"] as const).find((news) => groups[news]) ?? null : null;
}

/** Any other question about who rejected, invited or offered: "who invited me on Monday?" */
export function asksAboutNews(sentence: string): boolean {
  const said = /^(.{2,200}?) (?:rejected|declined|turned down|turned|invited|offered) (?:me|my applications?)\b/i.exec(sentence);
  return Boolean(said && asksForAName(said[1], sentence));
}

/**
 * The companies with this news. A closed application keeps the last news it had, and an invitation
 * stays one after the interview.
 */
export function companiesWithNews(jobs: Job[], news: ApplicationNews): string[] {
  const found = jobs.filter((job) => {
    const stages = job.history.map((past) => past.stage);
    const latest = job.stage === "closed" ? stages.filter((stage) => stage !== "closed").at(-1) : job.stage;
    return latest === news || (news === "interview" && stages.includes("interview"));
  });
  return [...new Map(found.map((job) => [job.company.toLowerCase(), job.company])).values()];
}
