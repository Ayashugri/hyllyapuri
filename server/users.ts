// Työntekijät ja heidän PIN-koodinsa.
// Jokaisella työntekijällä on oma PIN, jolloin hintaeroilmoituksista näkee, kuka ne teki.
// Esihenkilö (STAFF_PIN) lisää ja poistaa työntekijät sovelluksen Käyttäjät-näkymässä.
//
// Tiedot säilyvät Netlify Blobsissa. PIN-koodeja ei tallenneta sellaisenaan, vaan
// avaimella laskettuna tiivisteenä - koodia ei voi lukea takaisin, sen voi vain vaihtaa.

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { storeName } from "./demo";

export interface User {
  id: string;
  name: string;
  createdAt: string;
}

interface StoredUser extends User {
  pinHash: string;
}

interface UserTable {
  secret: string;
  users: StoredUser[];
}

/** Virhe, jonka viesti näytetään käyttäjälle sellaisenaan (esim. "PIN on jo käytössä"). */
export class UserError extends Error {}

const KEY = "tyontekijat";
const NAME_MAX = 40;
const MAX_USERS = 200;
export const PIN_PATTERN = /^\d{4,8}$/;

// Muistia käytetään vain paikallisessa kehityksessä (`npm run dev`), jossa Blobsia ei ole.
const onNetlify = () => "Netlify" in globalThis;
let memory: UserTable | null = null;

function blobStore() {
  try {
    return getStore({ name: storeName("kayttajat"), consistency: "strong" });
  } catch (err) {
    if (onNetlify()) throw err;
    return null;
  }
}

const emptyTable = (): UserTable => ({ secret: randomBytes(32).toString("hex"), users: [] });

// Kirjautuneen työntekijän voimassaolo tarkistetaan joka pyynnöllä. Taulu luetaan
// tätä varten välimuistista, jottei jokainen hintahaku tee tallennushakua.
const CACHE_MS = 60_000;
let cache: { table: UserTable; at: number } | null = null;

async function readTable(): Promise<UserTable> {
  const store = blobStore();
  const table = store
    ? (((await store.get(KEY, { type: "json" })) as UserTable | null) ?? emptyTable())
    : (memory ??= emptyTable());
  cache = { table, at: Date.now() };
  return table;
}

// Taulua muokkaa vain esihenkilö, joten samanaikaisia kirjoituksia ei käytännössä tule.
async function writeTable(table: UserTable): Promise<void> {
  const store = blobStore();
  if (store) await store.setJSON(KEY, table);
  else memory = table;
  cache = { table, at: Date.now() };
}

const hashPin = (table: UserTable, pin: string) =>
  createHmac("sha256", Buffer.from(table.secret, "hex")).update(pin).digest("hex");

const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const publicUser = ({ id, name, createdAt }: StoredUser): User => ({ id, name, createdAt });

export async function listUsers(): Promise<User[]> {
  return (await readTable()).users.map(publicUser);
}

/** Palauttaa työntekijän, jonka PIN-koodi täsmää, tai null. */
export async function findUserByPin(pin: string): Promise<User | null> {
  if (!PIN_PATTERN.test(pin)) return null;
  const table = await readTable();
  const hash = hashPin(table, pin);
  let match: StoredUser | null = null;
  for (const user of table.users) if (sameHash(user.pinHash, hash)) match = user;
  return match ? publicUser(match) : null;
}

/** Onko työntekijä yhä olemassa? Poistetun työntekijän istunto lakkaa toimimasta minuutin sisällä. */
export async function isActiveUser(id: string): Promise<boolean> {
  try {
    const table = cache && Date.now() - cache.at < CACHE_MS ? cache.table : await readTable();
    return table.users.some((user) => user.id === id);
  } catch (err) {
    // Jos tallennus ei vastaa, allekirjoitettu istunto riittää: hintahaku ei saa kaatua tähän.
    console.error("Työntekijän tarkistus epäonnistui:", err);
    if (cache) return cache.table.users.some((user) => user.id === id);
    return true;
  }
}

function checkPin(table: UserTable, pin: string, exceptId?: string): string {
  if (!PIN_PATTERN.test(pin)) throw new UserError("PIN-koodissa pitää olla 4–8 numeroa.");
  const hash = hashPin(table, pin);
  if (table.users.some((user) => user.id !== exceptId && sameHash(user.pinHash, hash))) {
    throw new UserError("PIN-koodi on jo toisen työntekijän käytössä. Valitse toinen.");
  }
  return hash;
}

export async function addUser(name: string, pin: string): Promise<User> {
  const table = await readTable();
  const cleanName = name.trim().replace(/\s+/g, " ");
  if (!cleanName || cleanName.length > NAME_MAX) throw new UserError(`Anna nimi (enintään ${NAME_MAX} merkkiä).`);
  if (table.users.some((user) => user.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new UserError("Samanniminen työntekijä on jo listalla.");
  }
  if (table.users.length >= MAX_USERS) throw new UserError("Työntekijöiden enimmäismäärä on täynnä.");

  const user: StoredUser = {
    id: randomUUID(),
    name: cleanName,
    createdAt: new Date().toISOString(),
    pinHash: checkPin(table, pin),
  };
  await writeTable({ ...table, users: [...table.users, user] });
  return publicUser(user);
}

/** Vaihtaa työntekijän PIN-koodin. Palauttaa false, jos työntekijää ei löydy. */
export async function setUserPin(id: string, pin: string): Promise<boolean> {
  const table = await readTable();
  if (!table.users.some((user) => user.id === id)) return false;
  const pinHash = checkPin(table, pin, id);
  await writeTable({ ...table, users: table.users.map((user) => (user.id === id ? { ...user, pinHash } : user)) });
  return true;
}

/** Poistaa työntekijän. Palauttaa false, jos työntekijää ei löydy. */
export async function removeUser(id: string): Promise<boolean> {
  const table = await readTable();
  if (!table.users.some((user) => user.id === id)) return false;
  await writeTable({ ...table, users: table.users.filter((user) => user.id !== id) });
  return true;
}
