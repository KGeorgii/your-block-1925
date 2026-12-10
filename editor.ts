// Your Block, 1925 — the editor, with no AI model and no API key.
//
// Builds the magazine page by rules from the connector records: a period-style headline and deck,
// four to six short paragraphs in a 1920s magazine voice, a cover caption and "From the archive" quotes.
// Every sentence that states a fact carries the id of the record it came from, and every quote is
// copied word for word from a record's text. Nothing is invented: a paragraph with no record behind it
// is left out. The same block always gets the same page (the wording is picked by a seed from the block).
//
// Optional: pass `similarity` to rank the 1925 passages by meaning instead of by keyword rank.
// The Edge Function passes Supabase's built-in gte-small embeddings (no key needed).

import type { Block, Rec } from "./connectors.ts";

export type Page = {
  headline: string;
  dek: string;
  cover_id?: string;
  cover_caption?: string;
  paragraphs: { text: string; cites: string[] }[];
  from_the_archive: { id: string; quote: string }[];
};

/** Scores for each text against the query, higher = closer. */
export type Similarity = (query: string, texts: string[]) => Promise<number[]>;

// ------------------------------------------------------------------ helpers

function seeded(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}
const fill = (t: string, v: Record<string, string | number | undefined>) =>
  t.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

/** Strip tags, join OCR line-break hyphens, tidy spaces. */
export function clean(s = ""): string {
  return s.replace(/<[^>]+>/g, "").replace(/([a-z])-\s+([a-z])/g, "$1$2").replace(/\s+/g, " ").trim();
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "1925-03-14" -> "March 14, 1925"; "1925-03" -> "March 1925"; anything else as given. */
export function fmtDate(d?: string): string {
  const m = String(d || "").match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
  if (!m) return String(d || "");
  const mon = MONTHS[+m[2] - 1];
  return m[3] ? `${mon} ${+m[3]}, ${m[1]}` : `${mon} ${m[1]}`;
}

export function yearOf(r: Rec): number {
  const y = r.meta?.year as number | undefined;
  if (y && y >= 1800 && y <= 2100) return y;
  return parseInt(String(r.date || "").match(/\b(1[89]\d\d|20\d\d)\b/)?.[1] || "0", 10);
}

const bare = (t: string) => t.replace(/\s*\(.*?\)\s*$/, "").replace(/^the\s+/i, "").trim();
/** "the Waldorf-Astoria", but "Macy's", "Times Square", "Bryant Park" without "the". */
const the = (t: string) => {
  const n = bare(t);
  return /'s\b|’s\b|\b(Square|Park|Street|Avenue|Place|Row|Plaza|Circle|Lane|Road)$/.test(n) ? n : `the ${n}`;
};
const Cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const SMALL = /^(a|an|and|as|at|by|for|in|of|on|or|the|to|up)$/i;
/** "FIFTH AVENUE SHOPS PUSH NORTH" -> "Fifth Avenue Shops Push North" (only text that is all capitals). */
const titleCase = (t: string) => t === t.toUpperCase() || t === t.toLowerCase()
  ? t.toLowerCase().split(" ").map((w, i) => (i > 0 && SMALL.test(w) ? w : w.replace(/(^|-)[a-z]/g, (c) => c.toUpperCase()))).join(" ")
  : t;

/** Sentences of a text, keeping only readable ones (OCR noise has few letters). */
function sentences(text: string): string[] {
  return clean(text).split(/(?<=[.!?])\s+(?=[A-Z"“])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 25 && s.length <= 260 && !/^…|…$/.test(s) && (s.match(/[a-z]/gi)?.length || 0) / s.length > 0.7);
}

/** The best quotable sentence: mentions a street term or landmark if possible. Word for word from the text. */
function quotable(text: string, terms: string[]): string | undefined {
  const ss = sentences(text);
  const low = terms.map((t) => t.toLowerCase());
  return ss.find((s) => low.some((t) => s.toLowerCase().includes(t))) || ss[0];
}

export function pickCover(recs: Rec[]) {
  const imgs = recs.filter((r) => r.image);
  const yr = (r: Rec) => yearOf(r) || 9999;
  return imgs.sort((a, z) => Math.abs(yr(a) - 1925) - Math.abs(yr(z) - 1925))[0];
}

/** Pull "architect X; built for Y; original use: Z" back out of a landmarks record. */
function lpcDetail(r: Rec) {
  const s = r.snippet || "";
  return {
    arch: s.match(/architect ([^;]+)/)?.[1]?.trim(),
    owner: s.match(/built for ([^;]+)/)?.[1]?.trim(),
    use: s.match(/original use: ([^;]+)/)?.[1]?.trim().toLowerCase(),
  };
}

// ------------------------------------------------------------- sentence banks
// 1920s magazine voice. Placeholders are filled only from records; a sentence whose facts are missing is skipped.

const BANK = {
  headlineStood: ["In the Shadow of {L}", "Around {L}, 1925", "{Street}, by {L}", "When {L} Ruled the Block"],
  headlineLater: ["{Street}, Before {Later}", "Before There Was {Later}"],
  headlinePlain: ["{Street}, As It Stood in 1925", "A Stroll Along {Street}, 1925", "What {Street} Knew in 1925"],
  open: [
    "Consider {street}, in {place}, in the year 1925.",
    "Here is {street}, in {place}, as the city had it in 1925.",
    "Turn into {street}, in {place}, and set the calendar back to 1925.",
  ],
  stood: [
    "The great presence on the block then was {L}, which had stood since {year}.",
    "{CapL} had been here since {year}, and it set the tone of the street.",
    "Whoever passed by in 1925 passed {L}, up since {year}.",
  ],
  stoodNoYear: ["The great presence on the block then was {L}.", "{CapL} was already part of the street."],
  pluto: [
    "Of the {total} buildings on the block today, {old} {were} already standing in 1925.",
    "Count the buildings on the block now and you get {total}; {old} of them {were} up by 1925.",
  ],
  plutoNone: ["Not one of the {total} buildings on the block today was standing in 1925: the block of that year has been built over entirely."],
  plutoOldest: ["The oldest dates from {year} and rises {floors} floors.", "The senior of the lot went up in {year}, {floors} floors of it."],
  lpc: [
    "{CapL} went up in {year}{arch}{owner}.",
    "{CapL} dates from {year}{arch}{owner}.",
  ],
  later: [
    "{CapLater} was still in the future: it came in {year}.",
    "Of {Later} there was no sign yet; it arrived in {year}.",
  ],
  gone: ["{CapL}, on the other hand, did not last; it was gone by {year}.", "{CapL} is gone now; it lasted until {year}."],
  timesIntro: ["The Times found the neighborhood worth its ink that year.", "The newspapers kept an eye on the street.", "The street made the papers."],
  timesItem: ["On {date}{onpage} the headline read “{headline}.”", "{Date}{onpage} brought “{headline}.”"],
  timesHits: ["The Times archive holds {hits} articles from that year that name {street}.", "That year {hits} articles in the Times name {street}."],
  timesOther: ["Before and after, the paper kept at it: in {year} it ran “{headline}.”", "The story did not end in 1925; in {year} the Times printed “{headline}.”"],
  timesQuote: ["The report ran: “{quote}”"],
  press: ["It turns up in the {paper} of {date}.", "The {paper} of {date} has it too."],
  pressIntro: ["The city's papers kept an eye on the street.", "The street made the papers.", "The dailies found it worth their ink."],
  pressItem: ["The {paper} took it up on {date}.", "On {date}, the {paper} had it."],
  pressQuote: ["One page ran: “{quote}”", "The {paper} put it this way: “{quote}”"],
  variety: [
    "Variety, the show-business weekly published around the corner from Times Square, noticed it on {date}: “{quote}”",
    "Over at Variety, the theatre crowd's paper, the issue of {date} had this: “{quote}”",
  ],
  mag: [
    "The New Yorker, then in its first year, took notice in its issue of {date}: “{quote}”",
    "A paragraph in The New Yorker of {date} reads: “{quote}”",
  ],
  wiki: ["A later account sums up the place: “{quote}”", "As the encyclopedia now puts it: “{quote}”"],
  photo: [
    "The camera was here too: a photograph from {year} is catalogued as “{caption}.”",
    "A photograph of {year}, catalogued as “{caption},” shows the street as it looked.",
  ],
  photoNoYear: ["An old photograph of the street is catalogued as “{caption}.”"],
  tax: ["Around 1940 the city photographed every lot for the tax rolls; the pictures of block {block} are in the Municipal Archives."],
};

// --------------------------------------------------------------------- write


/** Old Times headlines stack several decks with ";" and set the first in capitals: keep the first deck, title-cased. */
function nytHead(t: string): string {
  return titleCase(clean(t).split(/;\s*/)[0].replace(/[.”"]+$/, ""));
}
export async function writePage(b: Block, recs: Rec[], opts: { similarity?: Similarity } = {}): Promise<{ page: Page; ranked: "meaning" | "keyword" }> {
  const r = seeded(`${b.bbl || ""}${b.lat.toFixed(3)}${b.lon.toFixed(3)}`);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const street = b.streetTerms[0] || (b.street ? Cap(b.street.toLowerCase()) : "this street");
  const place = b.neighborhood || b.borough || "New York";
  const terms = [...b.streetTerms, ...b.landmarks];
  const by = (src: string | RegExp) => recs.filter((x) => (typeof src === "string" ? x.source === src : src.test(x.source)));

  // 1925 text, ranked by meaning (embeddings) when we can, else by the database's keyword rank.
  // The Archive table and live Article Search can return the same article: keep one (the live one has more fields).
  const byUrl = new Map<string, Rec>();
  for (const x of recs.filter((x) => /^(newyorker1925|variety1925|nyt1925|nytlive|chronam)$/.test(x.source) && (x.snippet || x.title))) {
    const k = x.url || x.id;
    if (!byUrl.has(k) || x.source === "nytlive") byUrl.set(k, x);
  }
  let texts = [...byUrl.values()];
  let ranked: "meaning" | "keyword" = "keyword";
  if (opts.similarity && texts.length > 1) {
    try {
      const q = `${street}, ${b.landmarks.join(", ")}, ${place}, New York City in 1925: buildings, shops, hotels, traffic, people on the street`;
      const scores = await opts.similarity(q, texts.map((x) => clean(`${x.title}. ${x.snippet || ""}`).slice(0, 1000)));
      texts = texts.map((x, i) => ({ x, s: scores[i] ?? 0 })).sort((a, z) => z.s - a.s).map((o) => o.x);
      ranked = "meaning";
    } catch { /* keep keyword order */ }
  }
  if (ranked === "keyword") texts.sort((a, z) => ((z.meta?.rank as number) || 0) - ((a.meta?.rank as number) || 0));
  const nyer = texts.filter((x) => x.source === "newyorker1925");
  const timesAll = texts.filter((x) => /^nyt/.test(x.source));
  const times = timesAll.filter((x) => String(x.date || "").startsWith("1925"));
  const timesOther = timesAll.filter((x) => !String(x.date || "").startsWith("1925") && yearOf(x));
  const press = texts.filter((x) => x.source === "chronam");
  const varietyHits = texts.filter((x) => x.source === "variety1925");

  // Buildings: what stood in 1925, what came later, what is gone. Landmarks first, then Wikidata.
  const seen = new Set<string>();
  const uniq = (x: Rec) => { const k = bare(x.title).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; };
  const builds = [...by("landmarks"), ...by("wikidata").filter((x) => (x.distance_m ?? 0) <= 200)].filter((x) => x.title && !/^Q\d+$/.test(x.title));
  const stood = builds.filter((x) => x.meta?.stoodIn1925 && uniq(x));
  const later = builds.filter((x) => { const y = yearOf(x); return y > 1925 && y <= 2030 && !x.meta?.stoodIn1925 && uniq(x); });
  const gone = by("wikidata").filter((x) => x.meta?.gone && +String(x.meta.gone) >= 1925 && +String(x.meta.gone) <= 2030 && x.meta?.stoodIn1925);
  const pluto = by("pluto")[0];
  const wiki = by("wikipedia").filter((x) => x.snippet).sort((a, z) => (a.distance_m ?? 999) - (z.distance_m ?? 999))[0];
  const oldPhotos = recs.filter((x) => x.image && /^(oldnyc|locphotos|commons|dpla)$/.test(x.source) && yearOf(x) && yearOf(x) <= 1945);
  const tax = by("taxphotos")[0];

  const paragraphs: Page["paragraphs"] = [];
  const para = (parts: [string, string[]][]) => {
    const used = parts.filter(([t]) => t);
    const cites = [...new Set(used.flatMap(([, c]) => c))];
    if (cites.length) paragraphs.push({ text: used.map(([t]) => t).join(" "), cites });
  };

  // 1. The scene
  {
    const parts: [string, string[]][] = [[fill(pick(BANK.open), { street, place }), []]];
    const s = stood[0];
    if (s) {
      const y = yearOf(s);
      const v = { L: the(s.title), CapL: Cap(the(s.title)), year: y };
      parts.push([fill(pick(y ? BANK.stood : BANK.stoodNoYear), v), [s.id]]);
    }
    if (pluto && pluto.meta) {
      const old = +String(pluto.meta.old);
      parts.push([fill(pick(old > 0 ? BANK.pluto : BANK.plutoNone), { ...pluto.meta, were: old === 1 ? "was" : "were" }), [pluto.id]]);
    }
    para(parts);
  }

  // 2. The buildings
  {
    const parts: [string, string[]][] = [];
    const oldest = pluto?.snippet?.match(/\((\d{4}), (\S+) fl\.\)/);
    const nOld = +String(pluto?.meta?.old);
    if (pluto && oldest && nOld > 0) {
      parts.push([fill(nOld === 1 ? "That one dates from {year} and rises {floors} floors." : pick(BANK.plutoOldest), { year: oldest[1], floors: oldest[2] }), [pluto.id]]);
    }
    for (const s of stood.slice(0, 2)) {
      if (s.source !== "landmarks" || !yearOf(s)) continue;
      const d = lpcDetail(s);
      parts.push([fill(pick(BANK.lpc), {
        CapL: Cap(the(s.title)), year: yearOf(s),
        arch: d.arch ? `, to designs by ${d.arch}` : "",
        owner: d.owner ? `, for ${d.owner}` : "",
      }) + (d.use ? ` It was built as ${/^[aeiou]/.test(d.use) ? "an" : "a"} ${d.use}.` : ""), [s.id]]);
    }
    const g = gone[0];
    if (g) parts.push([fill(pick(BANK.gone), { CapL: Cap(the(g.title)), year: String(g.meta!.gone) }), [g.id]]);
    const l = later[0];
    if (l) parts.push([fill(pick(BANK.later), { Later: the(l.title), CapLater: Cap(the(l.title)), year: yearOf(l) }), [l.id]]);
    para(parts);
  }

  // 3. In the papers
  {
    const parts: [string, string[]][] = [];
    const t = times.slice(0, 2);
    if (t.length) {
      parts.push([pick(BANK.timesIntro), [t[0].id]]);
      for (const x of t) {
        const date = fmtDate(x.date);
        const pg = x.meta?.page ? String(x.meta.page) : "";
        const onpage = /^\d+$/.test(pg) && +pg > 1 ? `, on page ${pg},` : /^\d+$/.test(pg) ? ", on the front page," : "";
        parts.push([fill(pick(BANK.timesItem), { date, Date: Cap(date), onpage, headline: nytHead(x.title) }), [x.id]]);
      }
      // A count only means something when the search was for the street alone.
      const counted = times.find((x) => x.source === "nytlive" && x.meta?.period === "1925" && +String(x.meta?.hits || 0) > 2 && !/" "/.test(String(x.meta?.q || "")));
      if (counted) parts.push([fill(pick(BANK.timesHits), { hits: Number(counted.meta!.hits).toLocaleString("en-US"), street }), [counted.id]]);
      const q = t[0].snippet && quotable(t[0].snippet, terms);
      if (q) parts.push([fill(BANK.timesQuote[0], { quote: q }), [t[0].id]]);
    }
    if (times.length < 2 && timesOther[0]) {
      const o = timesOther[0];
      parts.push([fill(pick(BANK.timesOther), { year: yearOf(o), headline: nytHead(o.title) }), [o.id]]);
    }
    const paperName = (x: Rec) => titleCase(clean(String(x.meta?.paper || x.title)).split(",")[0].replace(/^the\s+/i, "").toLowerCase());
    if (t.length) {
      const p = press[0];
      if (p) parts.push([fill(pick(BANK.press), { paper: paperName(p), date: fmtDate(p.date) || "the period" }), [p.id]]);
    } else if (press.length) {
      // No Times: the Library of Congress pages carry the paragraph.
      const ps = press.slice(0, 2);
      parts.push([pick(BANK.pressIntro), [ps[0].id]]);
      for (const x of ps) parts.push([fill(pick(BANK.pressItem), { paper: paperName(x), date: fmtDate(x.date) || "that year" }), [x.id]]);
      const withQuote = ps.find((x) => x.snippet && quotable(x.snippet, terms));
      if (withQuote) parts.push([fill(pick(BANK.pressQuote), { paper: paperName(withQuote), quote: quotable(withQuote.snippet!, terms)! }), [withQuote.id]]);
    }
    para(parts);
  }

  // 4. In the magazine
  for (const x of nyer.slice(0, 1)) {
    const q = quotable(x.snippet || "", terms);
    if (q) para([[fill(pick(BANK.mag), { date: fmtDate(x.date), quote: q }), [x.id]]]);
  }

  // 4b. In Variety
  for (const x of varietyHits.slice(0, 1)) {
    const q = quotable(x.snippet || "", terms);
    if (q) para([[fill(pick(BANK.variety), { date: fmtDate(x.date), quote: q }), [x.id]]]);
  }

  // 5. The background, as a later age tells it
  if (wiki) {
    const q = sentences(wiki.snippet || "")[0];
    if (q) para([[fill(pick(BANK.wiki), { quote: q }), [wiki.id]]]);
  }

  // 6. The pictures
  {
    const parts: [string, string[]][] = [];
    const ph = oldPhotos.sort((a, z) => Math.abs(yearOf(a) - 1925) - Math.abs(yearOf(z) - 1925))[0];
    if (ph) {
      const caption = clean(ph.title).replace(/\.$/, "").slice(0, 140);
      parts.push([fill(pick(yearOf(ph) ? BANK.photo : BANK.photoNoYear), { year: yearOf(ph), caption }), [ph.id]]);
    }
    if (tax && b.block) parts.push([fill(BANK.tax[0], { block: b.block }), [tax.id]]);
    para(parts);
  }

  // Headline and deck
  const s0 = stood[0], l0 = later[0];
  const Street = street.replace(/\b\w/g, (c) => c.toUpperCase());
  const headline = s0
    ? fill(pick(BANK.headlineStood), { L: the(s0.title), Street })
    : l0 ? fill(pick(BANK.headlineLater), { Later: the(l0.title), Street }) : fill(pick(BANK.headlinePlain), { Street });
  const bits: string[] = [];
  if (pluto?.meta) bits.push(`${pluto.meta.old} of today's ${pluto.meta.total} buildings already up`);
  if (times.length) bits.push(`${times.length} item${times.length === 1 ? "" : "s"} in the Times`);
  if (press.length) bits.push(`${press.length} page${press.length === 1 ? "" : "s"} from the city's papers`);
  if (nyer.length) bits.push("a word from The New Yorker");
  if (varietyHits.length) bits.push("a line from Variety");
  if (oldPhotos.length) bits.push(`${oldPhotos.length} old photograph${oldPhotos.length === 1 ? "" : "s"}`);
  const list = bits.length > 1 ? `${bits.slice(0, -1).join(", ")} and ${bits[bits.length - 1]}` : bits[0];
  const dek = `${street} in ${place}, 1925${list ? `: ${list}` : ", as the archives remember it"}.`;

  // Cover and caption
  const cover = pickCover(recs);
  const capText = cover ? clean(cover.title).replace(/\.$/, "").slice(0, 120) : "";
  const cy = cover ? yearOf(cover) : 0;
  const cover_caption = cover ? `${capText}${cy && !capText.includes(String(cy)) ? `, ${cy}` : ""}` : undefined;

  // From the archive: word-for-word sentences from 1925 text
  const from_the_archive: Page["from_the_archive"] = [];
  for (const x of [...nyer, ...varietyHits, ...times, ...press]) {
    if (from_the_archive.length >= 3) break;
    const q = sentences(x.snippet || "").find((s) => !paragraphs.some((p) => p.text.includes(s)));
    if (q) from_the_archive.push({ id: x.id, quote: q });
  }

  if (!paragraphs.length) {
    paragraphs.push({ text: `The archives are quiet about ${street} in ${place}. Nothing in the 1925 papers or the city records turned up for this block.`, cites: [] });
  }
  return { page: { headline, dek, cover_id: cover?.id, cover_caption, paragraphs, from_the_archive }, ranked };
}
