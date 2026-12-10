import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Tiny DOM helper. Text always goes in as textContent, never as HTML:
// page text comes from Claude and from archive OCR.
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === "class") el.className = v;
    else if (k === "href") { if (/^https?:\/\//.test(v)) el.href = v; }
    else if (k === "src") { if (/^https?:\/\//.test(v)) el.src = v; }
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

// Block label; older rows (before the map picker) used an `address` column.
export const placeOf = (p) => p.place || p.address || "";

export async function getPage(id) {
  const { data, error } = await sb.from("pages").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}

// where = { lat, lon } from the map picker, or { address } typed. Only the block is ever saved.
export async function compose(where, byline) {
  const { data, error } = await sb.functions.invoke("compose-block", { body: { ...where, byline } });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

// The full magazine page.
export function renderPage(p) {
  const body = p.body || {};
  const src = new Map((p.sources || []).map((s) => [s.id, s]));
  const cite = (id) => {
    const s = src.get(id);
    return h("sup", {}, s?.url ? h("a", { href: s.url, target: "_blank", rel: "noopener", title: s.credit || s.title || id }, id) : id);
  };
  return h("article", { class: "page" },
    h("header", { class: "mast" },
      h("div", { class: "rule" }, h("span", {}, "NEW YORK, 1925"), h("span", {}, placeOf(p)), h("span", {}, p.byline ? `as told to ${p.byline}` : "")),
      h("div", { class: "title" }, "YOUR BLOCK")),
    h("div", { class: "spread" },
      h("figure", {},
        p.cover_url ? h("img", { src: p.cover_url, alt: `Old photo near ${placeOf(p) || "this block"}` }) : h("div", { class: "noimg" }, "No old photo found for this block"),
        h("figcaption", {}, [body.cover_caption, (p.sources || []).find((s) => s.image === p.cover_url)?.credit].filter(Boolean).join(" · "))),
      h("div", { class: "copy" },
        h("h1", {}, p.headline || body.headline || ""),
        h("p", { class: "dek" }, p.dek || body.dek || ""),
        h("div", { class: "cols" }, (body.paragraphs || []).map((para) => h("p", {}, para.text, " ", (para.cites || []).map(cite)))),
        (body.from_the_archive || []).length
          ? h("aside", { class: "archive" }, h("b", {}, "FROM THE ARCHIVE"), (body.from_the_archive || []).map((q) => h("q", {}, q.quote, " ", cite(q.id))))
          : null)),
    h("footer", { class: "sources" }, h("b", {}, "Sources"),
      h("ol", {}, (p.sources || []).map((s) => h("li", {}, `${s.id} · `, s.url ? h("a", { href: s.url, target: "_blank", rel: "noopener" }, s.title || s.url) : s.title || "", s.credit ? ` · ${s.credit}` : "")))));
}

// A small cover for the wall.
export function renderCover(p) {
  return h("a", { class: "cover", href: `${location.origin}${location.pathname.replace(/[^/]*$/, "")}index.html?id=${p.id}` },
    h("div", { class: "cmast" }, h("span", {}, "YOUR BLOCK"), h("span", {}, "1925")),
    p.cover_url ? h("img", { src: p.cover_url, alt: "" }) : h("div", { class: "noimg" }),
    h("b", {}, p.headline || ""),
    h("small", {}, `${placeOf(p)}${p.byline ? ` · by ${p.byline}` : ""}`));
}

export const pageUrl = (id) => new URL(`index.html?id=${id}`, location.href).href;

// ------------------------------------------------------------ photos by year

/** Year of an evidence record, or 0 if unknown. */
export function yearOf(r) {
  const y = r?.meta?.year;
  if (y >= 1800 && y <= 2100) return y;
  return parseInt(String(r?.date || "").match(/\b(1[89]\d\d|20\d\d)\b/)?.[1] || "0", 10);
}

/** The old picture: the page's cover, if the evidence says it is from before 1960. */
export function thenPhoto(p) {
  if (!p.cover_url) return null;
  const r = (p.evidence || []).find((x) => x.image === p.cover_url) || { image: p.cover_url };
  const y = yearOf(r);
  if (y && y >= 1960) return null;
  if (!y && ["commons", "wikipedia"].includes(r.source)) return null; // undated modern-looking sources
  return r;
}

/** The newest picture in the evidence taken in 2000 or later (Wikimedia Commons, mostly). */
export function nowPhoto(p) {
  return (p.evidence || []).filter((r) => r.image && yearOf(r) >= 2000).sort((a, z) => yearOf(z) - yearOf(a))[0] || null;
}

/** Then-and-now slider. auto: sweeps by itself (for the projector). Returns null without both photos. */
export function renderThenNow(p, { auto = false } = {}) {
  const then = thenPhoto(p), now = nowPhoto(p);
  if (!then || !now) return null;
  const top = h("img", { src: then.image, alt: `${placeOf(p)} around ${yearOf(then) || "the 1920s"}`, class: "then" });
  const range = h("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": "Slide between then and now" });
  const set = (v) => { top.style.clipPath = `inset(0 ${100 - v}% 0 0)`; range.value = String(Math.round(v)); };
  const el = h("figure", { class: "thennow" },
    h("div", { class: "tn-box" },
      h("img", { src: now.image, alt: `${placeOf(p)} in ${yearOf(now)}`, class: "now" }), top,
      h("span", { class: "tn-l" }, `THEN ${yearOf(then) || ""}`.trim()), h("span", { class: "tn-r" }, `NOW ${yearOf(now)}`)),
    range,
    h("figcaption", {},
      "Then: ", then.url ? h("a", { href: then.url, target: "_blank", rel: "noopener" }, then.credit || then.title || "source") : (then.credit || ""),
      " · Now: ", now.url ? h("a", { href: now.url, target: "_blank", rel: "noopener" }, now.credit || now.title || "source") : (now.credit || "")));
  set(50);
  range.addEventListener("input", () => { stop(); set(+range.value); });
  let timer = 0;
  const stop = () => clearInterval(timer);
  if (auto) { let v = 50, d = 1; timer = setInterval(() => { v += d * 0.5; if (v >= 96 || v <= 4) d = -d; set(v); }, 40); }
  el.stop = stop;
  return el;
}

// ------------------------------------------------------------------- maps

let leafletP;
/** Leaflet 1.9 from esm.sh plus its stylesheet. Circle markers only, so no marker images are needed. */
export function loadLeaflet() {
  if (!leafletP) {
    document.head.append(h("link", { rel: "stylesheet", href: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" }));
    leafletP = import("https://esm.sh/leaflet@1.9.4").then((m) => m.default || m);
  }
  return leafletP;
}

export const NYC = { center: [40.735, -73.975], bounds: [[40.49, -74.27], [40.92, -73.68]] };

/** Keyless base tiles, tried in order: OpenStreetMap's own tiles (shown inverted to grey by style.css),
 *  then CARTO's dark basemap. Neither needs a sign-up or key. If the first source fails to load
 *  several tiles before any succeeds, the map switches to the next one. ?tiles=carto starts on CARTO. */
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
export const TILE_SOURCES = [
  { name: "osm", url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", opts: { maxZoom: 19, className: "tiles-osm", attribution: OSM_ATTR } },
  { name: "carto", url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", opts: { maxZoom: 19, subdomains: "abcd", className: "tiles-carto", attribution: OSM_ATTR + ' &copy; <a href="https://carto.com/attributions">CARTO</a>' } },
];

function addTiles(L, map, i) {
  const src = TILE_SOURCES[i];
  if (!src) return;
  const layer = L.tileLayer(src.url, src.opts).addTo(map);
  let ok = false, bad = 0;
  layer.on("tileload", () => { ok = true; });
  layer.on("tileerror", () => {
    if (ok || ++bad < 4) return;
    map.removeLayer(layer);
    addTiles(L, map, i + 1);
  });
}

/** A grey New York base map with keyless tiles. */
export async function baseMap(el, { zoom = 12, center = NYC.center, interactive = true } = {}) {
  const L = await loadLeaflet();
  const map = L.map(el, {
    center, zoom, minZoom: 10, maxZoom: 18, maxBounds: NYC.bounds, maxBoundsViscosity: 0.8,
    zoomControl: interactive, dragging: interactive, scrollWheelZoom: interactive, doubleClickZoom: interactive, keyboard: interactive,
  });
  const want = new URLSearchParams(location.search).get("tiles");
  addTiles(L, map, Math.max(0, TILE_SOURCES.findIndex((t) => t.name === want)));
  return { L, map };
}
