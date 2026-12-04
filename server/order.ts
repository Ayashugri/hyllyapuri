// Yhteinen tilauslista: kaikki puhelimet näkevät ja täydentävät samaa listaa.
// Tiedot säilyvät Netlify Blobsissa. Jokainen tuote on oma tietueensa (avain "rivi/<viivakoodi>"),
// joten eri tuotteiden lisääminen yhtä aikaa eri puhelimilla ei voi ylikirjoittaa toisiaan.

import { getStore } from "@netlify/blobs";
import { storeName } from "./demo";
import { barcodeKey, type Product } from "./data";

export interface OrderItem {
  barcode: string;
  name: string;
  quantity: number;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Virhe, jonka viesti näytetään käyttäjälle sellaisenaan. */
export class OrderError extends Error {}

const PREFIX = "rivi/";
const MAX_ITEMS = 300;
export const MAX_QUANTITY = 9999;

// Muistia käytetään vain paikallisessa kehityksessä (`npm run dev`), jossa Blobsia ei ole.
const onNetlify = () => "Netlify" in globalThis;
const memory = new Map<string, OrderItem>();

function blobStore() {
  try {
    return getStore({ name: storeName("tilauslista"), consistency: "strong" });
  } catch (err) {
    if (onNetlify()) throw err;
    return null;
  }
}

const clamp = (quantity: number) => Math.min(MAX_QUANTITY, Math.max(1, Math.round(quantity)));

async function keys(): Promise<string[]> {
  const store = blobStore();
  if (!store) return [...memory.keys()];
  return (await store.list({ prefix: PREFIX })).blobs.map((blob) => blob.key);
}

async function read(key: string): Promise<OrderItem | null> {
  const store = blobStore();
  if (!store) return memory.get(key) ?? null;
  return (await store.get(key, { type: "json" })) as OrderItem | null;
}

async function write(key: string, item: OrderItem): Promise<void> {
  const store = blobStore();
  if (store) await store.setJSON(key, item);
  else memory.set(key, item);
}

async function erase(key: string): Promise<void> {
  const store = blobStore();
  if (store) await store.delete(key);
  else memory.delete(key);
}

/** Koko lista lisäysjärjestyksessä. */
export async function listOrder(): Promise<OrderItem[]> {
  const items = await Promise.all((await keys()).map(read));
  return items
    .filter((item): item is OrderItem => item !== null)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/** Lisää tuotetta listaan, tai kasvattaa määrää jos tuote on jo listalla. */
export async function addToOrder(product: Product, quantity: number, by: string): Promise<OrderItem> {
  const key = PREFIX + barcodeKey(product.barcode);
  const now = new Date().toISOString();
  const existing = await read(key);
  if (!existing && (await keys()).length >= MAX_ITEMS) {
    throw new OrderError(`Tilauslistalla voi olla enintään ${MAX_ITEMS} tuotetta.`);
  }
  const item: OrderItem = {
    barcode: product.barcode,
    name: product.name,
    quantity: clamp((existing?.quantity ?? 0) + quantity),
    updatedBy: by,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await write(key, item);
  return item;
}

/** Asettaa tuotteen määrän. Palauttaa null, jos tuote ei ole (enää) listalla. */
export async function setOrderQuantity(barcode: string, quantity: number, by: string): Promise<OrderItem | null> {
  const key = PREFIX + barcodeKey(barcode);
  const existing = await read(key);
  if (!existing) return null;
  const item = { ...existing, quantity: clamp(quantity), updatedBy: by, updatedAt: new Date().toISOString() };
  await write(key, item);
  return item;
}

export async function removeFromOrder(barcode: string): Promise<void> {
  await erase(PREFIX + barcodeKey(barcode));
}

/** Tyhjentää koko listan kaikilta. Palauttaa poistettujen tuotteiden määrän. */
export async function clearOrder(): Promise<number> {
  const all = await keys();
  await Promise.all(all.map(erase));
  return all.length;
}
