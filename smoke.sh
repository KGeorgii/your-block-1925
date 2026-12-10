#!/usr/bin/env bash
# Your Block, 1925 — minute-0 smoke test. Each line should print JSON (or text for the OCR file).
# Usage: bash smoke.sh   (NYT lines run only if you already have a real NYT_API_KEY; NYT takes no new sign-ups)
set -u
UA="YourBlock1925/0.1 (Supabase Builder Day demo)"
LAT=40.7484; LON=-73.9857
# Prints the first 500 bytes and the HTTP status, so an empty answer still says why (000 = timeout or no connection).
t() { printf '\n== %s\n' "$1"; shift; curl -s -m 15 -A "$UA" -w '\n[HTTP %{http_code}]' "$@" | tail -c 600; echo; }

t "Geosearch"        "https://geosearch.planninglabs.nyc/v2/search?text=350%205th%20Ave%20Manhattan&size=1"
t "Geosearch reverse (map picker; look for addendum.pad.bbl)" "https://geosearch.planninglabs.nyc/v2/reverse?point.lat=$LAT&point.lon=$LON&size=1"
t "Wikipedia"        "https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=$LAT|$LON&gsradius=300&gslimit=5&format=json"
t "Commons"          "https://commons.wikimedia.org/w/api.php?action=query&list=geosearch&gscoord=$LAT|$LON&gsradius=200&gsnamespace=6&gslimit=5&format=json"
t "Wikidata SPARQL"  -G "https://query.wikidata.org/sparql" -H "Accept: application/sparql-results+json" \
  --data-urlencode "query=SELECT ?item WHERE { SERVICE wikibase:around { ?item wdt:P625 ?l . bd:serviceParam wikibase:center \"Point($LON $LAT)\"^^geo:wktLiteral . bd:serviceParam wikibase:radius \"0.2\" . } } LIMIT 3"
t "PLUTO block 835"  "https://data.cityofnewyork.us/resource/64uk-42ks.json?borough=MN&block=835&\$limit=2"
t "LPC landmarks"    "https://data.cityofnewyork.us/resource/gpmc-yuvp.json?\$limit=1"
t "IA New Yorker"    "https://archive.org/advancedsearch.php?q=identifier:sim_the-new-yorker_1925*&fl[]=identifier&rows=3&output=json"
t "IA OCR text"      -L "https://archive.org/download/sim_the-new-yorker_1925-04-18_1_9/sim_the-new-yorker_1925-04-18_1_9_djvu.txt"
t "Variety 1925 issues (Internet Archive; expect numFound 52)" "https://archive.org/advancedsearch.php?q=collection:pub_variety+AND+year:1925&fl[]=identifier&rows=3&output=json"
t "Variety OCR text"  -L -r 0-3000 "https://archive.org/download/sim_variety_1925-04-08_78_8/sim_variety_1925-04-08_78_8_djvu.txt"
t "Chronicling Am. (optional; loc.gov)" "https://www.loc.gov/collections/chronicling-america/?dl=page&qs=fifth+avenue&ops=PHRASE&searchType=advanced&location_state=new+york&start_date=1924-01-01&end_date=1926-12-31&c=2&fo=json"
t "LoC photos (optional; loc.gov)"       "https://www.loc.gov/photos/?q=fifth+avenue+new+york&dates=1915/1935&c=2&fo=json"
t "OldNYC data"      -L -r 0-400 "https://raw.githubusercontent.com/oldnyc/oldnyc.github.io/master/data.json"
# Skip NYT unless the key looks real (not unset, not a placeholder such as <key> or ...).
if [[ "${NYT_API_KEY:-}" =~ ^[A-Za-z0-9]{20,}$ ]]; then
  # Same first call the nytlive connector makes for the test block: street + landmark, 1925 only.
  printf '\n== NYT Article Search (1925, "Fifth Avenue" "Waldorf-Astoria")\n'
  curl -s -m 15 -A "$UA" "https://api.nytimes.com/svc/search/v2/articlesearch.json?q=%22Fifth+Avenue%22+%22Waldorf-Astoria%22&begin_date=19250101&end_date=19251231&sort=relevance&api-key=$NYT_API_KEY" \
    | python3 -c 'import sys,json
d=json.load(sys.stdin); r=d.get("response") or {}; docs=r.get("docs") or []
if not r: print("no response block:", json.dumps(d)[:300]); sys.exit()
print("hits:", (r.get("meta") or r.get("metadata") or {}).get("hits"), "| docs on page 1:", len(docs))
for x in docs[:5]:
  h=(x.get("headline") or {}).get("main"); sec=x.get("section_name") or (x.get("section") or {}).get("name")
  print(" ", (x.get("pub_date") or "")[:10], "|", sec, "| p.", x.get("print_page"), "|", h)
  print("    lead:", (x.get("lead_paragraph") or x.get("abstract") or "")[:140])' \
    || echo "  (no JSON: check the key, or the per-minute limit; wait a minute and retry)"
  sleep 12
  t "NYT Archive API (Jan 1925, first bytes of a large file)" -r 0-400 "https://api.nytimes.com/svc/archive/v1/1925/1.json?api-key=$NYT_API_KEY"
else
  echo; echo "== NYT: skipped (no real NYT_API_KEY; not needed)"
fi
