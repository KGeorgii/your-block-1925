# Setting up the Your Block site on Supabase

About 25 minutes end to end, most of it waiting on ingest. Commands run from the `your-block` folder.

What you end up with:

- **Supabase:** Postgres with the archives and the `pages` table, Realtime on `pages`, and one Edge Function, `compose-block`.
- **The website:** static pages in `web/`, hosted on Vercel. `index.html` is a map of New York: a visitor clicks a block (or, if they want, types an address) and gets the magazine page. `wall.html` holds the five screens for the room: newsstand wall, front page, city map, then-and-now and 1925 timeline.

**Privacy:** everything works at the level of the tax block. The map sends only the clicked point; a typed address is used for one lookup and thrown away. Each saved page keeps the block label (for example "Fifth Avenue · block 835 · Midtown"), the point rounded to about 100 m and the block number, never a house number or a typed address.

You need: Node 20 or newer, a Supabase account, a Vercel account, and no API keys at all. No AI key: the page is written by a rule-based editor (`editor.ts`) from the archive records, and Supabase's built-in gte-small model, which needs no key, picks the passages that fit best.

## 1. Create the Supabase project (3 min)

1. supabase.com/dashboard → **New project**. Pick region **East US**, set a database password, wait for it to start.
2. Open **Project Settings → API** (or the **Connect** button) and copy three things:
   - the **Project URL** (`https://<ref>.supabase.co`; `<ref>` is your project ref)
   - the **anon** or **publishable** key (goes in the browser)
   - the **service_role** or **secret** key (server only: never in `web/`, never in a commit)

## 2. Create the tables (1 min)

**SQL Editor → New query**, paste all of `schema.sql`, **Run**. Then in **Table Editor** you should see `nyer_chunks`, `paper_chunks`, `oldnyc_photos` and `pages` (plus an empty `nyt_1925`, which only matters if you already hold an NYT key). If you ran an older `schema.sql` before, run the new one again: it adds `paper_chunks` and changes `search_block`, and leaves your rows alone.

The script also turns on Realtime for `pages` and lets anyone read it (row level security with a read-only policy). Only the Edge Function writes, with the service role key.

## 2b. The 1925 newspapers (no key)

The New York Times no longer issues new API keys, so the newspaper side now comes from two keyless sources:

- **Variety, 1925** (`ingest.ts variety`): all 52 weekly issues, scanned and public domain, read from the Internet Archive (the same host as the New Yorker text, which your smoke test already reached). Loaded once into `paper_chunks` and searched in Postgres. This is the main newspaper source.
- **Chronicling America** (the `chronam` connector, loc.gov): asked live for New York pages from 1924–1926, such as the Daily Worker and the Evening World. loc.gov may not answer from the venue; when it doesn't, the page just leaves it out.

The NYT code is still in the repo for anyone who already has a key, but it is off unless `NYT_API_KEY` is set.

## 3. Local setup and smoke test (3 min)

```bash
npm i
export SUPABASE_URL=https://<ref>.supabase.co
export SUPABASE_SERVICE_ROLE_KEY=<service role key>
bash smoke.sh
```

Every block of `smoke.sh` prints its answer and then `[HTTP code]`. You want 200 with JSON (the two OCR lines print text). The Variety search should show `numFound` 52. `[HTTP 000]` means a timeout or no connection. The two loc.gov lines are optional: if they fail, the page still works without them. The NYT lines are skipped unless you already have a real key. A source that fails is skipped later, so note it and move on.

## 4. Load the archives (start now, runs in the background)

```bash
npx tsx ingest.ts variety &             # 52 Variety 1925 issues from the Internet Archive, a few min
npx tsx ingest.ts nyer --max 20 &       # 20 New Yorker 1925 issues, a few min
npx tsx ingest.ts oldnyc --inspect      # check the data.json layout first
npx tsx ingest.ts oldnyc                # then load the photos
```

Check in **Table Editor** that rows are arriving. Then try one block from the laptop, without saving:

```bash
npx tsx yourblock.ts --at 40.7484,-73.9857 --no-save      # a point, as the map sends it
npx tsx yourblock.ts "350 5th Ave, Manhattan" --no-save    # or an address
```

## 5. Deploy the Edge Function (5 min)

```bash
npx supabase login
npx supabase init                       # makes supabase/config.toml; say no to the VS Code questions
npx supabase link --project-ref <ref>
bash sync-edge.sh                       # copies connectors.ts, editor.ts and yourblock.ts into supabase/functions/_shared
npx supabase functions deploy compose-block --no-verify-jwt
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` already exist inside Edge Functions, so you don't set them. Run `bash sync-edge.sh` again before every deploy if you change `connectors.ts`, `editor.ts` or `yourblock.ts`.

Test it:

```bash
curl -s -X POST "https://<ref>.supabase.co/functions/v1/compose-block" \
  -H "Content-Type: application/json" \
  -d '{"lat":40.7484,"lon":-73.9857,"byline":"G"}'
```

You should get back `{"id":"…","ranked":"meaning","place":"Fifth Avenue · block 835 · …","report":[…]}` and see a new row in `pages`. Logs are under **Edge Functions → compose-block → Logs**.

`--no-verify-jwt` makes the function public so the room can use it without signing in. A new block costs nothing beyond your Supabase plan, and a block someone already made comes from the cache. `"ranked":"meaning"` means gte-small chose the passages; `"keyword"` means it was unavailable and the editor used the search order instead, which still gives a full page.

## 6. Put up the website (5 min)

1. Edit `web/config.js`: paste the Project URL and the anon / publishable key.
2. Try it locally:

```bash
npx serve web                           # open the address it prints, click a block, then open /wall.html in a second tab
```

3. Deploy:

```bash
cd web
npx vercel deploy --prod                # first time: log in, accept the defaults, framework "Other"
cd ..
```

Vercel prints the site address. Share `https://<site>/`: the map picker and the page view (every QR code on the screens points here). Screens for the projector, all updating live:

| Screen | Address | What it does |
|---|---|---|
| Newsstand wall | `/wall.html` | Grid of covers; a new one drops in with a red outline |
| Front page | `/wall.html?mode=front` | Newest page full screen, rotating every 15 s, with a ticker |
| City map | `/wall.html?mode=map` | A pin per page; the map flies to each new one and shows its cover |
| Then and now | `/wall.html?mode=thennow` | Old photo over a recent Commons photo, the slider sweeps by itself; rotates every 20 s through blocks that have both |
| 1925 timeline | `/wall.html?mode=timeline` | Every cited 1925 source in its month column; faded cards are period text found but not cited |
| All in turn | `/wall.html?mode=cycle` | The five screens above, 30 s each |

Hover the bottom-right corner of any screen for links to the others. Each visitor's page view also shows the then-and-now slider under the page when the block has both photos.

## 7. Pre-warm before the demo (3 min)

Click these on the map (or run `npx tsx yourblock.ts "<address>" --byline G` for each):
350 5th Ave · 1 Times Square · 59 W 44th St · 2 Park Ave · 120 Wall St · Washington Square.
Spread them out so the city map has pins in more than one place. They then load instantly from the cache, since any click on the same block reuses its page.

## Optional

- **Auth:** not needed. If you want names tied to people, turn on **Authentication → Sign In / Providers → Anonymous sign-ins** and send the user id along; the wall works without it.
- **Storage:** make a public bucket `covers` (**Storage → New bucket**, Public) if you want to save a PNG of each cover for sharing. Nothing in the code needs it.

## If something breaks

| What you see | Likely cause | Fix |
|---|---|---|
| Form says "Failed to send a request to the Edge Function" | Function not deployed, or wrong URL in `config.js` | Re-run step 5's deploy; check `config.js` |
| 401 from the function | Deployed without `--no-verify-jwt` | Deploy again with the flag |
| Error mentions a missing module | `_shared` copies are stale or missing | `bash sync-edge.sh`, deploy again |
| The function times out | A slow outside source (usually Chronicling America or Commons) | Try again (the cache keeps the block once it works), or drop that source with `--only` locally to find it |
| Wall does not update live | Realtime not on for `pages` | **Database → Publications → supabase_realtime**, tick `pages` |
| Chronicling America or LoC photos print nothing, or `[HTTP 000]` | loc.gov slow or blocked from the venue | Nothing to do: the page uses Variety and the other sources without it |
| No Variety lines on pages | `ingest.ts variety` not finished, or `schema.sql` not rerun | Check row count in `paper_chunks`; rerun `schema.sql` if the table is missing |
| Pages have no 1925 text | Ingest not finished | Check row counts in `nyer_chunks` and `paper_chunks` |
| Pictures don't show | No photo found near the block | Expected for some blocks; the page shows a plain panel |
| Map pick gives a page with no city records (no PLUTO or landmarks) | The reverse lookup returned no block number | Check the "Geosearch reverse" line of `smoke.sh` for `bbl`; typed addresses still work |
| Then-and-now screen says no block has both photos | No pre-1960 photo plus a 2000-or-later Commons photo yet | Pre-warm Midtown blocks; OldNYC and Commons cover them well |
| Map shows no tiles | Tile host blocked on the venue network | The pins and covers still work; try another network or a phone hotspot |

## Optional: let Claude write the prose

The default page needs no AI key. If you later want Claude to write the article instead of the templates, run `npm i @anthropic-ai/sdk`, set `ANTHROPIC_API_KEY` (or run `ant auth login`), and add `--claude` to the local command, for example `npx tsx yourblock.ts --at 40.7484,-73.9857 --claude`. The code is in `extras/claude.ts`; the deployed function never uses it.
