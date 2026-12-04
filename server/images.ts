// Tuotekuvat. Lähteet tärkeysjärjestyksessä:
// 1. henkilökunnan ottama kuva ("oma/<avain>")
// 2. Open Food Facts (avoin tuotetietokanta), haetaan viivakoodilla ja tallennetaan välimuistiin ("off/<avain>")
// Kuvat kulkevat aina palvelimen kautta: puhelin ei ota yhteyttä Open Food Factsiin.
// Open Food Factsin kuvat ovat CC BY-SA -lisensoituja, joten sovellus näyttää lähteen.

import { getStore } from "@netlify/blobs";
import { isDemo, storeName } from "./demo";
import { barcodeKey } from "./data";

export interface ProductImage {
  bytes: Uint8Array;
  contentType: string;
  source: "oma" | "off";
}

/** Virhe, jonka viesti näytetään käyttäjälle sellaisenaan. */
export class ImageError extends Error {}

const OWN = "oma/";
const OFF = "off/";
const MISSING = "puuttuu/";
// Jos Open Food Factsista ei löytynyt kuvaa, kysytään uudelleen vasta tämän ajan kuluttua.
const RETRY_MISSING_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = 600_000;
const OFF_TIMEOUT_MS = 6000;
const USER_AGENT = "Hyllyapuri/1.0 (tuotekuvat)";

// Muistia käytetään vain paikallisessa kehityksessä (`npm run dev`), jossa Blobsia ei ole.
const onNetlify = () => "Netlify" in globalThis;
const memory = new Map<string, { bytes: Uint8Array; meta: Record<string, string> }>();

function blobStore() {
  try {
    return getStore({ name: storeName("kuvat"), consistency: "strong" });
  } catch (err) {
    if (onNetlify()) throw err;
    return null;
  }
}

async function read(key: string): Promise<{ bytes: Uint8Array; meta: Record<string, string> } | null> {
  const store = blobStore();
  if (!store) return memory.get(key) ?? null;
  const found = await store.getWithMetadata(key, { type: "arrayBuffer" });
  return found ? { bytes: new Uint8Array(found.data), meta: (found.metadata ?? {}) as Record<string, string> } : null;
}

async function write(key: string, bytes: Uint8Array, meta: Record<string, string>): Promise<void> {
  const store = blobStore();
  if (store) await store.set(key, bytes.slice().buffer, { metadata: meta });
  else memory.set(key, { bytes, meta });
}

async function remove(key: string): Promise<void> {
  const store = blobStore();
  if (store) await store.delete(key);
  else memory.delete(key);
}

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isWebp = (b: Uint8Array) =>
  b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP";
const imageType = (b: Uint8Array) => (isJpeg(b) ? "image/jpeg" : isPng(b) ? "image/png" : isWebp(b) ? "image/webp" : null);

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);
  try {
    return await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hakee kuvan Open Food Factsista ja tallentaa sen. Palauttaa null, jos kuvaa ei ole.
 * Jos Open Food Facts ei vastaa tai rajoittaa pyyntöjä, puuttumista ei muisteta (kokeillaan myöhemmin uudelleen).
 */
async function fromOpenFoodFacts(key: string, barcode: string): Promise<ProductImage | null> {
  const code = barcode.replace(/\D/g, "");
  let response: Response;
  try {
    response = await fetchWithTimeout(
      `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=image_front_small_url,image_front_url`,
    );
  } catch {
    return null;
  }
  if (response.status === 404) {
    await write(MISSING + key, new Uint8Array(), { at: String(Date.now()) });
    return null;
  }
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    status?: number;
    product?: { image_front_small_url?: string; image_front_url?: string };
  } | null;
  const url = body?.product?.image_front_small_url ?? body?.product?.image_front_url;
  if (!url || !/^https:\/\/images\.openfoodfacts\.org\//.test(url)) {
    if (body?.status !== undefined) await write(MISSING + key, new Uint8Array(), { at: String(Date.now()) });
    return null;
  }
  let image: Response;
  try {
    image = await fetchWithTimeout(url);
  } catch {
    return null;
  }
  if (!image.ok) return null;
  const bytes = new Uint8Array(await image.arrayBuffer());
  const contentType = imageType(bytes);
  if (!contentType || bytes.length > 2_000_000) return null;
  await write(OFF + key, bytes, { contentType, at: String(Date.now()) });
  return { bytes, contentType, source: "off" };
}

/**
 * Tuotteen kuva, tai null. `cachedOnly`: ei kysytä Open Food Factsilta (hakutulosten pikkukuvat),
 * jotta yksi haku ei lähetä kymmeniä kyselyitä kerralla.
 */
export async function getProductImage(barcode: string, cachedOnly: boolean): Promise<ProductImage | null> {
  const key = barcodeKey(barcode);
  if (!key) return null;
  // Kaikki kolme tarkistusta yhtä aikaa: peräkkäin ne lisäisivät viivettä jokaiseen kuvaan.
  const [own, cached, missing] = await Promise.all([
    read(OWN + key),
    read(OFF + key),
    cachedOnly ? null : read(MISSING + key),
  ]);
  if (own) return { bytes: own.bytes, contentType: own.meta.contentType ?? "image/jpeg", source: "oma" };
  if (cached) return { bytes: cached.bytes, contentType: cached.meta.contentType ?? "image/jpeg", source: "off" };
  if (cachedOnly) return null;
  if (missing && Date.now() - Number(missing.meta.at ?? 0) < RETRY_MISSING_MS) return null;
  return fromOpenFoodFacts(key, barcode);
}

/** Tallentaa henkilökunnan ottaman kuvan (korvaa aiemman). */
export async function saveOwnImage(barcode: string, bytes: Uint8Array, by: string): Promise<void> {
  const key = barcodeKey(barcode);
  if (!key) throw new ImageError("Virheellinen viivakoodi");
  if (isDemo()) throw new ImageError("Omien kuvien lisäys ei ole käytössä kokeiluversiossa.");
  if (!bytes.length) throw new ImageError("Kuva on tyhjä.");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new ImageError("Kuva on liian suuri.");
  const contentType = imageType(bytes);
  if (!contentType) throw new ImageError("Tiedosto ei ole kuva (JPEG, PNG tai WebP).");
  await write(OWN + key, bytes, { contentType, by, at: new Date().toISOString() });
}

/**
 * Poistaa tuotteen kuvan (väärä kuva). Poistaa oman kuvan ja Open Food Factsin kuvan, ja
 * merkitsee Open Food Factsin kuvan hylätyksi, jottei sama väärä kuva palaa.
 */
export async function removeImage(barcode: string): Promise<void> {
  const key = barcodeKey(barcode);
  if (!key) return;
  await remove(OWN + key);
  await remove(OFF + key);
  // Hylätty: ei haeta uudelleen (aikaleima kaukana tulevaisuudessa).
  await write(MISSING + key, new Uint8Array(), { at: String(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000) });
}
