// Your Block, 1925 — the one script.
//
//   npx tsx yourblock.ts "350 5th Ave, Manhattan" --byline "G"
//   npx tsx yourblock.ts --at 40.7484,-73.9857 --byline "G"      (a point, as the map picker sends it)
//
// 1. turns the address or point into a tax BLOCK (NYC Geosearch); nothing below works at building level
// 2. runs every connector in connectors.ts (phase 1 by place, phase 2 by text)
// 3. the editor (editor.ts) writes a cited 1925 magazine page from the evidence by rules: no AI model, no key
// 4. saves the page to Supabase `pages` (the wall picks it up over Realtime)
//
// Flags: --at LAT,LON   --byline NAME   --only wikipedia,pluto   --no-save   --json   --fresh
//        --claude  (optional extra: write with Claude instead; needs extras/claude.ts, the SDK and ANTHROPIC_API_KEY)
// Env:   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, optional NYT_API_KEY, DPLA_API_KEY, SOCRATA_APP_TOKEN
//
// The same functions run inside a Supabase Edge Function: import runAll (connectors.ts), writePage (editor.ts), savePage.

import { createClient } from "@supabase/supabase-js";
import { blockAt, geocode, runAll, type Block, type Rec, type RunReport, type Env } from "./connectors.ts";
import { pickCover, writePage, type Page } from "./editor.ts";
export type { Page } from "./editor.ts";

// --------------------------------------------------------------------- save

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function blockKey(b: Block) {
  return b.bbl ? b.bbl.slice(0, 6) : `${b.lat.toFixed(3)},${b.lon.toFixed(3)}`;
}

export async function cached(env: Env, key: string) {
  const sb = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data } = await sb.from("pages").select("*").eq("block_key", key).order("created_at", { ascending: false }).limit(1);
  return data?.[0];
}

export async function savePage(env: Env, b: Block, page: Page, recs: Rec[], webSources: { url: string; title: string }[] = [], byline?: string) {
  const sb = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!);
  const used = new Set([...page.paragraphs.flatMap((p) => p.cites), ...page.from_the_archive.map((q) => q.id), page.cover_id]);
  const cover = recs.find((r) => r.id === page.cover_id) || pickCover(recs);
  const { data, error } = await sb.from("pages").insert({
    block_key: blockKey(b),
    // block level only: the label, never the typed address; the point rounded to about 100 m
    place: b.label, lat: round3(b.lat), lon: round3(b.lon), bbl: b.bbl,
    byline: byline || null,
    headline: page.headline, dek: page.dek,
    cover_url: cover?.image || null,
    body: page,
    sources: [
      ...recs.filter((r) => used.has(r.id)).map(({ id, source, title, date, url, credit, image, meta }) => ({
        id, source, title, date, url, credit, image,
        ...(source === "nytlive" && meta ? { meta: { section: meta.section, page: meta.page } } : {}),
        ...(source === "chronam" && meta ? { meta: { paper: meta.paper } } : {}),
      })),
      ...webSources.filter((w) => used.has(w.url)).map((w) => ({ id: w.url, source: "web", title: w.title, url: w.url, credit: "via web search" })),
    ],
    evidence: recs, // everything the connectors returned, for debugging and the "more" drawer
  }).select("id").single();
  if (error) throw error;
  return data.id as string;
}

// ---------------------------------------------------------------------- CLI

function printReport(report: RunReport[]) {
  console.error("\nconnector        status   count   ms");
  for (const r of report) {
    const status = r.skipped ? "skip" : r.ok ? "ok" : "FAIL";
    console.error(`${r.name.padEnd(16)} ${status.padEnd(8)} ${String(r.count).padStart(5)} ${String(r.ms).padStart(6)}  ${r.skipped || r.error || ""}`);
  }
  console.error("");
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (f: string) => args.includes(f);
  const val = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const address = args.find((a, i) => !a.startsWith("--") && !["--byline", "--only", "--at"].includes(args[i - 1] || ""));
  const at = val("--at")?.split(",").map(Number);
  if (!address && !(at && at.length === 2 && at.every(Number.isFinite))) {
    console.error('usage: npx tsx yourblock.ts "350 5th Ave, Manhattan" | --at LAT,LON  [--byline NAME] [--only a,b] [--no-save] [--json] [--fresh] [--claude]');
    process.exit(1);
  }
  const env = process.env as Env;
  const canSave = !flag("--no-save") && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY;

  const b = at ? await blockAt(at[0], at[1]) : await geocode(address!);
  console.error(`geocoded: ${b.label}  (${b.lat}, ${b.lon})  BBL ${b.bbl || "?"}  ${b.neighborhood || ""}`);

  if (canSave && !flag("--fresh")) {
    const hit = await cached(env, blockKey(b)).catch(() => undefined);
    if (hit) { console.error(`cache hit: page ${hit.id}`); console.log(JSON.stringify(hit, null, 2)); return; }
  }

  const { records, report } = await runAll(b, env, val("--only")?.split(","));
  printReport(report);
  console.error(`landmarks used for text search: ${b.landmarks.join(", ") || "none"}`);
  console.error(`street spellings: ${b.streetTerms.join(", ")}`);

  let page: Page, webSources: { url: string; title: string }[] = [];
  if (flag("--claude")) {
    const extra = "./extras/claude.ts"; // a variable, so the Edge Function bundler doesn't try to include it
    const { composePage } = await import(extra);
    ({ page, webSources } = await composePage(b, records, env));
  } else {
    ({ page } = await writePage(b, records));
  }

  if (canSave) {
    const id = await savePage(env, b, page, records, webSources, val("--byline"));
    console.error(`saved page ${id}`);
  }
  if (flag("--json")) console.log(JSON.stringify({ block: b, page, records, report }, null, 2));
  else {
    console.log(`\n${page.headline.toUpperCase()}\n${page.dek}\n`);
    for (const p of page.paragraphs) console.log(`${p.text} ${p.cites.map((c) => `[${c}]`).join("")}\n`);
    for (const q of page.from_the_archive) console.log(`  "${q.quote}" [${q.id}]`);
    console.log("\nSources:");
    const used = new Set(page.paragraphs.flatMap((p) => p.cites));
    for (const r of records.filter((r) => used.has(r.id))) console.log(`  ${r.id}  ${r.credit}  ${r.url}`);
    for (const w of webSources.filter((w) => used.has(w.url))) console.log(`  web  ${w.title}  ${w.url}`);
  }
}

// Runs only as a CLI under Node/tsx; importing this file from the Edge Function (Deno) does nothing here.
const isMain = typeof process !== "undefined" && Array.isArray(process.argv) &&
  (import.meta.url === `file://${process.argv[1]}` || !!process.argv[1]?.endsWith("yourblock.ts"));
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
