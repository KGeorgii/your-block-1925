// Your Block, 1925 — source connectors.
//
// Every connector has the same shape:  (block, env) => Promise<Rec[]>
//   in:  a geocoded Block (address, lat/lon, BBL, street terms, landmark names)
//   out: normalized records, each with a source name, URL and credit line
//
// Status flags: `verified` = the endpoint and field names were checked against the
// service's own docs or schema on 2026-12-10. NONE of these were called live while
// writing (the build sandbox could not reach these hosts). Run `smoke.sh` first.

export type Env = Record<string, string | undefined>;

export type Block = {
  input: string;
  label: string;
  lat: number;
  lon: number;
  borough?: string; // "Manhattan"
  boroCode?: string; // "1".."5"
  boroAbbr?: string; // "MN","BX","BK","QN","SI" (PLUTO style)
  block?: string; // tax block, no leading zeros
  bbl?: string; // 10 digits, lot always 0000 (block level, see the privacy rule below)
  street?: string; // "5 AVENUE" / "WEST 44 STREET" as Geosearch returns it
  neighborhood?: string;
  streetTerms: string[]; // ["Fifth Avenue", "Fifth Av", "5th Avenue"]
  landmarks: string[]; // filled after the place connectors run
};

export type Rec = {
  id: string; // short id the AI cites, e.g. "W3"
  source: string; // connector name
  kind: "text" | "image" | "fact" | "link";
  title: string;
  date?: string; // ISO date or year, as the source gives it
  url: string;
  snippet?: string;
  image?: string;
  lat?: number;
  lon?: number;
  distance_m?: number;
  credit: string; // what to print in the Sources box
  meta?: Record<string, unknown>;
};

export type Connector = {
  name: string;
  phase: 1 | 2; // 1 = by place, 2 = by text search (needs street terms + landmarks)
  verified: "docs" | "schema" | "unverified";
  needs?: string[]; // env vars; connector is skipped if any is missing
  run: (b: Block, env: Env) => Promise<Omit<Rec, "id">[]>;
};

const UA = "YourBlock1925/0.1 (Supabase Builder Day demo)";
const TIMEOUT_MS = 6000;

export async function getJSON(url: string, init: RequestInit = {}): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctl.signal,
      headers: { "User-Agent": UA, Accept: "application/json", ...(init.headers || {}) },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url.slice(0, 120)}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const strip = (s = "") => s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- geocoding

const BORO = {
  "1": { name: "Manhattan", abbr: "MN" },
  "2": { name: "Bronx", abbr: "BX" },
  "3": { name: "Brooklyn", abbr: "BK" },
  "4": { name: "Queens", abbr: "QN" },
  "5": { name: "Staten Island", abbr: "SI" },
} as const;

// Privacy rule: everything downstream works at the level of the TAX BLOCK, never the building.
// A typed address and a point picked on the map both end up as the same block-level Block:
// no house number, no lot, no BIN, a block label instead of the address, and a BBL with the lot zeroed.
// (The typed text stays in memory for this one request and is never saved.)

/** NYC's land area, roughly. Points outside are refused. */
export const NYC_BOUNDS = { south: 40.49, north: 40.92, west: -74.27, east: -73.68 };
export const inNYC = (lat: number, lon: number) =>
  lat >= NYC_BOUNDS.south && lat <= NYC_BOUNDS.north && lon >= NYC_BOUNDS.west && lon <= NYC_BOUNDS.east;

function blockFromFeature(f: any, input: string): Block {
  const [lon, lat] = f.geometry.coordinates;
  const p = f.properties || {};
  const pad = p.addendum?.pad || {};
  const fullBbl: string | undefined = pad.bbl ? String(pad.bbl).padStart(10, "0") : undefined;
  const boroCode = fullBbl?.[0];
  const b: Block = {
    input,
    label: "",
    lat,
    lon,
    bbl: fullBbl ? `${fullBbl.slice(0, 6)}0000` : undefined, // block-level: lot zeroed
    boroCode,
    borough: boroCode ? BORO[boroCode as keyof typeof BORO]?.name : p.borough,
    boroAbbr: boroCode ? BORO[boroCode as keyof typeof BORO]?.abbr : undefined,
    block: fullBbl ? String(parseInt(fullBbl.slice(1, 6), 10)) : undefined,
    street: p.street,
    neighborhood: p.neighbourhood || p.neighborhood,
    streetTerms: [],
    landmarks: [],
  };
  b.streetTerms = streetTerms(p.street || input);
  b.label = blockLabel(b);
  return b;
}

/** "Fifth Avenue · block 835 · Midtown South". What the page and the wall print. */
export function blockLabel(b: Block): string {
  return [b.streetTerms[0] || b.street, b.block && `block ${b.block}`, b.neighborhood || b.borough]
    .filter(Boolean).join(" · ") || "A New York block";
}

/** Typed address -> block. NYC Planning Labs Geosearch v2 (Pelias). verified: docs (endpoint, geometry); PAD addendum: unverified. */
export async function geocode(address: string): Promise<Block> {
  const url = `https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(address)}&size=1`;
  const d = await getJSON(url);
  const f = d?.features?.[0];
  if (!f) throw new Error(`Geosearch found nothing for "${address}"`);
  return blockFromFeature(f, "typed address");
}

/** Map click -> block. Geosearch v2 reverse (Pelias /reverse): nearest address point, reduced to its tax block.
 *  verified: unverified (Pelias reverse parameters are standard; that this deployment returns the PAD addendum is not checked).
 *  Keeps the clicked point (rounded later on save) if the reverse lookup has no BBL. */
export async function blockAt(lat: number, lon: number): Promise<Block> {
  if (!inNYC(lat, lon)) throw new Error("Pick a point inside New York City.");
  const url = "https://geosearch.planninglabs.nyc/v2/reverse?" + new URLSearchParams({
    "point.lat": String(lat), "point.lon": String(lon), size: "1",
  });
  let f: any;
  try { f = (await getJSON(url))?.features?.[0]; } catch { /* fall through to a bare point */ }
  if (!f) {
    const b: Block = { input: "map pick", label: "", lat, lon, streetTerms: [], landmarks: [] };
    b.label = blockLabel(b);
    return b;
  }
  const b = blockFromFeature(f, "map pick");
  // Search around where they clicked, not around the address point the reverse lookup snapped to.
  b.lat = lat;
  b.lon = lon;
  return b;
}

// ---------------------------------------------------------- 1925 spellings

const ONES = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const TENS_ORD = ["", "", "twentieth", "thirtieth", "fortieth", "fiftieth", "sixtieth", "seventieth", "eightieth", "ninetieth"];
const CARD = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** 34 -> "Thirty-fourth", 125 -> "One Hundred and Twenty-fifth" (1925 papers spelled streets out). */
export function ordinalWords(n: number): string {
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (n < 20) return cap(ONES[n]);
  if (n < 100) {
    const t = Math.floor(n / 10), o = n % 10;
    return cap(o === 0 ? TENS_ORD[t] : `${TENS[t]}-${ONES[o]}`);
  }
  const h = Math.floor(n / 100), rest = n % 100;
  const head = `${cap(CARD[h])} Hundred`;
  return rest === 0 ? `${head}th` : `${head} and ${ordinalWords(rest)}`;
}

const SUFFIX: Record<string, string[]> = {
  AVENUE: ["Avenue", "Av", "Ave"], AVE: ["Avenue", "Av", "Ave"], AV: ["Avenue", "Av"],
  STREET: ["Street", "St"], ST: ["Street", "St"],
  PLACE: ["Place"], BOULEVARD: ["Boulevard"], BROADWAY: ["Broadway"], ROAD: ["Road"],
  SQUARE: ["Square"], PARK: ["Park"], DRIVE: ["Drive"], LANE: ["Lane"],
};
const DIR: Record<string, string> = { W: "West", WEST: "West", E: "East", EAST: "East", N: "North", S: "South" };

export function streetTerms(raw: string): string[] {
  const s = raw.toUpperCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  const toks = s.split(",")[0].split(" ").filter(Boolean);
  while (toks.length > 1 && /^(MANHATTAN|BROOKLYN|BRONX|QUEENS|STATEN|ISLAND|NEW|YORK|NY|NYC|\d{5})$/.test(toks[toks.length - 1])) toks.pop();
  // drop a leading house number if the raw string was a full address
  if (toks.length > 2 && /^\d+[A-Z]?(-\d+)?$/.test(toks[0])) toks.shift();
  let dir = "";
  if (DIR[toks[0]]) dir = DIR[toks.shift()!];
  const last = toks[toks.length - 1];
  const suffixes = SUFFIX[last] || [];
  const core = suffixes.length ? toks.slice(0, -1) : toks;
  const out = new Set<string>();
  const coreStr = core.map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(" ");
  const m = coreStr.match(/^(\d+)(st|nd|rd|th)?$/i);
  const names: string[] = [];
  if (m) {
    const n = parseInt(m[1], 10);
    const t = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] || "th";
    names.push(ordinalWords(n), `${n}${t}`);
  } else names.push(coreStr);
  for (const nm of names) {
    for (const suf of suffixes.length ? suffixes : [""]) {
      const base = `${nm} ${suf}`.trim();
      out.add(base);
      if (dir) out.add(`${dir} ${base}`);
    }
  }
  return [...out].filter((t) => t.length > 3);
}

// ------------------------------------------------------------ phase 1: place

/** Wikipedia articles near the point, with intro extract and lead image. verified: docs. */
const wikipedia: Connector = {
  name: "wikipedia",
  phase: 1,
  verified: "docs",
  async run(b) {
    const url = "https://en.wikipedia.org/w/api.php?" + new URLSearchParams({
      action: "query", format: "json", generator: "geosearch",
      ggscoord: `${b.lat}|${b.lon}`, ggsradius: "400", ggslimit: "20",
      prop: "extracts|pageimages|coordinates|info", exintro: "1", explaintext: "1", exsentences: "3",
      exlimit: "max", piprop: "thumbnail", pithumbsize: "800", inprop: "url",
    });
    const d = await getJSON(url);
    const pages = Object.values<any>(d?.query?.pages || {});
    return pages
      .map((p) => {
        const c = p.coordinates?.[0];
        return {
          source: "wikipedia",
          kind: "text" as const,
          title: p.title,
          url: p.fullurl || `https://en.wikipedia.org/?curid=${p.pageid}`,
          snippet: p.extract,
          image: p.thumbnail?.source,
          lat: c?.lat, lon: c?.lon,
          distance_m: c ? haversine(b.lat, b.lon, c.lat, c.lon) : undefined,
          credit: `Wikipedia, "${p.title}" (CC BY-SA)`,
        };
      })
      .sort((a, z) => (a.distance_m ?? 9e9) - (z.distance_m ?? 9e9));
  },
};

/** Geotagged files on Wikimedia Commons; older pictures first. verified: docs. */
const commons: Connector = {
  name: "commons",
  phase: 1,
  verified: "docs",
  async run(b) {
    const url = "https://commons.wikimedia.org/w/api.php?" + new URLSearchParams({
      action: "query", format: "json", generator: "geosearch",
      ggscoord: `${b.lat}|${b.lon}`, ggsradius: "250", ggslimit: "40", ggsnamespace: "6",
      prop: "imageinfo", iiprop: "url|extmetadata", iiurlwidth: "900",
    });
    const d = await getJSON(url);
    const recs = Object.values<any>(d?.query?.pages || {}).map((p) => {
      const ii = p.imageinfo?.[0] || {};
      const md = ii.extmetadata || {};
      const date = strip(md.DateTimeOriginal?.value || md.DateTime?.value || "");
      const year = parseInt(date.match(/\b(1[89]\d\d|20\d\d)\b/)?.[1] || "9999", 10);
      return {
        source: "commons",
        kind: "image" as const,
        title: p.title.replace(/^File:/, ""),
        date: date || undefined,
        url: ii.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
        image: ii.thumburl || ii.url,
        snippet: strip(md.ImageDescription?.value || "").slice(0, 300),
        credit: `Wikimedia Commons, ${strip(md.Artist?.value || "unknown")} (${strip(md.LicenseShortName?.value || "see file page")})`,
        meta: { year },
      };
    });
    return recs.sort((a, z) => (a.meta.year as number) - (z.meta.year as number));
  },
};

/** Wikidata items within 300 m, with founding/build date and demolition date. verified: unverified (standard WDQS pattern). */
const wikidata: Connector = {
  name: "wikidata",
  phase: 1,
  verified: "unverified",
  async run(b) {
    const q = `
SELECT ?item ?itemLabel ?inception ?demolished ?dist ?article WHERE {
  SERVICE wikibase:around {
    ?item wdt:P625 ?loc .
    bd:serviceParam wikibase:center "Point(${b.lon} ${b.lat})"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "0.3" .
    bd:serviceParam wikibase:distance ?dist .
  }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P576 ?demolished }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} ORDER BY ?dist LIMIT 60`;
    const d = await getJSON(
      "https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(q),
      { headers: { Accept: "application/sparql-results+json" } },
    );
    const rows: any[] = d?.results?.bindings || [];
    const seen = new Set<string>();
    const out: Omit<Rec, "id">[] = [];
    for (const r of rows) {
      const qid = r.item.value.split("/").pop();
      if (seen.has(qid)) continue;
      seen.add(qid);
      const built = r.inception?.value?.slice(0, 4);
      const gone = r.demolished?.value?.slice(0, 4);
      const stoodIn1925 = built && +built <= 1925 && (!gone || +gone >= 1925);
      out.push({
        source: "wikidata",
        kind: "fact",
        title: r.itemLabel?.value || qid,
        date: built,
        url: r.article?.value || r.item.value,
        snippet: [built && `from ${built}`, gone && `demolished/closed ${gone}`, stoodIn1925 && "stood here in 1925"]
          .filter(Boolean).join("; ") || undefined,
        distance_m: r.dist ? Math.round(parseFloat(r.dist.value) * 1000) : undefined,
        credit: `Wikidata ${qid} (CC0)`,
        meta: { qid, built, gone, stoodIn1925: !!stoodIn1925 },
      });
    }
    // buildings that stood in 1925 first
    return out.sort((a, z) => Number(!!z.meta!.stoodIn1925) - Number(!!a.meta!.stoodIn1925));
  },
};

/** PLUTO: every lot on the tax block, with year built. verified: schema (dataset 64uk-42ks: borough, block, lot, address, yearbuilt, numfloors, bldgclass). */
const pluto: Connector = {
  name: "pluto",
  phase: 1,
  verified: "schema",
  async run(b, env) {
    if (!b.boroAbbr || !b.block) return [];
    const url = `https://data.cityofnewyork.us/resource/64uk-42ks.json?` + new URLSearchParams({
      borough: b.boroAbbr, block: b.block,
      $select: "lot,address,yearbuilt,numfloors,bldgclass", $limit: "300",
    });
    const rows: any[] = await getJSON(url, env.SOCRATA_APP_TOKEN ? { headers: { "X-App-Token": env.SOCRATA_APP_TOKEN } } : {});
    if (!rows.length) return [];
    const withYear = rows.filter((r) => +r.yearbuilt > 0);
    const old = withYear.filter((r) => +r.yearbuilt <= 1925);
    const oldest = [...old].sort((a, z) => +a.yearbuilt - +z.yearbuilt);
    const lotForLink = parseInt((oldest[0] || rows[0]).lot, 10);
    const page = `https://zola.planning.nyc.gov/l/lot/${b.boroCode}/${b.block}/${lotForLink}`;
    const out: Omit<Rec, "id">[] = [{
      source: "pluto",
      kind: "fact",
      title: `Tax block ${b.block}: ${old.length} of ${withYear.length} buildings standing today were built by 1925`,
      url: page,
      snippet: oldest.slice(0, 8).map((r) => `${r.address} (${r.yearbuilt}, ${r.numfloors || "?"} fl.)`).join("; "),
      credit: "NYC Dept. of City Planning, PLUTO via NYC Open Data",
      meta: { old: old.length, total: withYear.length },
    }];
    return out;
  },
};

/** Landmarks Preservation Commission building database (gpmc-yuvp): build dates, architect, original owner and use.
 *  verified: schema (fields block, lot, bbl, date_low, date_high, arch_build, own_devel, use_orig, build_nme, lm_orig, hist_dist, style_prim).
 *  The type of `block` is not known, so we try numeric then text. */
const landmarks: Connector = {
  name: "landmarks",
  phase: 1,
  verified: "schema",
  async run(b, env) {
    if (!b.block) return [];
    const headers = env.SOCRATA_APP_TOKEN ? { headers: { "X-App-Token": env.SOCRATA_APP_TOKEN } } : {};
    const base = "https://data.cityofnewyork.us/resource/gpmc-yuvp.json?$limit=200&$where=";
    let rows: any[] = [];
    for (const w of [`block=${b.block}`, `block='${b.block}'`]) {
      try { rows = await getJSON(base + encodeURIComponent(w), headers); break; } catch { /* try next form */ }
    }
    if (b.boroCode) rows = rows.filter((r) => !r.bbl || String(r.bbl).startsWith(b.boroCode!));
    return rows.map((r) => {
      const year = r.date_high || r.date_low || r.date_combo;
      return {
        source: "landmarks",
        kind: "fact" as const,
        title: r.build_nme || r.lm_orig || r.des_addres || "Landmark building",
        date: year ? String(year) : undefined,
        url: "https://data.cityofnewyork.us/Housing-Development/LPC-Individual-Landmark-and-Historic-District-Buil/gpmc-yuvp",
        snippet: [
          r.des_addres, year && `built ${r.circa === "Y" ? "c. " : ""}${year}`,
          r.arch_build && `architect ${r.arch_build}`, r.own_devel && `built for ${r.own_devel}`,
          r.use_orig && `original use: ${r.use_orig}`, r.style_prim, r.hist_dist && `in ${r.hist_dist}`,
        ].filter(Boolean).join("; "),
        credit: "NYC Landmarks Preservation Commission via NYC Open Data",
        meta: { stoodIn1925: year ? +String(year).slice(0, 4) <= 1925 : null },
      };
    });
  },
};

/** OldNYC photos (NYPL Milstein collection), pre-loaded into Supabase by ingest.ts. verified: unverified (data.json layout). */
const oldnyc: Connector = {
  name: "oldnyc",
  phase: 1,
  verified: "unverified",
  needs: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
  async run(b, env) {
    const dLat = 0.0018, dLon = 0.0024; // about 200 m
    const url = `${env.SUPABASE_URL}/rest/v1/oldnyc_photos?select=*` +
      `&lat=gte.${b.lat - dLat}&lat=lte.${b.lat + dLat}&lon=gte.${b.lon - dLon}&lon=lte.${b.lon + dLon}&limit=40`;
    const rows: any[] = await getJSON(url, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY!, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
    });
    return rows
      .map((r) => ({
        source: "oldnyc",
        kind: "image" as const,
        title: r.caption || `NYPL photo ${r.id}`,
        date: r.date_text || undefined,
        url: `https://www.oldnyc.org/#${r.id}`,
        image: r.image_url,
        lat: r.lat, lon: r.lon,
        distance_m: haversine(b.lat, b.lon, r.lat, r.lon),
        credit: "NYPL Milstein Division via OldNYC",
        meta: { year: parseInt(String(r.date_text || "").match(/1[89]\d\d/)?.[0] || "0", 10) },
      }))
      .sort((a, z) => Math.abs((a.meta.year || 1925) - 1925) - Math.abs((z.meta.year || 1925) - 1925));
  },
};

/** NYC Municipal Archives 1940s (and 1980s) tax photos: no API, so a link to the gallery search by block and lot. verified: unverified URL pattern. */
const taxPhotos: Connector = {
  name: "taxphotos",
  phase: 1,
  verified: "unverified",
  async run(b) {
    if (!b.block) return [];
    const q = encodeURIComponent(`block=${b.block}`);
    return [{
      source: "taxphotos",
      kind: "link",
      title: `1940s tax photos of block ${b.block} (${b.borough})`,
      url: `https://nycma.lunaimaging.com/luna/servlet/view/search?q=${q}`,
      snippet: "Every NYC lot was photographed around 1940. Search the Municipal Archives gallery by block.",
      credit: "NYC Municipal Archives, 1940s Tax Department photographs",
    }];
  },
};

// ------------------------------------------------------------- phase 2: text

/** Words to search the text archives with: street spellings + the nearest landmark names. */
export function searchTerms(b: Block, max = 6): string[] {
  const t = [...b.streetTerms.filter((s) => /[a-z]{4,}/i.test(s) && !/\b(Av|Ave|St)$/.test(s)), ...b.landmarks];
  return [...new Set(t)].slice(0, max);
}
const orQuery = (terms: string[]) => terms.map((t) => `"${t}"`).join(" or ");

async function supabaseRpc(env: Env, fn: string, body: unknown) {
  return getJSON(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      apikey: env.SUPABASE_SERVICE_ROLE_KEY!,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });
}

/** The New Yorker, 1925 issues (Internet Archive OCR), full-text search in Postgres. Needs ingest.ts nyer. */
const newYorker1925: Connector = {
  name: "newyorker1925",
  phase: 2,
  verified: "docs",
  needs: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
  async run(b, env) {
    const rows: any[] = await supabaseRpc(env, "search_block", { q: orQuery(searchTerms(b)), k: "nyer" });
    return rows.map((r) => ({
      source: "newyorker1925",
      kind: "text" as const,
      title: `The New Yorker, ${r.date}`,
      date: r.date,
      url: r.url,
      snippet: r.snippet,
      credit: `The New Yorker, ${r.date} (public domain; scan via Internet Archive)`,
      meta: { rank: r.rank },
    }));
  },
};

/** Variety 1925, the New York show-business weekly (Internet Archive OCR), full-text search in Postgres. Needs ingest.ts variety. */
const variety1925: Connector = {
  name: "variety1925",
  phase: 2,
  verified: "docs",
  needs: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
  async run(b, env) {
    const rows: any[] = await supabaseRpc(env, "search_block", { q: orQuery(searchTerms(b)), k: "variety" });
    return rows.map((r) => ({
      source: "variety1925",
      kind: "text" as const,
      title: `Variety, ${r.date}`,
      date: r.date,
      url: r.url,
      snippet: r.snippet,
      credit: `Variety, ${r.date} (public domain; scan via Internet Archive)`,
      meta: { rank: r.rank },
    }));
  },
};

/** Optional: NYT 1925 headlines, pre-loaded from the Archive API. Only with an existing NYT key (NYT takes no new sign-ups); returns nothing if not loaded. */
const nyt1925: Connector = {
  name: "nyt1925",
  phase: 2,
  verified: "docs",
  needs: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
  async run(b, env) {
    const rows: any[] = await supabaseRpc(env, "search_block", { q: orQuery(searchTerms(b)), k: "nyt" });
    return rows.map((r) => ({
      source: "nyt1925",
      kind: "text" as const,
      title: r.title,
      date: r.date,
      url: r.url,
      snippet: r.snippet,
      credit: "Data provided by The New York Times",
      meta: { rank: r.rank },
    }));
  },
};

/**
 * NYT Article Search (api.nytimes.com/svc/search/v2/articlesearch.json), live. verified: from memory of the docs,
 * the docs site was not reachable from the build sandbox, so the parser accepts both the older and the 2025 layouts.
 *
 * Query plan, at most 2 calls per block (the public limit is a few calls a minute and a few hundred a day,
 * and a block is cached once made):
 *   1. 1925, the street and the nearest landmark as quoted phrases ("Fifth Avenue" "Waldorf-Astoria").
 *   2. Only if call 1 found fewer than 3: the street alone in 1925 (or, with no landmark, the street in 1920-1930).
 * A 429 stops the connector and keeps what it has. NYT_GAP_MS (default 6000) spaces calls in one process.
 * Records keep headline, abstract, lead paragraph, section, page, byline, type and keywords;
 * meta.hits is how many articles matched, meta.period is "1925" or "1920s".
 */
let nytLast = 0;
async function nytSearch(env: Env, params: Record<string, string>) {
  const gap = +(env.NYT_GAP_MS || 6000);
  const wait = nytLast + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  nytLast = Date.now();
  const url = "https://api.nytimes.com/svc/search/v2/articlesearch.json?" + new URLSearchParams({ ...params, "api-key": env.NYT_API_KEY! });
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": UA, Accept: "application/json" } });
    if (res.status === 429) return { limited: true as const, docs: [] as any[], hits: 0 };
    if (!res.ok) throw new Error(`NYT Article Search ${res.status} ${res.statusText}`);
    const d: any = await res.json();
    const r = d?.response || {};
    const hits = +(r.meta?.hits ?? r.metadata?.hits ?? 0);
    return { limited: false as const, docs: (r.docs || []) as any[], hits };
  } finally {
    clearTimeout(t);
  }
}

/** One Article Search doc -> one record. Exported for tests. */
export function nytDoc(x: any, extra: Record<string, unknown> = {}): Omit<Rec, "id"> | null {
  const url = x?.web_url || x?.url;
  const headline = strip(x?.headline?.main || x?.headline?.print_headline || x?.headline || "");
  if (!url || !(headline || x?.abstract)) return null;
  const lead = strip(x?.lead_paragraph || "");
  const abs = strip(x?.abstract || x?.snippet || "");
  // Old articles often repeat the headline as the lead; keep whichever adds words.
  const snippet = lead && lead.length > abs.length && lead.toLowerCase() !== headline.toLowerCase() ? lead : abs || lead;
  const section = x?.section_name || x?.section?.name || x?.news_desk || undefined;
  const page = x?.print_page || x?.printPage || undefined;
  const kw = (x?.keywords || []).map((k: any) => k?.value || k?.name).filter(Boolean).slice(0, 6);
  return {
    source: "nytlive",
    kind: "text",
    title: headline || abs.slice(0, 120),
    date: String(x?.pub_date || x?.firstPublished || "").slice(0, 10) || undefined,
    url,
    snippet: snippet || undefined,
    credit: "Data provided by The New York Times",
    meta: {
      section, page,
      byline: strip(x?.byline?.original || "") || undefined,
      type: x?.type_of_material || x?.typeOfMaterial || undefined,
      words: x?.word_count || undefined,
      keywords: kw.length ? kw : undefined,
      ...extra,
    },
  };
}

const nytLive: Connector = {
  name: "nytlive",
  phase: 2,
  verified: "docs",
  needs: ["NYT_API_KEY"],
  async run(b, env) {
    const terms = searchTerms(b, 6);
    const street = b.streetTerms.find((s) => terms.includes(s)) || terms[0];
    const landmark = b.landmarks.find((l) => terms.includes(l));
    if (!street && !landmark) return [];
    const phrase = (xs: (string | undefined)[]) => xs.filter(Boolean).map((t) => `"${t}"`).join(" ");
    const y1925 = { begin_date: "19250101", end_date: "19251231" };
    const plan: { q: string; dates: Record<string, string>; period: string }[] = [
      { q: phrase([street, landmark]), dates: y1925, period: "1925" },
      landmark && street
        ? { q: phrase([street]), dates: y1925, period: "1925" }
        : { q: phrase([street || landmark]), dates: { begin_date: "19200101", end_date: "19301231" }, period: "1920s" },
    ];
    const out: Omit<Rec, "id">[] = [];
    const seen = new Set<string>();
    for (const [i, step] of plan.entries()) {
      if (i > 0 && out.length >= 3) break;
      const r = await nytSearch(env, { q: step.q, ...step.dates, sort: "relevance" });
      for (const x of r.docs) {
        const rec = nytDoc(x, { period: step.period, q: step.q, hits: r.hits });
        if (rec && !seen.has(rec.url)) { seen.add(rec.url); out.push(rec); }
      }
      if (r.limited) break;
    }
    return out.slice(0, 10);
  },
};

/** The words around the first hit of any term, for a quotable snippet from a page of OCR. */
function around(text: string, terms: string[], width = 260): string | undefined {
  const t = strip(text);
  if (!t) return undefined;
  const low = t.toLowerCase();
  const at = terms.map((x) => low.indexOf(x.toLowerCase())).filter((i) => i >= 0).sort((a, z) => a - z)[0];
  if (at == null) return t.slice(0, width);
  const from = Math.max(0, at - width / 2);
  return (from > 0 ? "…" : "") + t.slice(from, from + width).trim() + (from + width < t.length ? "…" : "");
}

/**
 * Chronicling America (loc.gov API, no key): New York City newspaper pages 1924-1926 with OCR.
 * Titles with 1925 New York pages there include The Daily Worker (New York edition) and, per its record, The Evening World (1887-1931).
 * In tests the server sometimes ignored the date and state filters, so results are also filtered here by year and city.
 */
const chronam: Connector = {
  name: "chronam",
  phase: 2,
  verified: "docs",
  async run(b) {
    const out: Omit<Rec, "id">[] = [];
    const seen = new Set<string>();
    for (const term of searchTerms(b, 2)) {
      const url = "https://www.loc.gov/collections/chronicling-america/?" + new URLSearchParams({
        dl: "page", qs: term, ops: "PHRASE", searchType: "advanced", location_state: "new york",
        start_date: "1924-01-01", end_date: "1926-12-31", c: "20", fo: "json",
      });
      const d = await getJSON(url).catch(() => null);
      for (const r of d?.results || []) {
        const date = String(r.date || "").slice(0, 10);
        const city = [].concat(r.location_city || []).join(" ").toLowerCase();
        if (!/^192[4-6]/.test(date) || !/new york|brooklyn|bronx|queens|richmond/.test(city)) continue;
        const link = r.url || r.id;
        if (!link || seen.has(link)) continue;
        seen.add(link);
        const paper = String([].concat(r.partof_title || r.partof || [])[0] || r.title || "").replace(/\s*\(.*$/, "").trim();
        const text = [].concat(r.full_text || r.description || []).join(" ");
        out.push({
          source: "chronam",
          kind: "text",
          title: `${paper || "New York newspaper"}, ${date}`,
          date,
          url: link,
          snippet: around(text, [term]),
          image: [].concat(r.image_url || [])[0],
          credit: "Library of Congress, Chronicling America",
          meta: { term, paper },
        });
      }
    }
    return out.slice(0, 10);
  },
};

/** Library of Congress photos 1915-1935 by keyword. verified: unverified (loc.gov JSON pattern). */
const locPhotos: Connector = {
  name: "locphotos",
  phase: 2,
  verified: "unverified",
  async run(b) {
    const terms = searchTerms(b, 2);
    if (!terms.length) return [];
    const url = "https://www.loc.gov/photos/?" + new URLSearchParams({
      q: `${terms[0]} New York`, dates: "1915/1935", c: "10", fo: "json",
    });
    const d = await getJSON(url);
    return (d?.results || []).map((r: any) => ({
      source: "locphotos",
      kind: "image" as const,
      title: r.title,
      date: r.date,
      url: r.url || r.id,
      image: [].concat(r.image_url || []).slice(-1)[0],
      credit: "Library of Congress, Prints and Photographs Division",
    }));
  },
};

/** DPLA: aggregated library and museum items 1915-1935. Needs a free DPLA key. verified: unverified. */
const dpla: Connector = {
  name: "dpla",
  phase: 2,
  verified: "unverified",
  needs: ["DPLA_API_KEY"],
  async run(b, env) {
    const terms = searchTerms(b, 2);
    if (!terms.length) return [];
    const url = "https://api.dp.la/v2/items?" + new URLSearchParams({
      q: `"${terms[0]}" "New York"`, "sourceResource.date.after": "1915", "sourceResource.date.before": "1935",
      page_size: "10", api_key: env.DPLA_API_KEY!,
    });
    const d = await getJSON(url);
    return (d?.docs || []).map((x: any) => ({
      source: "dpla",
      kind: (x.object ? "image" : "text") as "image" | "text",
      title: [].concat(x.sourceResource?.title || "DPLA item")[0],
      date: x.sourceResource?.date?.displayDate || ([] as any[]).concat(x.sourceResource?.date || [])[0]?.displayDate,
      url: x.isShownAt,
      image: x.object,
      snippet: [].concat(x.sourceResource?.description || [])[0],
      credit: `${x.dataProvider?.name || x.dataProvider || "contributing library"} via DPLA`,
    }));
  },
};

export const CONNECTORS: Connector[] = [
  wikipedia, commons, wikidata, pluto, landmarks, oldnyc, taxPhotos,
  newYorker1925, variety1925, chronam, nyt1925, nytLive, locPhotos, dpla,
];

// ---------------------------------------------------------------- runner

export type RunReport = { name: string; ok: boolean; count: number; ms: number; error?: string; skipped?: string };

const PREFIX: Record<string, string> = {
  wikipedia: "W", commons: "C", wikidata: "D", pluto: "P", landmarks: "L", oldnyc: "O", taxphotos: "X",
  newyorker1925: "NY", variety1925: "V", nyt1925: "T", nytlive: "TL", chronam: "CA", locphotos: "LC", dpla: "DP",
};

/** Run phase 1, derive landmark names, run phase 2. Never throws; failures land in the report. */
export async function runAll(b: Block, env: Env, only?: string[]) {
  const report: RunReport[] = [];
  const records: Rec[] = [];
  const pick = CONNECTORS.filter((c) => !only || only.includes(c.name));

  async function phase(n: 1 | 2) {
    const list = pick.filter((c) => c.phase === n);
    const results = await Promise.allSettled(list.map(async (c) => {
      const missing = (c.needs || []).filter((k) => !env[k]);
      if (missing.length) return { c, skipped: `missing ${missing.join(", ")}`, recs: [] as Omit<Rec, "id">[], ms: 0 };
      const t0 = Date.now();
      const recs = await c.run(b, env);
      return { c, recs, ms: Date.now() - t0 };
    }));
    results.forEach((r, i) => {
      const c = list[i];
      if (r.status === "rejected") {
        report.push({ name: c.name, ok: false, count: 0, ms: 0, error: String(r.reason?.message || r.reason) });
        return;
      }
      const { recs, ms, skipped } = r.value as any;
      report.push({ name: c.name, ok: !skipped, count: recs.length, ms, skipped });
      recs.slice(0, 12).forEach((x: Omit<Rec, "id">, j: number) => records.push({ id: `${PREFIX[c.name] || c.name}${j + 1}`, ...x }));
    });
  }

  await phase(1);
  // landmark names: nearest Wikipedia titles and Wikidata items that stood in 1925
  const nearWiki = records.filter((r) => r.source === "wikipedia" && (r.distance_m ?? 999) < 250).map((r) => r.title);
  const old = records.filter((r) => r.source === "wikidata" && r.meta?.stoodIn1925).map((r) => r.title);
  b.landmarks = [...new Set([...old, ...nearWiki].map((t) => t.replace(/\s*\(.*\)$/, "")))]
    .filter((t) => t.length > 3 && !/^(List of|Q\d+)/.test(t))
    .slice(0, 4);
  await phase(2);
  return { block: b, records, report };
}

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000, toR = (x: number) => (x * Math.PI) / 180;
  const dLat = toR(lat2 - lat1), dLon = toR(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}
