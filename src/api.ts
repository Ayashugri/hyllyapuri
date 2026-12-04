export interface Product {
  barcode: string;
  name: string;
  price: number;
}

export interface SessionUser {
  id: string;
  name: string;
  role: "manager" | "staff";
}

export interface Session {
  token: string;
  expiresAt: number;
  user: SessionUser;
}

export interface Employee {
  id: string;
  name: string;
  createdAt: string;
}

export interface DataStatus {
  loaded: number;
  error: string | null;
  /** Milloin hinnat päivitettiin. */
  builtAt: string;
  /** Kuka latasi hinnat; null, jos ne tulivat GitHubin tiedostosta. */
  updatedBy?: string | null;
  source?: "lataus" | "github";
  hasPrevious?: boolean;
  /** Hintaeroilmoituksista sovellukseen päivitetyt hinnat viimeisimmän tiedoston jälkeen. */
  manualChanges?: number;
}

export interface UploadSummary {
  loaded: number;
  previous: number;
  priceChanges: number;
  added: number;
  removed: number;
  skipped: number;
  manualDiffers?: { name: string; manual: number; file: number | null }[];
}

/** Lataus pysähtyi varmistukseen: tiedostossa on paljon vähemmän tuotteita kuin nykyisessä listassa. */
export class NeedsConfirmation extends Error {
  constructor(public summary: UploadSummary) {
    super("Uudessa tiedostossa on selvästi vähemmän tuotteita kuin nykyisessä listassa.");
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const OFFLINE = "Ei yhteyttä palvelimeen. Tarkista nettiyhteys.";

// Kun palvelin hylkää istunnon (vanhentunut tai työntekijä poistettu), sovellus kirjaa ulos
// ja näyttää palvelimen kertoman syyn kirjautumisruudulla.
let onUnauthorized: (message: string) => void = () => {};
export const setUnauthorizedHandler = (handler: (message: string) => void) => {
  onUnauthorized = handler;
};

async function request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { ...init.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, OFFLINE);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.detail ?? `Palvelinvirhe (${response.status})`;
    if (response.status === 401 && token) onUnauthorized(message);
    throw new ApiError(response.status, message);
  }
  return body as T;
}

export const login = (pin: string) =>
  request<Session>("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pin }),
  });

/** Palauttaa tuotteen, tai null jos viivakoodia ei ole tuotelistassa. */
export async function fetchPrice(token: string, barcode: string): Promise<Product | null> {
  const body = await request<{ found: boolean } & Partial<Product>>(
    `/api/hinta/${encodeURIComponent(barcode)}`,
    {},
    token,
  );
  return body.found ? { barcode, name: body.name!, price: body.price! } : null;
}

export const searchProducts = (token: string, query: string, signal: AbortSignal) =>
  request<{ results: Product[]; more: boolean; approximate?: boolean }>(
    `/api/haku?q=${encodeURIComponent(query)}`,
    { signal },
    token,
  );

export const fetchStatus = (token: string) => request<DataStatus>("/api/tila", {}, token);

export interface Report {
  id: string;
  /** "new" = tuote puuttui hintalistasta (lisätty kassalle). */
  kind?: "price" | "new";
  barcode: string;
  name: string;
  systemPrice: number;
  shelfPrice: number;
  note: string;
  reportedBy?: string;
  createdAt: string;
  resolvedAt: string | null;
}

const postJson = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const fetchReports = async (token: string) =>
  (await request<{ reports: Report[] }>("/api/hintaerot", {}, token)).reports;

export const sendReport = async (token: string, barcode: string, shelfPrice: number, note: string) =>
  (await request<{ report: Report }>("/api/hintaerot", postJson({ barcode, shelfPrice, note }), token)).report;

/** Työntekijä ilmoittaa uuden tuotteen, jota ei ole hintalistassa; esihenkilö hyväksyy sen. */
export const sendNewProductReport = async (token: string, barcode: string, name: string, price: number) =>
  (
    await request<{ report: Report }>(
      "/api/hintaerot",
      postJson({ barcode, shelfPrice: price, newProductName: name, note: "" }),
      token,
    )
  ).report;

/** Esihenkilö lisää uuden tuotteen suoraan (tuote on jo lisätty kassalle). */
export const addProductDirect = async (token: string, barcode: string, name: string, price: number) =>
  (await request<{ product: Product }>("/api/hinnat/tuote", postJson({ barcode, name, price }), token)).product;

/**
 * Merkitsee hintaeroilmoituksen korjatuksi. `applyPrice` (vain esihenkilö): hinta on jo muutettu
 * kassalle, joten ilmoituksen hyllyhinta päivitetään myös sovellukseen.
 */
export const markReportResolved = (token: string, id: string, applyPrice = false) =>
  request<{ ok: true; price?: { name: string; from: number; to: number }; added?: Product }>(
    `/api/hintaerot/${encodeURIComponent(id)}`,
    postJson({ resolved: true, ...(applyPrice ? { applyPrice: true } : {}) }),
    token,
  );

export interface OrderItem {
  barcode: string;
  name: string;
  quantity: number;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export const fetchOrder = async (token: string) =>
  (await request<{ items: OrderItem[] }>("/api/tilaus", {}, token)).items;

export const addOrderItem = async (token: string, barcode: string, quantity: number) =>
  (await request<{ item: OrderItem }>("/api/tilaus", postJson({ barcode, quantity }), token)).item;

export const setOrderItemQuantity = async (token: string, barcode: string, quantity: number) =>
  (await request<{ item: OrderItem }>(`/api/tilaus/${encodeURIComponent(barcode)}`, postJson({ quantity }), token))
    .item;

export const removeOrderItem = (token: string, barcode: string) =>
  request<{ ok: true }>(`/api/tilaus/${encodeURIComponent(barcode)}`, postJson({ remove: true }), token);

export const clearOrderList = (token: string) =>
  request<{ removed: number }>("/api/tilaus/tyhjenna", postJson({}), token);

export interface ExpiryEntry {
  id: string;
  barcode: string;
  name: string;
  expiresOn: string;
  quantity: number;
  note: string;
  addedBy: string;
  createdAt: string;
}

export const fetchExpiryEntries = async (token: string) =>
  (await request<{ entries: ExpiryEntry[] }>("/api/paivaykset", {}, token)).entries;

export const addExpiryEntry = async (
  token: string,
  barcode: string,
  expiresOn: string,
  quantity: number,
  note: string,
) => (await request<{ entry: ExpiryEntry }>("/api/paivaykset", postJson({ barcode, expiresOn, quantity, note }), token)).entry;

export const markExpiryHandled = (token: string, id: string) =>
  request<{ ok: true }>(`/api/paivaykset/${encodeURIComponent(id)}`, postJson({ handled: true }), token);

/** Lähettää kassajärjestelmän CSV-viennin. `confirm` ohittaa tuotemäärän varmistuksen. */
export async function uploadPrices(token: string, file: File, confirm: boolean): Promise<UploadSummary> {
  let response: Response;
  try {
    response = await fetch("/api/hinnat", {
      method: "POST",
      // Lähetetään binäärinä: tekstinä (text/csv) Netlify tulkitsisi tiedoston UTF-8:ksi ja rikkoisi
      // Windows-merkistöllä tallennetun viennin ääkköset ennen kuin palvelin ehtii lukea sen.
      headers: {
        "content-type": "application/octet-stream",
        authorization: `Bearer ${token}`,
        ...(confirm ? { "x-vahvista": "1" } : {}),
      },
      body: file,
    });
  } catch {
    throw new ApiError(0, OFFLINE);
  }
  const body = await response.json().catch(() => null);
  if (response.status === 409 && body?.summary) throw new NeedsConfirmation(body.summary);
  if (!response.ok) {
    const message = body?.detail ?? `Palvelinvirhe (${response.status})`;
    if (response.status === 401) onUnauthorized(message);
    throw new ApiError(response.status, message);
  }
  return body.summary as UploadSummary;
}

export const restorePrices = (token: string) => request<{ ok: true }>("/api/hinnat/palauta", postJson({}), token);

export const fetchEmployees = async (token: string) =>
  (await request<{ users: Employee[] }>("/api/kayttajat", {}, token)).users;

export const addEmployee = async (token: string, name: string, pin: string) =>
  (await request<{ user: Employee }>("/api/kayttajat", postJson({ name, pin }), token)).user;

export const setEmployeePin = (token: string, id: string, pin: string) =>
  request<{ ok: true }>(`/api/kayttajat/${encodeURIComponent(id)}`, postJson({ pin }), token);

export const removeEmployee = (token: string, id: string) =>
  request<{ ok: true }>(`/api/kayttajat/${encodeURIComponent(id)}`, postJson({ remove: true }), token);

// Istuntotunniste säilyy vain välilehden ajan (sessionStorage): sivun päivitys ei
// kirjaa ulos, mutta välilehden sulkeminen kirjaa. PIN-koodia ei tallenneta mihinkään.
const STORAGE_KEY = "hyllyapuri.istunto";

export function loadSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as Session | null;
    return session?.user && session.expiresAt > Date.now() / 1000 ? session : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session | null) {
  try {
    if (session) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // yksityinen selaus tms.: istunto säilyy silti muistissa
  }
}

const euro = new Intl.NumberFormat("fi-FI", { style: "currency", currency: "EUR" });
export const formatPrice = (price: number) => euro.format(price);

/** Lukee käyttäjän kirjoittaman hinnan ("2,49", "2.49", "2,49 €"). Palauttaa null, jos se ei ole hinta. */
export function parsePriceInput(text: string): number | null {
  const cleaned = text.replace(/[\s€]/g, "").replace(",", ".");
  if (!/^\d{1,5}(\.\d{0,2})?$/.test(cleaned)) return null;
  return Number(cleaned);
}
