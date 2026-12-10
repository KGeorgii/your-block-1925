// Your Block, 1925 — one-time loaders. Run in a second terminal at minute 15:
//
//   npx tsx ingest.ts nyer      # The New Yorker 1925 OCR from Internet Archive -> nyer_chunks
//   npx tsx ingest.ts variety   # Variety 1925, all 52 weekly issues (Internet Archive OCR) -> paper_chunks
//   npx tsx ingest.ts nyt       # optional, only with an existing NYT key: NYT Archive API 1925 -> nyt_1925
//   npx tsx ingest.ts oldnyc    # OldNYC photo data -> oldnyc_photos
//   npx tsx ingest.ts oldnyc --inspect   # print the data file's shape if the parser finds nothing
//
// Options: nyer --max 10, variety --max 10 (only the first N issues)
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (+ NYT_API_KEY for nyt)
// Untested against the live services: watch the first batch and fix field names if counts are 0.

import { createClient } from "@supabase/supabase-js";

const env = process.env;
const sb = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!);
const UA = { "User-Agent": "YourBlock1925/0.1 (Supabase Builder Day demo)" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function insertBatches(table: string, rows: any[], size = 500, upsertKey?: string) {
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const q = upsertKey ? sb.from(table).upsert(chunk, { onConflict: upsertKey }) : sb.from(table).insert(chunk);
    const { error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

// ------------------------------------------------------------- New Yorker

function chunkText(t: string, size = 1500): string[] {
  const paras = t.replace(/\r/g, "").split(/\n\s*\n/).map((p) => p.replace(/-\n(\w)/g, "$1").replace(/\s+/g, " ").trim()).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const p of paras) {
    if ((cur + " " + p).length > size && cur) { out.push(cur); cur = ""; }
    cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) out.push(cur);
  return out.filter((c) => c.length > 80);
}

/** Every 1925 issue of an Internet Archive serial, OCR text chunked into a table. */
async function iaIssues(label: string, q: string, max: number, table: string, extra: Record<string, unknown> = {}) {
  const search = "https://archive.org/advancedsearch.php?" + new URLSearchParams({
    q, "fl[]": "identifier", rows: "200", output: "json", sort: "identifier asc",
  });
  const d: any = await (await fetch(search, { headers: UA })).json();
  const ids: string[] = (d?.response?.docs || []).map((x: any) => x.identifier).filter((id: string) => /1925-\d{2}-\d{2}/.test(id)).slice(0, max);
  console.log(`${label}: ${ids.length} issues found`);
  let done = 0;
  const work = ids.map((id) => async () => {
    const date = id.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
    const res = await fetch(`https://archive.org/download/${id}/${id}_djvu.txt`, { headers: UA });
    if (!res.ok) { console.log(`  skip ${id}: ${res.status}`); return; }
    const chunks = chunkText(await res.text());
    await insertBatches(table, chunks.map((body, i) => ({ ...extra, ia_id: id, issue_date: date, chunk_no: i, body })));
    console.log(`  ${++done}/${ids.length} ${id}: ${chunks.length} chunks`);
  });
  // 4 at a time, be polite to archive.org
  for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map((f) => f()));
}

/** Variety, the New York show-business weekly: Internet Archive collection pub_variety, 52 issues in 1925 (checked Dec 10, 2026). */
const variety = (max = 999) => iaIssues("Variety 1925", "collection:pub_variety AND year:1925", max, "paper_chunks", { pub: "variety" });

async function nyer(max = 999) {
  const search = "https://archive.org/advancedsearch.php?" + new URLSearchParams({
    q: "identifier:sim_the-new-yorker_1925*", "fl[]": "identifier", rows: "200", output: "json", sort: "identifier asc",
  });
  const d: any = await (await fetch(search, { headers: UA })).json();
  const ids: string[] = (d?.response?.docs || []).map((x: any) => x.identifier).slice(0, max);
  console.log(`New Yorker 1925: ${ids.length} issues found`);
  let done = 0;
  const work = ids.map((id) => async () => {
    const date = id.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
    const res = await fetch(`https://archive.org/download/${id}/${id}_djvu.txt`, { headers: UA });
    if (!res.ok) { console.log(`  skip ${id}: ${res.status}`); return; }
    const chunks = chunkText(await res.text());
    await insertBatches("nyer_chunks", chunks.map((body, i) => ({ ia_id: id, issue_date: date, chunk_no: i, body })));
    console.log(`  ${++done}/${ids.length} ${id}: ${chunks.length} chunks`);
  });
  // 4 at a time, be polite to archive.org
  for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map((f) => f()));
}

// -------------------------------------------------------------------- NYT

async function nyt() {
  if (!env.NYT_API_KEY) throw new Error("NYT_API_KEY missing");
  for (let m = 1; m <= 12; m++) {
    const t0 = Date.now();
    const res = await fetch(`https://api.nytimes.com/svc/archive/v1/1925/${m}.json?api-key=${env.NYT_API_KEY}`, { headers: UA });
    if (!res.ok) { console.log(`  1925-${m}: ${res.status} ${await res.text().then((t) => t.slice(0, 200))}`); }
    else {
      const d: any = await res.json();
      const rows = (d?.response?.docs || []).map((x: any) => ({
        id: x._id || x.uri || x.web_url,
        pub_date: x.pub_date?.slice(0, 10),
        headline: x.headline?.main || null,
        abstract: x.abstract || x.snippet || null,
        lead_paragraph: x.lead_paragraph || null,
        web_url: x.web_url || null,
      })).filter((r: any) => r.id && (r.headline || r.abstract));
      await insertBatches("nyt_1925", rows, 1000, "id");
      console.log(`  1925-${String(m).padStart(2, "0")}: ${rows.length} articles`);
    }
    // stay under ~5 requests/minute
    const wait = 13000 - (Date.now() - t0);
    if (m < 12 && wait > 0) await sleep(wait);
  }
}

// ----------------------------------------------------------------- OldNYC

const OLDNYC_URLS = [
  "https://raw.githubusercontent.com/oldnyc/oldnyc.github.io/master/data.json",
  "https://raw.githubusercontent.com/oldnyc/oldnyc.github.io/main/data.json",
];

/** The data file's layout is not documented, so walk it and collect anything that looks like a geotagged photo. */
function collectPhotos(root: any) {
  const out = new Map<string, any>();
  const num = (v: any) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && !isNaN(+v) ? +v : undefined);
  function visit(node: any, key: string | undefined, inheritLL?: [number, number]) {
    if (!node || typeof node !== "object") return;
    // keys like "40.748400,-73.985700" mapping to photo lists
    let ll = inheritLL;
    const m = key?.match(/^(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)$/);
    if (m) ll = [+m[1], +m[2]];
    const lat = num(node.lat ?? node.latitude ?? node.location?.lat ?? (Array.isArray(node.location) ? node.location[0] : undefined));
    const lon = num(node.lon ?? node.lng ?? node.longitude ?? node.location?.lon ?? node.location?.lng ?? (Array.isArray(node.location) ? node.location[1] : undefined));
    const id = node.photo_id ?? node.id ?? node.image_id ?? (key && /^[0-9]+[a-z]?(-[a-z])?$/i.test(key) ? key : undefined);
    const LL = lat !== undefined && lon !== undefined ? [lat, lon] : ll;
    if (id !== undefined && LL && (node.date || node.title || node.text || node.image_url || node.thumb_url || node.url)) {
      out.set(String(id), {
        id: String(id), lat: LL[0], lon: LL[1],
        date_text: node.date || node.year || null,
        caption: (node.title || node.text || node.original_title || "").toString().slice(0, 500) || null,
        image_url: node.image_url || node.url || node.thumb_url ||
          `https://images.nypl.org/index.php?id=${String(id).replace(/-[a-z]$/i, "")}&t=w`,
      });
    }
    if (Array.isArray(node)) node.forEach((x) => visit(x, undefined, ll));
    else for (const [k, v] of Object.entries(node)) visit(v, k, ll);
  }
  visit(root, undefined);
  return [...out.values()].filter((p) => p.lat > 40.4 && p.lat < 41 && p.lon > -74.3 && p.lon < -73.6);
}

async function oldnyc(inspect = false) {
  let data: any;
  for (const u of OLDNYC_URLS) {
    const res = await fetch(u, { headers: UA });
    if (res.ok) { data = await res.json(); console.log(`OldNYC: loaded ${u}`); break; }
  }
  if (!data) throw new Error("OldNYC data.json not found at the expected GitHub paths; open github.com/oldnyc/oldnyc.github.io");
  if (inspect) {
    const show = (o: any, depth = 0): any =>
      depth > 2 || typeof o !== "object" || !o ? o
        : Array.isArray(o) ? [show(o[0], depth + 1), `…${o.length} items`]
        : Object.fromEntries(Object.entries(o).slice(0, 4).map(([k, v]) => [k, show(v, depth + 1)]));
    console.log(JSON.stringify(show(data), null, 2));
    return;
  }
  const photos = collectPhotos(data);
  console.log(`OldNYC: ${photos.length} geotagged photos parsed`);
  if (!photos.length) { console.log("Parser found nothing; run with --inspect and adjust collectPhotos()."); return; }
  await insertBatches("oldnyc_photos", photos, 1000, "id");
  console.log("OldNYC: done");
}

// ------------------------------------------------------------------- main

const [cmd, ...rest] = process.argv.slice(2);
const maxIdx = rest.indexOf("--max");
const max = maxIdx >= 0 ? +rest[maxIdx + 1] : undefined;
const run = { nyer: () => nyer(max), variety: () => variety(max), nyt, oldnyc: () => oldnyc(rest.includes("--inspect")) }[cmd as "nyer" | "variety" | "nyt" | "oldnyc"];
if (!run) { console.error("usage: npx tsx ingest.ts nyer|variety|oldnyc|nyt [--max N] [--inspect]"); process.exit(1); }
run().catch((e) => { console.error(e); process.exit(1); });
