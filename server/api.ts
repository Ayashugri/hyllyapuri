/**
 * Hyllyapuri-API
 * --------------
 * Hintahaku, hintaeroilmoitukset, yhteinen tilauslista ja työntekijät.
 * Sama käsittelijä ajetaan Netlify-funktiona (netlify/functions/api.mts)
 * ja paikallisessa kehityksessä Viten kautta (vite.config.ts).
 *
 *   POST /api/login            { pin }  -> { token, expiresAt, user }
 *   GET  /api/hinta/:viivakoodi          -> { found, barcode, name?, price? }
 *   GET  /api/haku?q=...                 -> { results, more }
 *   GET  /api/tila                       -> datan tila (ei tuotteita)
 *   GET  /api/hintaerot                  -> { reports } (avoimet, uusin ensin)
 *   POST /api/hintaerot  { barcode, shelfPrice, note? } -> { report }
 *   POST /api/hintaerot/:id  { resolved: true }          -> { ok }
 *   GET  /api/tilaus                     -> { items } (yhteinen tilauslista)
 *   POST /api/tilaus  { barcode, quantity }             -> { item } (lisää määrää)
 *   POST /api/tilaus/:viivakoodi  { quantity } | { remove: true } -> { item } | { ok }
 *   POST /api/tilaus/tyhjenna            -> { removed } (tyhjentää koko listan)
 *   GET  /api/paivaykset                 -> { entries } (avoimet, aikaisin vanheneva ensin)
 *   POST /api/paivaykset  { barcode, expiresOn, quantity?, note? } -> { entry }
 *   POST /api/paivaykset/:id  { handled: true }        -> { ok }
 *
 * Vain esihenkilölle:
 *   POST /api/hinnat  (CSV-tiedosto)     -> { summary } (otsake x-vahvista: 1 ohittaa määrätarkistuksen)
 *   POST /api/hinnat/palauta             -> { ok } (edellinen ladattu hintalista käyttöön)
 *   POST /api/hinnat/tuote  { barcode, name, price } -> { product } (uusi tuote, jo lisätty kassalle)
 *   GET  /api/kayttajat                  -> { users }
 *   POST /api/kayttajat  { name, pin }   -> { user }
 *   POST /api/kayttajat/:id  { pin } | { remove: true }  -> { ok }
 */

import {
  createSession,
  lockedFor,
  MANAGER,
  pinConfigured,
  pinMatches,
  readSession,
  registerFailedAttempt,
  registerSuccessfulAttempt,
  type SessionUser,
} from "./auth";
import {
  dataError,
  dataStatus,
  ensureFreshData,
  findByBarcode,
  hasPrevious,
  NeedsConfirmation,
  restorePrevious,
  searchByName,
  setPrice,
  addProduct,
  cleanNewBarcode,
  ProductError,
  uploadProducts,
  UploadError,
} from "./data";
import { addEntry, listActiveEntries, markHandled } from "./expiry";
import { getProductImage, ImageError, removeImage, saveOwnImage } from "./images";
import {
  addToOrder,
  clearOrder,
  listOrder,
  MAX_QUANTITY,
  OrderError,
  removeFromOrder,
  setOrderQuantity,
} from "./order";
import { addReport, getOpenReport, listOpenReports, resolveReport } from "./reports";
import { addUser, findUserByPin, isActiveUser, listUsers, removeUser, setUserPin, UserError } from "./users";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const fail = (status: number, detail: string, headers?: Record<string, string>) => json({ detail }, status, headers);

const NO_PIN = "Palvelimelle ei ole asetettu PIN-koodia";
const NO_DATA = "Tuotelistaa ei voitu ladata. Ilmoita ylläpitäjälle.";

async function login(request: Request, ip: string): Promise<Response> {
  // Jos ympäristömuuttujaa ei ole asetettu ollenkaan, estetään kaikki käyttö
  // (mieluummin ei toimi ollenkaan kuin toimii ilman suojaa).
  if (!pinConfigured()) return fail(500, NO_PIN);

  let pin: unknown;
  try {
    pin = ((await request.json()) as { pin?: unknown })?.pin;
  } catch {
    return fail(400, "Virheellinen pyyntö");
  }
  if (typeof pin !== "string" || !pin || pin.length > 64) return fail(400, "Virheellinen pyyntö");

  const wait = await lockedFor(ip);
  if (wait > 0) {
    return fail(429, `Liian monta väärää PIN-yritystä. Yritä uudelleen ${wait} sekunnin kuluttua.`, {
      "retry-after": String(wait),
    });
  }

  // Esihenkilön PIN tarkistetaan ensin, joten esihenkilö pääsee sisään, vaikka työntekijätaulu ei vastaisi.
  let user: SessionUser | null = pinMatches(pin) ? MANAGER : null;
  if (!user) {
    try {
      const employee = await findUserByPin(pin);
      if (employee) user = { id: employee.id, name: employee.name, role: "staff" };
    } catch (err) {
      console.error("Työntekijän PIN-koodin tarkistus epäonnistui:", err);
      return fail(503, "Kirjautumista ei voitu tarkistaa juuri nyt. Yritä hetken päästä uudelleen.");
    }
  }

  if (!user) {
    await registerFailedAttempt(ip);
    return fail(401, "Väärä PIN-koodi");
  }

  await registerSuccessfulAttempt(ip);
  return json(createSession(user));
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function users(request: Request, path: string): Promise<Response> {
  if (path === "/api/kayttajat" && request.method === "GET") return json({ users: await listUsers() });
  if (request.method !== "POST") return fail(405, "Väärä metodi", { allow: "GET, POST" });

  const body = await readBody(request);
  if (!body) return fail(400, "Virheellinen pyyntö");
  const { name, pin, remove } = body;
  // Työntekijän PIN ei saa olla sama kuin esihenkilön: muuten työntekijä kirjautuisi esihenkilönä.
  if (typeof pin === "string" && pinMatches(pin)) {
    return fail(400, "Tämä PIN-koodi on varattu. Valitse toinen.");
  }

  if (path === "/api/kayttajat") {
    if (typeof name !== "string" || typeof pin !== "string") return fail(400, "Virheellinen pyyntö");
    return json({ user: await addUser(name, pin) });
  }

  const id = decodeURIComponent(path.slice("/api/kayttajat/".length));
  let found: boolean;
  if (remove === true) found = await removeUser(id);
  else if (typeof pin === "string") found = await setUserPin(id, pin);
  else return fail(400, "Virheellinen pyyntö");
  return found ? json({ ok: true }) : fail(410, "Työntekijää ei enää ole");
}

/**
 * Tuotekuvat:
 *   GET  /api/kuva/:viivakoodi[?vain-tallennetut=1] -> kuva (lähde otsakkeessa x-kuva-lahde: oma | off),
 *                                                     tai 204, jos kuvaa ei ole
 *   POST /api/kuva/:viivakoodi  (kuvatiedosto)      -> { ok } (henkilökunnan kuva)
 *   POST /api/kuva/:viivakoodi/poista               -> { ok } (vain esihenkilö: väärä kuva pois)
 */
async function images(request: Request, path: string, url: URL, session: SessionUser): Promise<Response> {
  const rest = path.slice("/api/kuva/".length);
  const [code, action] = rest.split("/");
  const barcode = decodeURIComponent(code ?? "");
  if (!/^\d{6,14}$/.test(barcode) || (action && action !== "poista")) return fail(404, "Osoitetta ei löytynyt");

  if (request.method === "GET" && !action) {
    const image = await getProductImage(barcode, url.searchParams.get("vain-tallennetut") === "1");
    // 204 eikä 404: "ei kuvaa" on tavallinen vastaus (ks. hinta-reitti).
    if (!image) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    return new Response(image.bytes.slice().buffer, {
      status: 200,
      headers: {
        "content-type": image.contentType,
        "x-kuva-lahde": image.source,
        // Sovellus pitää kuvat muistissa itse; selaimen välimuisti näyttäisi poistetun tai vaihdetun kuvan.
        "cache-control": "no-store",
      },
    });
  }
  if (request.method !== "POST") return fail(405, "Väärä metodi", { allow: "GET, POST" });

  if (action === "poista") {
    if (session.role !== "manager") return fail(403, "Vain esihenkilö voi poistaa kuvan");
    await removeImage(barcode);
    return json({ ok: true });
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 700_000) return fail(413, "Kuva on liian suuri.");
  await saveOwnImage(barcode, new Uint8Array(await request.arrayBuffer()), session.name);
  return json({ ok: true });
}

// Kassajärjestelmän vienti on noin 2 Mt; Netlify-funktion pyynnön yläraja on 6 Mt.
const UPLOAD_MAX_BYTES = 5_500_000;

async function prices(request: Request, path: string, session: SessionUser): Promise<Response> {
  if (request.method !== "POST") return fail(405, "Väärä metodi", { allow: "POST" });
  if (path === "/api/hinnat/tuote") {
    // Esihenkilö lisää uuden tuotteen suoraan "Tuotetta ei löytynyt" -kortista.
    const body = await readBody(request);
    const { barcode, name, price } = body ?? {};
    if (typeof barcode !== "string" || typeof name !== "string" || typeof price !== "number") {
      return fail(400, "Virheellinen pyyntö");
    }
    if (!Number.isFinite(price) || price < 0 || price > PRICE_MAX) return fail(400, "Tarkista hinta");
    try {
      return json({ product: await addProduct(barcode, name, Math.round(price * 100) / 100, session.name) });
    } catch (err) {
      if (err instanceof ProductError) return fail(400, err.message);
      throw err;
    }
  }
  if (path === "/api/hinnat/palauta") {
    return (await restorePrevious()) ? json({ ok: true }) : fail(410, "Edellistä hintalistaa ei ole tallessa");
  }
  if (path !== "/api/hinnat") return fail(404, "Osoitetta ei löytynyt");

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > UPLOAD_MAX_BYTES) return fail(413, "Tiedosto on liian suuri (enintään 5 Mt).");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return fail(400, "Tiedosto on tyhjä.");
  if (bytes.length > UPLOAD_MAX_BYTES) return fail(413, "Tiedosto on liian suuri (enintään 5 Mt).");

  try {
    const summary = await uploadProducts(bytes, session.name, request.headers.get("x-vahvista") === "1");
    return json({ summary });
  } catch (err) {
    if (err instanceof NeedsConfirmation) return json({ detail: err.message, summary: err.summary }, 409);
    if (err instanceof UploadError) return fail(400, err.message);
    throw err;
  }
}

const validQuantity = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_QUANTITY;

async function order(request: Request, path: string, session: SessionUser): Promise<Response> {
  if (path === "/api/tilaus" && request.method === "GET") return json({ items: await listOrder() });
  if (request.method !== "POST") return fail(405, "Väärä metodi", { allow: "GET, POST" });

  if (path === "/api/tilaus/tyhjenna") return json({ removed: await clearOrder() });

  const body = await readBody(request);
  if (!body) return fail(400, "Virheellinen pyyntö");

  if (path === "/api/tilaus") {
    if (typeof body.barcode !== "string" || !validQuantity(body.quantity)) return fail(400, "Virheellinen pyyntö");
    // Nimi otetaan aina palvelimen tuotelistasta, ei selaimelta.
    const product = findByBarcode(body.barcode.slice(0, 64));
    if (!product) return fail(400, "Tuotetta ei löytynyt");
    return json({ item: await addToOrder(product, body.quantity, session.name) });
  }

  const barcode = decodeURIComponent(path.slice("/api/tilaus/".length));
  if (!/^\d{1,14}$/.test(barcode)) return fail(404, "Osoitetta ei löytynyt");
  if (body.remove === true) {
    await removeFromOrder(barcode);
    return json({ ok: true });
  }
  if (!validQuantity(body.quantity)) return fail(400, "Virheellinen pyyntö");
  const item = await setOrderQuantity(barcode, body.quantity, session.name);
  return item ? json({ item }) : fail(410, "Tuote on jo poistettu tilauslistalta");
}

const DAY_MS = 86_400_000;

/** Hyväksyy todellisen päivämäärän VVVV-KK-PP, enintään vuoden takaa ja viiden vuoden päähän. */
function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) return false;
  return time > Date.now() - 366 * DAY_MS && time < Date.now() + 5 * 366 * DAY_MS;
}

// Päiväysseuranta on toistaiseksi vain esihenkilön käytössä (testivaihe). Kun se avataan
// kaikille, vaihda tämä ja sivun EXPIRY_FOR_STAFF (src/expiry.ts) arvoon true.
const EXPIRY_FOR_STAFF = false;

async function expiry(request: Request, path: string, session: SessionUser): Promise<Response> {
  if (!EXPIRY_FOR_STAFF && session.role !== "manager") {
    return fail(403, "Päiväysseuranta on testivaiheessa vain esihenkilön käytössä");
  }
  if (path === "/api/paivaykset" && request.method === "GET") return json({ entries: await listActiveEntries() });
  if (request.method !== "POST") return fail(405, "Väärä metodi", { allow: "GET, POST" });

  const body = await readBody(request);
  if (!body) return fail(400, "Virheellinen pyyntö");

  if (path !== "/api/paivaykset") {
    if (body.handled !== true) return fail(400, "Virheellinen pyyntö");
    const found = await markHandled(decodeURIComponent(path.slice("/api/paivaykset/".length)), session.name);
    return found ? json({ ok: true }) : fail(410, "Kirjausta ei enää ole");
  }

  const { barcode, expiresOn, quantity = 1, note } = body;
  if (typeof barcode !== "string") return fail(400, "Virheellinen pyyntö");
  if (!validDate(expiresOn)) return fail(400, "Tarkista päivämäärä");
  if (!validQuantity(quantity)) return fail(400, "Tarkista määrä");
  // Nimi otetaan aina palvelimen tuotelistasta, ei selaimelta.
  const product = findByBarcode(barcode.slice(0, 64));
  if (!product) return fail(400, "Tuotetta ei löytynyt");

  const entry = await addEntry({
    barcode: product.barcode,
    name: product.name,
    expiresOn,
    quantity,
    note: typeof note === "string" ? note.trim().slice(0, NOTE_MAX) : "",
    addedBy: session.name,
  });
  return json({ entry });
}

const NOTE_MAX = 200;
const PRICE_MAX = 100_000;

async function reports(request: Request, path: string, session: SessionUser): Promise<Response> {
  if (path === "/api/hintaerot" && request.method === "GET") return json({ reports: await listOpenReports() });
  if (request.method !== "POST") return fail(405, "Väärä metodi", { allow: "GET, POST" });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "Virheellinen pyyntö");
  }

  if (path !== "/api/hintaerot") {
    if (body?.resolved !== true) return fail(400, "Virheellinen pyyntö");
    const id = decodeURIComponent(path.slice("/api/hintaerot/".length));
    // "Hinta muutettu kassalle": ilmoituksen hyllyhinta päivitetään myös sovellukseen (vain esihenkilö).
    if (body.applyPrice === true) {
      if (session.role !== "manager") return fail(403, "Vain esihenkilö voi päivittää hinnan");
      const report = await getOpenReport(id);
      if (!report) return fail(410, "Ilmoitusta ei enää ole");
      if (report.kind === "new") {
        // Uusi tuote: lisätään sovellukseen, ellei joku ehtinyt jo lisätä sitä (silloin päivitetään hinta).
        let added;
        try {
          added = await addProduct(report.barcode, report.name, report.shelfPrice, session.name);
        } catch (err) {
          if (!(err instanceof ProductError) || err.message !== "Tuote on jo hintalistassa.") throw err;
          const price = await setPrice(report.barcode, report.shelfPrice, session.name);
          await resolveReport(id, session.name);
          return json({ ok: true, price });
        }
        await resolveReport(id, session.name);
        return json({ ok: true, added });
      }
      const price = await setPrice(report.barcode, report.shelfPrice, session.name);
      if (!price) return fail(400, "Tuotetta ei enää löydy hintalistasta");
      await resolveReport(id, session.name);
      return json({ ok: true, price });
    }
    const found = await resolveReport(id, session.name);
    return found ? json({ ok: true }) : fail(410, "Ilmoitusta ei enää ole");
  }

  const { barcode, shelfPrice, note, newProductName } = body ?? {};
  if (typeof barcode !== "string" || typeof shelfPrice !== "number") return fail(400, "Virheellinen pyyntö");
  if (!Number.isFinite(shelfPrice) || shelfPrice < 0 || shelfPrice > PRICE_MAX) {
    return fail(400, "Tarkista hyllyhinta");
  }

  // Uusi tuote, jota ei ole hintalistassa (lisätty kassalle): esihenkilö hyväksyy sen Hintaerot-välilehdellä.
  if (typeof newProductName === "string") {
    const clean = cleanNewBarcode(barcode);
    if (!clean) return fail(400, "Tarkista viivakoodi (6–14 numeroa).");
    const name = newProductName.trim().replace(/\s+/g, " ").toUpperCase();
    if (!name || name.length > 80) return fail(400, "Anna tuotteen nimi (enintään 80 merkkiä).");
    if (findByBarcode(clean)) return fail(400, "Tuote on jo hintalistassa.");
    const report = await addReport({
      kind: "new",
      barcode: clean,
      name,
      systemPrice: 0,
      shelfPrice: Math.round(shelfPrice * 100) / 100,
      note: typeof note === "string" ? note.trim().slice(0, NOTE_MAX) : "",
      reportedBy: session.name,
    });
    return json({ report });
  }
  // Nimi ja kassan hinta otetaan aina palvelimen tuotelistasta, ei selaimelta.
  const product = findByBarcode(barcode.slice(0, 64));
  if (!product) return fail(400, "Tuotetta ei löytynyt");

  const report = await addReport({
    barcode: product.barcode,
    name: product.name,
    systemPrice: product.price,
    shelfPrice: Math.round(shelfPrice * 100) / 100,
    note: typeof note === "string" ? note.trim().slice(0, NOTE_MAX) : "",
    reportedBy: session.name,
  });
  return json({ report });
}

function sessionOf(request: Request): SessionUser | null {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? readSession(header.slice(7)) : null;
}

export async function handleApi(request: Request, ip: string): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");

  if (path === "/api/login") {
    return request.method === "POST" ? login(request, ip) : fail(405, "Väärä metodi", { allow: "POST" });
  }

  if (!pinConfigured()) return fail(500, NO_PIN);
  const session = sessionOf(request);
  if (!session) return fail(401, "Kirjautuminen vanhentui");
  if (session.role === "staff" && !(await isActiveUser(session.id))) {
    return fail(401, "Käyttöoikeutesi on poistettu");
  }

  if (path.startsWith("/api/kuva/")) {
    try {
      return await images(request, path, url, session);
    } catch (err) {
      if (err instanceof ImageError) return fail(400, err.message);
      console.error("Kuvan käsittely epäonnistui:", err);
      return fail(503, "Kuvaa ei voitu käsitellä juuri nyt.");
    }
  }

  if (path === "/api/hinnat" || path.startsWith("/api/hinnat/")) {
    if (session.role !== "manager") return fail(403, "Vain esihenkilö voi päivittää hinnat");
    try {
      return await prices(request, path, session);
    } catch (err) {
      console.error("Hintojen päivitys epäonnistui:", err);
      return fail(503, "Hintoja ei voitu tallentaa juuri nyt. Yritä hetken päästä uudelleen.");
    }
  }

  // Hinnat voivat vaihtua kesken päivän (esihenkilön lataus): tarkistetaan ennen hakuja.
  await ensureFreshData();

  if (path === "/api/kayttajat" || path.startsWith("/api/kayttajat/")) {
    if (session.role !== "manager") return fail(403, "Vain esihenkilö voi hallita työntekijöitä");
    try {
      return await users(request, path);
    } catch (err) {
      if (err instanceof UserError) return fail(400, err.message);
      console.error("Työntekijöiden käsittely epäonnistui:", err);
      return fail(503, "Työntekijöitä ei voitu tallentaa juuri nyt. Yritä hetken päästä uudelleen.");
    }
  }

  if (path === "/api/tilaus" || path.startsWith("/api/tilaus/")) {
    try {
      return await order(request, path, session);
    } catch (err) {
      if (err instanceof OrderError) return fail(400, err.message);
      console.error("Tilauslistan käsittely epäonnistui:", err);
      return fail(503, "Tilauslistaa ei voitu tallentaa juuri nyt. Yritä hetken päästä uudelleen.");
    }
  }

  if (path === "/api/paivaykset" || path.startsWith("/api/paivaykset/")) {
    try {
      return await expiry(request, path, session);
    } catch (err) {
      console.error("Päiväysten käsittely epäonnistui:", err);
      return fail(503, "Päiväyksiä ei voitu tallentaa juuri nyt. Yritä hetken päästä uudelleen.");
    }
  }

  if (path === "/api/hintaerot" || path.startsWith("/api/hintaerot/")) {
    try {
      return await reports(request, path, session);
    } catch (err) {
      console.error("Hintaeroilmoitusten käsittely epäonnistui:", err);
      return fail(503, "Ilmoituksia ei voitu tallentaa juuri nyt. Yritä hetken päästä uudelleen.");
    }
  }

  if (request.method !== "GET") return fail(405, "Väärä metodi", { allow: "GET" });

  if (path === "/api/tila") return json({ ...dataStatus(), hasPrevious: await hasPrevious() });

  if (path === "/api/haku") {
    if (dataError()) return fail(503, NO_DATA);
    const q = (url.searchParams.get("q") ?? "").slice(0, 100).trim();
    // Pelkkä numerosarja on viivakoodi: haetaan täsmälleen sillä.
    if (/^\d{6,14}$/.test(q)) {
      const product = findByBarcode(q);
      return json({ results: product ? [product] : [], more: false });
    }
    return json(searchByName(q));
  }

  const match = path.match(/^\/api\/hinta\/([^/]+)$/);
  if (match) {
    if (dataError()) return fail(503, NO_DATA);
    let barcode: string;
    try {
      barcode = decodeURIComponent(match[1]);
    } catch {
      return fail(400, "Virheellinen viivakoodi");
    }
    const product = findByBarcode(barcode.slice(0, 64));
    // Tuntematon viivakoodi on tavallinen vastaus, ei virhe: 404-tilakoodi saisi
    // Netlifyn etsimään samaa polkua vielä staattisista tiedostoista.
    return json(product ? { found: true, ...product, barcode } : { found: false, barcode });
  }

  return fail(404, "Osoitetta ei löytynyt");
}
