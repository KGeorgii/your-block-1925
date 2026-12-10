// OPTIONAL extra, not used by default. The site and the Edge Function run without it.
// Writes the page with Claude instead of the rule-based editor.  npm i @anthropic-ai/sdk, set ANTHROPIC_API_KEY, then
//   npx tsx yourblock.ts --at 40.7484,-73.9857 --claude
import Anthropic from "@anthropic-ai/sdk";
import type { Block, Rec, Env } from "../connectors.ts";
import type { Page } from "../editor.ts";


const SYSTEM = `You are the editor of a New York magazine in 1925. You write one page about a single
city block as it was around 1925, in a lively but factual period voice.
Rules:
- Use ONLY the evidence given and any web search results. Never invent names, dates or events.
- Every paragraph ends with the evidence ids it rests on, e.g. [NY3][W1]. A paragraph with no ids will be deleted.
- Period text (NY*, T*, TL*, CA*) gives the 1925 voice; Wikipedia (W*), Wikidata (D*), landmarks (L*) give building facts;
  PLUTO (P*) says which buildings standing today were already there. Say plainly when a building came later.
- Web search is only for pages on nytimes.com and newyorker.com about this block's history; cite them by URL.
- "from_the_archive" quotes must be copied word for word from a snippet.
- Write about the block as a whole. Do not print a house number for the reader's own building.
Return ONLY one JSON object in a \`\`\`json fence:
{"headline": str, "dek": str, "cover_id": id of the best 1910s-1930s image or null,
 "paragraphs": [{"text": str, "cites": [ids or urls]}], "from_the_archive": [{"id": id, "quote": str}]}
Four to six short paragraphs.`;

function evidencePack(b: Block, recs: Rec[]) {
  const lines = recs.map((r) =>
    [r.id, r.source, r.date || "", r.title, r.url, (r.snippet || "").replace(/\s+/g, " ").slice(0, 400), r.image ? "[has image]" : ""]
      .join(" | "));
  return `Block: ${b.label} (${b.neighborhood || b.borough || "New York"}), lat ${b.lat}, lon ${b.lon}, BBL ${b.bbl || "?"}
Street spellings: ${b.streetTerms.join(", ")}
Nearby landmarks: ${b.landmarks.join(", ") || "none found"}

Evidence:
${lines.join("\n")}`;
}

export async function composePage(b: Block, recs: Rec[], env: Env): Promise<{ page: Page; webSources: { url: string; title: string }[] }> {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: evidencePack(b, recs) }];
  const params = {
    model: "claude-opus-5-5",
    max_tokens: 8000,
    system: SYSTEM,
    output_config: { effort: "low" },
    tools: [{
      type: "web_search_20260318",
      name: "web_search",
      max_uses: 2,
      allowed_domains: ["nytimes.com", "newyorker.com"],
    }],
  } as const;

  let content: any[] = [];
  for (let turn = 0; turn < 3; turn++) {
    let res: any;
    try {
      // Server-side refusal fallback (beta). If your key or SDK rejects it, the plain call below runs.
      res = await (client.beta.messages.create as any)({
        ...params, messages, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      });
    } catch (e: any) {
      if (e?.status !== 400) throw e;
      res = await (client.messages.create as any)({ ...params, messages });
    }
    if (res.stop_reason === "refusal") throw new Error(`Claude declined (${res.stop_details?.category || "no category"})`);
    content = content.concat(res.content);
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content });
  }

  const text = content.filter((c) => c.type === "text").map((c) => c.text).join("");
  const json = text.match(/```json\s*([\s\S]*?)```/)?.[1] ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const page: Page = JSON.parse(json);

  const webSources: { url: string; title: string }[] = [];
  for (const c of content) {
    if (c.type === "web_search_tool_result" && Array.isArray(c.content)) {
      for (const r of c.content) if (r.url) webSources.push({ url: r.url, title: r.title || r.url });
    }
  }

  // Keep only cited paragraphs, only real ids/urls, only quotes that really appear in a snippet.
  const ids = new Set(recs.map((r) => r.id));
  const urls = new Set(webSources.map((w) => w.url));
  page.paragraphs = (page.paragraphs || [])
    .map((p) => ({ ...p, cites: (p.cites || []).filter((c) => ids.has(c) || urls.has(c)) }))
    .filter((p) => p.cites.length > 0);
  const snip = new Map(recs.map((r) => [r.id, (r.snippet || "").replace(/\s+/g, " ")]));
  page.from_the_archive = (page.from_the_archive || []).filter((q) => snip.get(q.id)?.includes(q.quote.replace(/\s+/g, " ")));
  if (page.cover_id && !recs.find((r) => r.id === page.cover_id && r.image)) page.cover_id = undefined;
  return { page, webSources };
}

