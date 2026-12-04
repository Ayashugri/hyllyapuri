import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { isDemo, storeName } from "./demo";

// Esihenkilön PIN luetaan ympäristömuuttujasta, EI koodista. Työntekijöiden omat
// PIN-koodit ovat tiedostossa users.ts.
// Netlifyssä: Site configuration -> Environment variables -> STAFF_PIN.
const staffPin = () => process.env.STAFF_PIN || (isDemo() ? "1234" : "");

export const pinConfigured = () => staffPin().length > 0;

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export function pinMatches(candidate: string): boolean {
  return timingSafeEqual(sha256(candidate), sha256(staffPin()));
}

// --- Istunto -----------------------------------------------------------------
// Kirjautumisen jälkeen selain saa allekirjoitetun, vanhenevan tunnisteen, jossa on
// kirjautujan nimi ja rooli. PIN-koodia ei säilytetä selaimessa eikä lähetetä hakujen mukana.
// Allekirjoitusavain johdetaan esihenkilön PIN-koodista: sen vaihto kirjaa kaikki ulos.

export interface SessionUser {
  id: string;
  name: string;
  role: "manager" | "staff";
}

export const MANAGER: SessionUser = { id: "esihenkilo", name: "Esihenkilö", role: "manager" };

const SESSION_SECONDS = 12 * 60 * 60;

const sign = (payload: string) =>
  createHmac("sha256", sha256(`hyllyapuri-istunto-v2:${staffPin()}`)).update(payload).digest("base64url");

export function createSession(user: SessionUser): { token: string; expiresAt: number; user: SessionUser } {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const payload = Buffer.from(JSON.stringify({ e: expiresAt, u: user.id, n: user.name, r: user.role })).toString(
    "base64url",
  );
  return { token: `${payload}.${sign(payload)}`, expiresAt, user };
}

/** Palauttaa kirjautujan, jos tunniste on aito ja voimassa. */
export function readSession(token: string): SessionUser | null {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { e, u, n, r } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof e !== "number" || e <= Date.now() / 1000) return null;
    if (typeof u !== "string" || typeof n !== "string" || (r !== "manager" && r !== "staff")) return null;
    return { id: u, name: n, role: r };
  } catch {
    return null;
  }
}

// --- PIN-yritysten rajoitus (brute-force-suoja) ------------------------------
// Väärät yritykset lasketaan ip-osoitteittain. Laskuri säilytetään Netlify Blobsissa,
// koska funktion muisti ei säily kutsujen välillä. Paikallisessa kehityksessä
// (ilman Blobsia) käytetään muistia.

const MAX_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 300; // 5 minuuttia

interface Attempts {
  count: number;
  lockedUntil: number;
}

const memory = new Map<string, Attempts>();

function blobStore() {
  try {
    return getStore({ name: storeName("pin-yritykset"), consistency: "strong" });
  } catch {
    return null;
  }
}

const storeKey = (ip: string) => createHash("sha256").update(ip).digest("hex");

async function readAttempts(ip: string): Promise<Attempts | null> {
  const store = blobStore();
  if (store) {
    try {
      return (await store.get(storeKey(ip), { type: "json" })) as Attempts | null;
    } catch {
      // Blobs ei käytettävissä: jatketaan muistilla
    }
  }
  return memory.get(ip) ?? null;
}

async function writeAttempts(ip: string, value: Attempts | null): Promise<void> {
  if (value) memory.set(ip, value);
  else memory.delete(ip);
  const store = blobStore();
  if (!store) return;
  try {
    if (value) await store.setJSON(storeKey(ip), value);
    else await store.delete(storeKey(ip));
  } catch {
    // muistissa oleva laskuri riittää varalle
  }
}

/** Palauttaa jäljellä olevat lukitussekunnit, tai 0 jos ip ei ole lukittu. */
export async function lockedFor(ip: string): Promise<number> {
  const entry = await readAttempts(ip);
  const now = Date.now() / 1000;
  return entry && entry.lockedUntil > now ? Math.ceil(entry.lockedUntil - now) : 0;
}

export async function registerFailedAttempt(ip: string): Promise<void> {
  const entry = (await readAttempts(ip)) ?? { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= MAX_ATTEMPTS) {
    entry.lockedUntil = Date.now() / 1000 + LOCKOUT_SECONDS;
    entry.count = 0;
  }
  await writeAttempts(ip, entry);
}

export async function registerSuccessfulAttempt(ip: string): Promise<void> {
  if (await readAttempts(ip)) await writeAttempts(ip, null);
}
