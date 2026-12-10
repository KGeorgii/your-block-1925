# Your Block, 1925

Click a block on a map of New York (or type an address), get a 1925 magazine page about that block, built only from cited archive records. Only the block is ever saved, never an address.

None of the outside calls below were run from the machine that wrote this code (its network blocks these hosts). Run `smoke.sh` first: it hits every source once and tells you which ones answer.

## Run order (about 15 minutes before the clock starts)

```bash
npm i
bash smoke.sh                      # every source, one call each, with the HTTP status
```

1. In the Supabase SQL editor, run `schema.sql`.
2. Set env vars:

```bash
export SUPABASE_URL=https://<project>.supabase.co
export SUPABASE_SERVICE_ROLE_KEY=...     # server side only, never in the browser
export DPLA_API_KEY=...                  # optional
```

3. Load the archives into Postgres:

```bash
npx tsx ingest.ts nyer --max 20     # The New Yorker 1925 OCR from Internet Archive -> nyer_chunks
npx tsx ingest.ts variety           # Variety 1925, 52 weekly issues from Internet Archive -> paper_chunks
npx tsx ingest.ts oldnyc --inspect  # look at OldNYC data.json layout first
npx tsx ingest.ts oldnyc            # -> oldnyc_photos
```

4. Make a page:

```bash
npx tsx yourblock.ts "350 5th Ave, Manhattan" --byline G
npx tsx yourblock.ts --at 40.7484,-73.9857 --byline G          # a map point, as the picker sends it
npx tsx yourblock.ts "59 W 44th St, Manhattan" --no-save          # make the page, print it, save nothing
npx tsx yourblock.ts "350 5th Ave" --only wikipedia,pluto --json   # debug one or two sources
```

Flags: `--byline NAME`, `--only a,b`, `--no-save`, `--json`, `--fresh` (skip the cache of a block that already has a page), `--claude` (optional: Claude writes the prose; needs `npm i @anthropic-ai/sdk` and a key, see `extras/claude.ts`).

The page needs no AI key. `editor.ts` writes the headline, deck, paragraphs, captions and quotes from sentence templates in a 1920s magazine voice, filled only from the records found, and every sentence cites them. Quotes are copied word for word. In the Edge Function, Supabase's gte-small embeddings rank the passages by how well they fit the block; without them the editor keeps the search order.

## Connectors

Every connector takes the geocoded block and returns records of one shape: `id, source, kind (text|image|fact|link), title, date, url, snippet, image, credit`. The editor only cites those ids.

| Connector | Source | Finds by | Needs | Checked against |
|---|---|---|---|---|
| geocode | NYC Geosearch v2 (search, and reverse for map picks) | address or point → tax block | — | docs (reverse: unverified) |
| wikipedia | Wikipedia geosearch | place, 400 m | — | docs |
| commons | Wikimedia Commons geotagged files | place, 250 m | — | docs |
| wikidata | Wikidata SPARQL (built / demolished dates) | place, 300 m | — | not checked |
| pluto | NYC PLUTO (year built, every lot on the block) | tax block | — | dataset schema |
| landmarks | NYC Landmarks building database | tax block | — | dataset schema |
| oldnyc | OldNYC / NYPL Milstein photos (pre-loaded) | place | Supabase | not checked |
| taxphotos | Municipal Archives tax photos (link only) | block + lot | — | not checked |
| newyorker1925 | The New Yorker 1925 OCR (pre-loaded) | street and landmark names | Supabase | docs |
| variety1925 | Variety 1925 weekly issues, OCR text (pre-loaded) | street and landmark names | Supabase | public domain scans via Internet Archive |
| nyt1925 | Optional, only with an existing NYT key: 1925 headlines and abstracts (pre-loaded) | street and landmark names | Supabase | docs |
| nytlive | Optional, only with an existing NYT key (NYT takes no new sign-ups). Article Search, live: 1925 (street + landmark, then street), else 1920–1930; headline, abstract, lead, section, page, byline | street and landmark names | NYT_API_KEY | docs (the docs site was not reachable from the build sandbox) |
| chronam | Chronicling America (loc.gov) NY pages 1924–1926, filtered by date and city on our side; best-effort, loc.gov may not answer | street and landmark names | — | docs |
| locphotos | Library of Congress photos 1915–1935 | street and landmark names | — | not checked |
| dpla | DPLA items 1915–1935 | street and landmark names | DPLA_API_KEY | not checked |

Phase 1 runs the place connectors in parallel. Their nearest Wikipedia titles and Wikidata items that stood in 1925 become landmark names, which phase 2 adds to the street names ("Fifth Avenue", "Forty-fourth Street") for the text searches. A connector that is missing a key is skipped and shows in the report the script prints.

## Terms to keep on screen

- Variety 1925 and Chronicling America pages: public domain.
- NYT (only if you use an existing key): "Data provided by The New York Times", non-commercial use.
- The New Yorker 1925 issues: US publications from 1925 are public domain.
- Wikimedia: credit each picture as its file page says.
- Municipal Archives tax photos: linked, not copied.

## In an Edge Function

`connectors.ts` uses only `fetch`, so it runs in Deno. Import `geocode`, `runAll`, and the compose and save steps from `yourblock.ts`, and call them from a function the page form posts to.

## The website

`SETUP.md` walks through the Supabase project, the `compose-block` Edge Function (`supabase/functions/`) and the static site in `web/` (map block picker, plus five live screens in `wall.html`: newsstand wall, front page, city map, then-and-now, 1925 timeline), with every command.
