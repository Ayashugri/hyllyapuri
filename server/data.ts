// Tuotteet ja hinnat. Ensisijainen lähde on esihenkilön sovellukseen lataama kassajärjestelmän
// vienti (tallessa Netlify Blobsissa). Jos sellaista ei ole, käytetään build-vaiheessa
// GitHubin tiedostosta generoitua listaa (scripts/build-data.mjs).
// Lista on vain palvelimella - selain ei koskaan saa koko listaa.

import { getStore } from "@netlify/blobs";
import { storeName } from "./demo";
import { decodeText, loadProductsFromText, type ProductRow } from "../scripts/csv-loader.mjs";
// @ts-ignore generoitu tiedosto, ei tyyppejä
import generated from "./generated/products.js";

export interface Product {
  barcode: string;
  name: string;
  price: number;
}

type Row = ProductRow;

interface Dataset {
  items: Row[];
  info: Record<string, unknown>;
  error: string | null;
  /** Milloin hinnat päivitettiin (lataus tai build). */
  updatedAt: string;
  /** Kuka latasi; null, jos hinnat tulivat GitHubin tiedostosta. */
  updatedBy: string | null;
  source: "lataus" | "github";
  /** Esihenkilön hintaeroilmoituksista hyväksymät hinnat viimeisimmän tiedoston jälkeen. */
  manualChanges?: ManualChange[];
}

/** Yksittäinen hinta, joka päivitettiin sovellukseen kassan muutoksen jälkeen. */
export interface ManualChange {
  key: string;
  name: string;
  /** null = tuote lisättiin (sitä ei ollut hintalistassa). */
  from: number | null;
  to: number;
  by: string;
  at: string;
}

/** Virhe, jonka viesti näytetään esihenkilölle sellaisenaan. */
export class UploadError extends Error {}

/** Lataus hylättiin varmuuden vuoksi: uudessa tiedostossa on paljon vähemmän tuotteita. */
export class NeedsConfirmation extends Error {
  constructor(public summary: UploadSummary) {
    super("Uudessa tiedostossa on selvästi vähemmän tuotteita kuin nykyisessä listassa.");
  }
}

export interface UploadSummary {
  loaded: number;
  previous: number;
  priceChanges: number;
  added: number;
  removed: number;
  skipped: number;
  columns: unknown;
  /** Käsin päivitetyt hinnat, joille uudessa tiedostossa on eri hinta (tiedoston hinta otettiin käyttöön). */
  /** file = null: käsin lisättyä tuotetta ei ole uudessa tiedostossa. */
  manualDiffers: { name: string; manual: number; file: number | null }[];
}

const KEY = "nykyinen";
const PREVIOUS_KEY = "edellinen";
// Näin usein tarkistetaan, onko joku ladannut uudet hinnat (muut palvelinkopiot päivittyvät tämän ajan sisällä).
const CHECK_MS = 30_000;
// Jos uudessa tiedostossa on alle tämän osuuden nykyisistä tuotteista, pyydetään vahvistus.
const MIN_SHARE_WITHOUT_CONFIRM = 0.7;

const fromBuild = generated as { items: Row[]; info: Record<string, unknown>; error: string | null; builtAt: string };
const buildDataset: Dataset = {
  items: fromBuild.items,
  info: fromBuild.info,
  error: fromBuild.error,
  updatedAt: fromBuild.builtAt,
  updatedBy: null,
  source: "github",
};

// Muistia käytetään vain paikallisessa kehityksessä (`npm run dev`), jossa Blobsia ei ole.
const onNetlify = () => "Netlify" in globalThis;
const memory = new Map<string, Dataset>();

function blobStore() {
  try {
    return getStore({ name: storeName("tuotteet"), consistency: "strong" });
  } catch (err) {
    if (onNetlify()) throw err;
    return null;
  }
}

/** Hakua varten: pienet kirjaimet ja ilman ääkkösiä, jotta 'ruisleipa' löytää tuotteen 'Ruisleipä'. */
export function fold(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
}

/** Vertailuavain: EAN-13, UPC-A ja etunollilliset muodot täsmäävät keskenään. */
export function barcodeKey(barcode: string): string {
  return barcode.replace(/\D/g, "").replace(/^0+/, "");
}

interface Indexed {
  data: Dataset;
  byKey: Map<string, Row>;
  search: { folded: string; product: Product }[] | null;
}

const index = (data: Dataset): Indexed => ({
  data,
  byKey: new Map(data.items.map((row) => [row[0], row])),
  search: null,
});

let current = index(buildDataset);
let currentEtag: string | null = null;
let checkedAt = 0;

/**
 * Varmistaa, että käytössä on viimeisin ladattu hintalista. Kutsutaan ennen hintahakuja.
 * Tarkistus on kevyt (vain tunniste) ja tehdään enintään kerran 30 sekunnissa.
 */
export async function ensureFreshData(): Promise<void> {
  if (Date.now() - checkedAt < CHECK_MS) return;
  checkedAt = Date.now();
  try {
    const store = blobStore();
    if (!store) {
      const uploaded = memory.get(KEY);
      if (uploaded && uploaded !== current.data) current = index(uploaded);
      return;
    }
    const meta = await store.getMetadata(KEY);
    if (!meta) {
      if (current.data.source === "lataus") current = index(buildDataset);
      currentEtag = null;
      return;
    }
    if (meta.etag && meta.etag === currentEtag) return;
    const uploaded = (await store.get(KEY, { type: "json" })) as Dataset | null;
    if (uploaded) {
      current = index(uploaded);
      currentEtag = meta.etag ?? null;
    }
  } catch (err) {
    // Tallennus ei vastaa: jatketaan nykyisellä listalla, hintahaku ei saa kaatua tähän.
    console.error("Hintalistan tarkistus epäonnistui:", err);
  }
}

// Sama tuote voi olla listassa usealla viivakoodilla: ryhmitellään nimen ja hinnan mukaan
// ja järjestetään valmiiksi, jolloin haku on pelkkä läpikäynti.
function getSearchIndex() {
  if (!current.search) {
    const grouped = new Map<string, Product>();
    for (const [, barcode, name, price] of current.data.items) {
      const id = `${name}\u0000${price}`;
      const existing = grouped.get(id);
      if (!existing) grouped.set(id, { barcode, name, price });
      else if (barcode < existing.barcode) existing.barcode = barcode;
    }
    current.search = [...grouped.values()]
      .map((product) => ({ folded: fold(product.name), product }))
      .sort((a, b) => (a.folded < b.folded ? -1 : a.folded > b.folded ? 1 : 0));
  }
  return current.search;
}

export function findByBarcode(barcode: string): Product | null {
  const key = barcodeKey(barcode);
  const row = key ? current.byKey.get(key) : undefined;
  return row ? { barcode: row[1], name: row[2], price: row[3] } : null;
}

export const SEARCH_LIMIT = 20;

// Suomen taivutuspäätteitä (ääkköset jo poistettu, ks. fold), pisin ensin. Puhuttu tai
// kirjoitettu haku on usein taivutettu: "maitoa", "kahvin", "banaaneja".
const ENDINGS = ["ista", "eja", "ita", "ssa", "sta", "lla", "lta", "lle", "ksi", "tta", "ja", "ia", "na", "ta", "en", "n", "a", "t"];

/** "maitoa" -> "maito", "kahvin" -> "kahvi". Vähintään kolme kirjainta jää. */
export function stem(word: string): string {
  for (const ending of ENDINGS) {
    if (word.endsWith(ending) && word.length - ending.length >= 3) return word.slice(0, -ending.length);
  }
  return word;
}

function findAll(words: string[]): { results: Product[]; more: boolean } {
  const results: Product[] = [];
  for (const entry of getSearchIndex()) {
    if (words.every((w) => entry.folded.includes(w))) {
      if (results.length === SEARCH_LIMIT) return { results, more: true };
      results.push(entry.product);
    }
  }
  return { results, more: false };
}

/**
 * Kaikkien hakusanojen pitää löytyä nimestä. Palauttaa enintään SEARCH_LIMIT tuotetta.
 * Jos tarkkoja osumia ei ole, kokeillaan taivutuspäätteet poistettuina ja lopuksi sanojen
 * alkuja (puhehaku ja kirjoitusvirheet); silloin `approximate` on true.
 */
export function searchByName(query: string): { results: Product[]; more: boolean; approximate?: boolean } {
  const words = fold(query)
    .replace(/[.,!?]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  if (!words.length || words.reduce((sum, w) => sum + w.length, 0) < 2) return { results: [], more: false };

  const exact = findAll(words);
  if (exact.results.length) return exact;

  const stemmed = words.map(stem);
  if (stemmed.some((w, i) => w !== words[i])) {
    const found = findAll(stemmed);
    if (found.results.length) return { ...found, approximate: true };
  }

  const prefixes = stemmed.map((w) => (w.length >= 5 ? w.slice(0, 4) : w));
  if (prefixes.some((w, i) => w !== stemmed[i])) {
    const found = findAll(prefixes);
    if (found.results.length) return { ...found, approximate: true };
  }
  return exact;
}

export const dataError = () => current.data.error;

/** Mistä data on ladattu ja kuinka paljon. Ei sisällä hintoja eikä tuotteita. */
export function dataStatus() {
  const { data } = current;
  return {
    loaded: data.items.length,
    error: data.error,
    builtAt: data.updatedAt,
    updatedBy: data.updatedBy,
    source: data.source,
    manualChanges: data.manualChanges?.length ?? 0,
    info: data.info,
  };
}

function summarize(next: Row[], previous: Row[], skipped: number, columns: unknown): UploadSummary {
  const before = new Map(previous.map((row) => [row[0], row]));
  const after = new Set(next.map((row) => row[0]));
  let priceChanges = 0;
  let added = 0;
  for (const row of next) {
    const old = before.get(row[0]);
    if (!old) added++;
    else if (old[3] !== row[3]) priceChanges++;
  }
  const removed = previous.filter((row) => !after.has(row[0])).length;
  return { loaded: next.length, previous: previous.length, priceChanges, added, removed, skipped, columns, manualDiffers: [] };
}

/**
 * Lukee kassajärjestelmän CSV-viennin ja ottaa sen käyttöön kaikille. Edellinen ladattu
 * lista jää talteen, ja sen voi palauttaa. Ilman `force`-vahvistusta hylätään tiedosto,
 * jossa on selvästi vähemmän tuotteita kuin nykyisessä (väärä tiedosto tai katkennut vienti).
 */
export async function uploadProducts(bytes: Uint8Array, by: string, force: boolean): Promise<UploadSummary> {
  await ensureFreshData();
  const [text, encoding] = decodeText(bytes);
  let loaded;
  try {
    loaded = loadProductsFromText(text, { source: "lataus", encoding, env: process.env });
  } catch (err) {
    throw new UploadError((err as Error).message);
  }
  const { products, info } = loaded;
  if (!products.length) throw new UploadError("Tiedostosta ei löytynyt yhtään tuotetta, jolla on viivakoodi, nimi ja hinta.");

  const summary = summarize(products, current.data.items, Number(info.skipped ?? 0), info.columns_used);
  // Uusi tiedosto korvaa käsin päivitetyt hinnat. Jos tiedostossa on niille eri hinta
  // (esim. vienti otettiin ennen kassan muutosta), kerrotaan siitä esihenkilölle.
  const fileByKey = new Map(products.map((row) => [row[0], row]));
  summary.manualDiffers = (current.data.manualChanges ?? []).flatMap((change): UploadSummary["manualDiffers"] => {
    const row = fileByKey.get(change.key);
    if (!row) return change.from === null ? [{ name: change.name, manual: change.to, file: null }] : [];
    return row[3] !== change.to ? [{ name: change.name, manual: change.to, file: row[3] }] : [];
  });
  if (!force && products.length < current.data.items.length * MIN_SHARE_WITHOUT_CONFIRM) {
    throw new NeedsConfirmation(summary);
  }

  const dataset: Dataset = {
    items: products,
    info,
    error: null,
    updatedAt: new Date().toISOString(),
    updatedBy: by,
    source: "lataus",
  };
  const store = blobStore();
  if (store) {
    // Nykyinen ladattu lista talteen ennen korvaamista, jotta sen voi palauttaa.
    const existing = await store.get(KEY, { type: "json" });
    if (existing) await store.setJSON(PREVIOUS_KEY, existing);
    await store.setJSON(KEY, dataset);
  } else {
    const existing = memory.get(KEY);
    if (existing) memory.set(PREVIOUS_KEY, existing);
    memory.set(KEY, dataset);
  }
  current = index(dataset);
  currentEtag = null;
  checkedAt = 0;
  return summary;
}

/**
 * Päivittää yhden tuotteen hinnan sovellukseen (kaikki saman viivakoodin muodot). Käytetään,
 * kun hinta on jo muutettu kassajärjestelmään ja hintaeroilmoitus hyväksytään. Muutos näkyy
 * kaikilla puhelimilla noin minuutin kuluessa ja säilyy, kunnes seuraava hintatiedosto ladataan.
 * Palauttaa null, jos viivakoodia ei ole hintalistassa.
 */
export async function setPrice(
  barcode: string,
  price: number,
  by: string,
): Promise<{ name: string; from: number; to: number } | null> {
  checkedAt = 0;
  await ensureFreshData();
  const key = barcodeKey(barcode);
  const row = current.byKey.get(key);
  if (!row) return null;
  const change: ManualChange = { key, name: row[2], from: row[3], to: price, by, at: new Date().toISOString() };
  // Jos tuote lisättiin käsin, se pysyy merkittynä lisätyksi (from = null).
  const earlier = current.data.manualChanges?.find((c) => c.key === key);
  if (earlier && earlier.from === null) change.from = null;
  await saveManual(
    current.data.items.map((r) => (r[0] === key ? [r[0], r[1], r[2], price] : r)),
    change,
  );
  return { name: change.name, from: row[3], to: price };
}

async function saveManual(items: Row[], change: ManualChange): Promise<void> {
  const dataset: Dataset = {
    ...current.data,
    items,
    manualChanges: [...(current.data.manualChanges ?? []).filter((c) => c.key !== change.key), change],
  };
  const store = blobStore();
  if (store) await store.setJSON(KEY, dataset);
  else memory.set(KEY, dataset);
  current = index(dataset);
  currentEtag = null;
  checkedAt = 0;
}

/** Virhe uuden tuotteen lisäyksessä; viesti näytetään käyttäjälle sellaisenaan. */
export class ProductError extends Error {}

/** Hyväksyy viivakoodin uudelle tuotteelle: 6-14 numeroa (EAN-8, EAN-13, UPC, GTIN-14). */
export function cleanNewBarcode(value: string): string | null {
  const digits = value.replace(/\s/g, "");
  return /^\d{6,14}$/.test(digits) ? digits : null;
}

/**
 * Lisää uuden tuotteen sovellukseen, kun se on jo lisätty kassajärjestelmään. Näkyy kaikilla
 * noin minuutin kuluessa ja korvautuu seuraavalla hintatiedostolla (yhteenveto kertoo, jos
 * tuotetta ei ole tiedostossa).
 */
export async function addProduct(barcode: string, name: string, price: number, by: string): Promise<Product> {
  checkedAt = 0;
  await ensureFreshData();
  const clean = cleanNewBarcode(barcode);
  if (!clean) throw new ProductError("Tarkista viivakoodi (6–14 numeroa).");
  const cleanName = name.trim().replace(/\s+/g, " ").toUpperCase();
  if (!cleanName || cleanName.length > 80) throw new ProductError("Anna tuotteen nimi (enintään 80 merkkiä).");
  const key = barcodeKey(clean);
  if (current.byKey.has(key)) throw new ProductError("Tuote on jo hintalistassa.");
  await saveManual([...current.data.items, [key, clean, cleanName, price]], {
    key,
    name: cleanName,
    from: null,
    to: price,
    by,
    at: new Date().toISOString(),
  });
  return { barcode: clean, name: cleanName, price };
}

/** Palauttaa edellisen ladatun hintalistan. Palauttaa false, jos sellaista ei ole. */
export async function restorePrevious(): Promise<boolean> {
  const store = blobStore();
  const previous = store
    ? ((await store.get(PREVIOUS_KEY, { type: "json" })) as Dataset | null)
    : (memory.get(PREVIOUS_KEY) ?? null);
  if (!previous) return false;
  const latest = store ? await store.get(KEY, { type: "json" }) : memory.get(KEY);
  if (store) {
    await store.setJSON(KEY, previous);
    if (latest) await store.setJSON(PREVIOUS_KEY, latest);
  } else {
    memory.set(KEY, previous);
    if (latest) memory.set(PREVIOUS_KEY, latest as Dataset);
  }
  current = index(previous);
  currentEtag = null;
  checkedAt = 0;
  return true;
}

export async function hasPrevious(): Promise<boolean> {
  try {
    const store = blobStore();
    return store ? Boolean(await store.getMetadata(PREVIOUS_KEY)) : memory.has(PREVIOUS_KEY);
  } catch {
    return false;
  }
}
