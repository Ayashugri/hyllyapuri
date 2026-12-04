// Hintaeroilmoitukset: henkilökunta ilmoittaa, kun hyllyn hinta poikkeaa kassan hinnasta.
// Ilmoitukset säilyvät pysyvästi Netlify Blobsissa (ei ulkoista tietokantaa, ei avaimia).
//
// Jokainen ilmoitus on oma tietueensa: avoimet avaimella "avoin/<id>" ja korjatut
// avaimella "korjattu/<id>". Näin kaksi samanaikaista ilmoitusta ei voi ylikirjoittaa toisiaan.

import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { storeName } from "./demo";

export interface Report {
  id: string;
  /** "new" = tuotetta ei ole hintalistassa (lisätty kassalle); muuten hintaero. */
  kind?: "price" | "new";
  barcode: string;
  name: string;
  systemPrice: number;
  shelfPrice: number;
  note: string;
  /** Ilmoittajan nimi. Puuttuu ilmoituksista, jotka tehtiin ennen henkilökohtaisia PIN-koodeja. */
  reportedBy?: string;
  resolvedBy?: string;
  createdAt: string;
  resolvedAt: string | null;
}

const OPEN = "avoin/";
const RESOLVED = "korjattu/";
const LIST_LIMIT = 300;
// id alkaa aikaleimalla, joten avaimet ovat aikajärjestyksessä
const ID_PATTERN = /^\d{13}-[0-9a-f-]{36}$/;

// Netlifyssä tallennuksen on onnistuttava tai pyyntö epäonnistuu - ilmoitus ei saa kadota hiljaa.
// Muistia käytetään vain paikallisessa kehityksessä (`npm run dev`), jossa Blobsia ei ole.
const onNetlify = () => "Netlify" in globalThis;
const memory = new Map<string, Report>();

function blobStore() {
  try {
    return getStore({ name: storeName("hintaerot"), consistency: "strong" });
  } catch (err) {
    if (onNetlify()) throw err;
    return null;
  }
}

/** Avoimet ilmoitukset, uusin ensin. */
export async function listOpenReports(): Promise<Report[]> {
  const store = blobStore();
  if (!store) return [...memory.values()].filter((r) => !r.resolvedAt).reverse();

  const { blobs } = await store.list({ prefix: OPEN });
  const newest = blobs.map((blob) => blob.key).sort().reverse().slice(0, LIST_LIMIT);
  const reports = await Promise.all(newest.map((key) => store.get(key, { type: "json" }) as Promise<Report | null>));
  // null = ilmoitus ehdittiin merkitä korjatuksi listauksen ja haun välissä
  return reports.filter((report): report is Report => report !== null);
}

export async function addReport(
  input: Omit<Report, "id" | "createdAt" | "resolvedAt" | "resolvedBy">,
): Promise<Report> {
  const now = new Date();
  const report: Report = {
    ...input,
    id: `${String(now.getTime()).padStart(13, "0")}-${randomUUID()}`,
    createdAt: now.toISOString(),
    resolvedAt: null,
  };
  const store = blobStore();
  if (store) await store.setJSON(OPEN + report.id, report);
  else memory.set(report.id, report);
  return report;
}

/** Avoin ilmoitus tunnisteella, tai null. */
export async function getOpenReport(id: string): Promise<Report | null> {
  if (!ID_PATTERN.test(id)) return null;
  const store = blobStore();
  if (!store) {
    const report = memory.get(id);
    return report && !report.resolvedAt ? report : null;
  }
  return (await store.get(OPEN + id, { type: "json" })) as Report | null;
}

/** Merkitsee ilmoituksen korjatuksi. Palauttaa false, jos avointa ilmoitusta ei löydy. */
export async function resolveReport(id: string, resolvedBy: string): Promise<boolean> {
  if (!ID_PATTERN.test(id)) return false;
  const resolvedAt = new Date().toISOString();

  const store = blobStore();
  if (!store) {
    const report = memory.get(id);
    if (!report || report.resolvedAt) return false;
    memory.set(id, { ...report, resolvedAt, resolvedBy });
    return true;
  }

  const report = (await store.get(OPEN + id, { type: "json" })) as Report | null;
  if (!report) return false;
  // Ensin kopio korjattuihin, vasta sitten poisto avoimista: ilmoitus ei katoa, vaikka väliin tulisi virhe.
  await store.setJSON(RESOLVED + id, { ...report, resolvedAt, resolvedBy });
  await store.delete(OPEN + id);
  return true;
}
