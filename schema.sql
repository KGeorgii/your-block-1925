-- Your Block, 1925 — paste into the Supabase SQL editor.

-- Period text: The New Yorker 1925 (Internet Archive OCR)
create table if not exists nyer_chunks (
  id bigserial primary key,
  ia_id text not null,
  issue_date date,
  chunk_no int not null,
  body text not null,
  tsv tsvector generated always as (to_tsvector('english', body)) stored
);
create index if not exists nyer_chunks_tsv on nyer_chunks using gin (tsv);

-- Other period weeklies from Internet Archive OCR, one row per chunk. pub = 'variety' for now.
create table if not exists paper_chunks (
  id bigserial primary key,
  pub text not null,
  ia_id text not null,
  issue_date date,
  chunk_no int not null,
  body text not null,
  tsv tsvector generated always as (to_tsvector('english', body)) stored
);
create index if not exists paper_chunks_tsv on paper_chunks using gin (tsv);
create index if not exists paper_chunks_pub on paper_chunks (pub);
alter table paper_chunks enable row level security;

-- Period headlines: NYT Archive API, 1925 (optional: only if you already have an NYT key)
create table if not exists nyt_1925 (
  id text primary key,
  pub_date date,
  headline text,
  abstract text,
  lead_paragraph text,
  web_url text,
  tsv tsvector generated always as (
    to_tsvector('english', coalesce(headline,'') || ' ' || coalesce(abstract,'') || ' ' || coalesce(lead_paragraph,''))
  ) stored
);
create index if not exists nyt_1925_tsv on nyt_1925 using gin (tsv);

-- Pictures: OldNYC (NYPL)
create table if not exists oldnyc_photos (
  id text primary key,
  lat double precision,
  lon double precision,
  date_text text,
  caption text,
  image_url text
);
create index if not exists oldnyc_photos_ll on oldnyc_photos (lat, lon);

-- Generated pages = the newsstand wall
create table if not exists pages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz default now(),
  block_key text,
  place text,      -- block label, e.g. "Fifth Avenue · block 835 · Midtown". Never the typed address.
  lat double precision,
  lon double precision,
  bbl text,
  byline text,
  headline text,
  dek text,
  cover_url text,
  body jsonb,      -- {headline, dek, cover_id, paragraphs:[{text,cites}], from_the_archive:[{id,quote}]}
  sources jsonb,   -- cited records only
  evidence jsonb   -- everything the connectors returned
);
-- lat/lon are rounded to 3 decimals (about 100 m); bbl has the lot zeroed (block level).
create index if not exists pages_block_key on pages (block_key);
-- If you ran an earlier version of this file: add the new column (the old address column is no longer written).
alter table pages add column if not exists place text;
alter table pages enable row level security;
drop policy if exists "anyone reads the wall" on pages;
create policy "anyone reads the wall" on pages for select using (true);
-- inserts come from the script / edge function with the service role key: no insert policy
do $$ begin
  alter publication supabase_realtime add table pages;
exception when duplicate_object then null; end $$;

-- One search call for the text archives. k = 'nyer', 'nyt', a paper_chunks pub such as 'variety', or null for all.
-- q uses websearch syntax: "fifth avenue" or "thirty-fourth street" or altman
create or replace function search_block(q text, k text default null)
returns table (kind text, ref text, title text, date date, url text, snippet text, rank real)
language sql stable as $$
  (select 'nyer'::text, ia_id || '#' || chunk_no, 'The New Yorker'::text, issue_date,
          'https://archive.org/details/' || ia_id,
          ts_headline('english', body, websearch_to_tsquery('english', q), 'MaxWords=60, MinWords=25'),
          ts_rank(tsv, websearch_to_tsquery('english', q))
   from nyer_chunks
   where (k is null or k = 'nyer') and tsv @@ websearch_to_tsquery('english', q)
   order by 7 desc limit 10)
  union all
  (select 'nyt'::text, id, headline, pub_date, web_url, coalesce(abstract, lead_paragraph),
          ts_rank(tsv, websearch_to_tsquery('english', q))
   from nyt_1925
   where (k is null or k = 'nyt') and tsv @@ websearch_to_tsquery('english', q)
   order by 7 desc limit 10)
  union all
  (select pub, ia_id || '#' || chunk_no, initcap(pub), issue_date,
          'https://archive.org/details/' || ia_id,
          ts_headline('english', body, websearch_to_tsquery('english', q), 'MaxWords=60, MinWords=25'),
          ts_rank(tsv, websearch_to_tsquery('english', q))
   from paper_chunks
   where (k is null or k = pub) and tsv @@ websearch_to_tsquery('english', q)
   order by 7 desc limit 10);
$$;
