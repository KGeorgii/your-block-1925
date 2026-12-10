// compose-block: a map point {lat, lon} (or a typed address) in, saved page id out. No AI model, no API key.
// Either way the page is about the tax block; the typed address and the exact point are never saved.
// Deploy:  bash sync-edge.sh && npx supabase functions deploy compose-block --no-verify-jwt
// Secrets: none needed. Optional: npx supabase secrets set NYT_API_KEY=... (SUPABASE_URL and
//          SUPABASE_SERVICE_ROLE_KEY are already set inside Edge Functions)
import { blockAt, geocode, inNYC, runAll, type Block, type Env, type RunReport } from "../_shared/connectors.ts";
import { writePage, type Similarity } from "../_shared/editor.ts";
import { blockKey, cached, savePage } from "../_shared/yourblock.ts";

// Supabase's built-in embedding model (gte-small) runs inside Edge Functions with no key.
// The editor uses it to pick the 1925 passages closest in meaning to the block.
declare const Supabase: any;
let session: any;
const similarity: Similarity = async (query, texts) => {
  session ??= new Supabase.ai.Session("gte-small");
  const embed = (t: string) => session.run(t, { mean_pool: true, normalize: true }) as Promise<number[]>;
  const q = await embed(query);
  const vs = await Promise.all(texts.map(embed));
  return vs.map((v) => v.reduce((s, x, i) => s + x * q[i], 0)); // vectors are normalized: dot = cosine
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const { lat, lon, address, byline, fresh } = await req.json().catch(() => ({}));
    const name = typeof byline === "string" ? byline.trim().slice(0, 40) : undefined;
    const env = Deno.env.toObject() as Env;

    let b: Block;
    if (typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon)) {
      if (!inNYC(lat, lon)) return json({ error: "Pick a block inside New York City." }, 400);
      b = await blockAt(lat, lon);
    } else if (typeof address === "string" && address.trim().length >= 3 && address.length <= 160) {
      b = await geocode(address.trim());
    } else {
      return json({ error: "Pick a block on the map, or type a New York address." }, 400);
    }
    if (!fresh) {
      const hit = await cached(env, blockKey(b)).catch(() => undefined);
      if (hit) return json({ id: hit.id, cached: true, place: hit.place ?? hit.address });
    }

    const { records, report } = await runAll(b, env);
    const useEmbeddings = typeof Supabase !== "undefined" && !!Supabase?.ai?.Session;
    const { page, ranked } = await writePage(b, records, useEmbeddings ? { similarity } : {});
    const id = await savePage(env, b, page, records, [], name);
    return json({ id, ranked, place: b.label, report: report.map((r: RunReport) => ({ name: r.name, count: r.count, ok: r.ok })) });
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
