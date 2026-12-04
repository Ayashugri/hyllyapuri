// Päiväysvalvonta: henkilökunta kirjaa tuotteen viimeisen käyttö- tai parasta ennen -päivän,
// ja sovellus näyttää, mitkä tuotteet vanhenevat pian. Tiedot säilyvät Netlify Blobsissa.
//
// Jokainen kirjaus on oma tietueensa: avoimet avaimella "aktiivinen/<id>" ja käsitellyt
// (poistettu hyllystä tai alennettu) avaimella "kasitelty/<id>".

import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { storeName } from "./demo";

export interface ExpiryEntry {
  id: string;
  barcode: string;
  name: string;
  /** Päivämäärä muodossa VVVV-KK-PP */
  expiresOn: string;
  quantity: number;
  note: string;
  addedBy: string;
  createdAt: string;
  handledAt: string | null;
  handledBy?: string;
}

const ACTIVE = "aktiivinen/";
const HANDLED = "kasitelty/";
const LIST_LIMIT = 500;
const ID_PATTERN = /^\d{13}-[0-9a-f-]{36}$/;

// Muistia käytetään vain paikallisessa kehityksessä (`npm run dev`), jossa Blobsia ei ole.
const onNetlify = () => "Netlify" in globalThis;
const memory = new Map<string, ExpiryEntry>();

function blobStore() {
  try {
    return getStore({ name: storeName("paivaykset"), consistency: "strong" });
  } catch (err) {
    if (onNetlify()) throw err;
    return null;
  }
}

/** Avoimet kirjaukset, aikaisin vanheneva ensin. */
export async function listActiveEntries(): Promise<ExpiryEntry[]> {
  const store = blobStore();
  let entries: ExpiryEntry[];
  if (!store) {
    entries = [...memory.values()].filter((entry) => !entry.handledAt);
  } else {
    const { blobs } = await store.list({ prefix: ACTIVE });
    const keys = blobs.map((blob) => blob.key).sort().reverse().slice(0, LIST_LIMIT);
    const found = await Promise.all(keys.map((key) => store.get(key, { type: "json" }) as Promise<ExpiryEntry | null>));
    // null = kirjaus ehdittiin merkitä käsitellyksi listauksen ja haun välissä
    entries = found.filter((entry): entry is ExpiryEntry => entry !== null);
  }
  return entries.sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.name.localeCompare(b.name, "fi"));
}

export async function addEntry(
  input: Omit<ExpiryEntry, "id" | "createdAt" | "handledAt" | "handledBy">,
): Promise<ExpiryEntry> {
  const now = new Date();
  const entry: ExpiryEntry = {
    ...input,
    id: `${String(now.getTime()).padStart(13, "0")}-${randomUUID()}`,
    createdAt: now.toISOString(),
    handledAt: null,
  };
  const store = blobStore();
  if (store) await store.setJSON(ACTIVE + entry.id, entry);
  else memory.set(entry.id, entry);
  return entry;
}

/** Merkitsee kirjauksen käsitellyksi. Palauttaa false, jos avointa kirjausta ei löydy. */
export async function markHandled(id: string, handledBy: string): Promise<boolean> {
  if (!ID_PATTERN.test(id)) return false;
  const handledAt = new Date().toISOString();

  const store = blobStore();
  if (!store) {
    const entry = memory.get(id);
    if (!entry || entry.handledAt) return false;
    memory.set(id, { ...entry, handledAt, handledBy });
    return true;
  }

  const entry = (await store.get(ACTIVE + id, { type: "json" })) as ExpiryEntry | null;
  if (!entry) return false;
  // Ensin kopio käsiteltyihin, vasta sitten poisto avoimista: kirjaus ei katoa, vaikka väliin tulisi virhe.
  await store.setJSON(HANDLED + id, { ...entry, handledAt, handledBy });
  await store.delete(ACTIVE + id);
  return true;
}
