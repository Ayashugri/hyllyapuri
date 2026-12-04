/**
 * Muuntaa backend/tuotteet.csv -tiedoston palvelinfunktion käyttämään muotoon
 * (server/generated/products.js). Ajetaan automaattisesti ennen dev- ja build-komentoja.
 *
 * Tulostaa vain lukumääriä ja saraketietoja - ei koskaan tuotteita tai hintoja.
 * Generoitu tiedosto päätyy vain funktion sisään, ei julkiselle sivulle.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProducts, VERSION } from "./csv-loader.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Oletuksena oma vienti backend/tuotteet.csv (ei GitHubissa); jos sitä ei ole, keksityt demotuotteet.
const ownCsv = resolve(root, "backend/tuotteet.csv");
const csvPath = resolve(root, process.env.PRODUCTS_CSV ?? (existsSync(ownCsv) ? ownCsv : "demo/tuotteet.csv"));
const outPath = resolve(root, "server/generated/products.js");

let payload;
if (!existsSync(csvPath)) {
  // Ilman tiedostoa käytetään testidataa (vain kehitysvaiheessa).
  const items = [
    ["6414893386488", "6414893386488", "Kevytmaito 1L", 1.29],
    ["6410405176592", "6410405176592", "Ruisleipä 400g", 2.49],
    ["5000112637922", "5000112637922", "Coca-Cola 0,5L", 1.95],
    ["6414893004008", "6414893004008", "Kananmunat 10kpl", 3.79],
  ];
  payload = { items, info: { version: VERSION, source: "testidata", loaded: items.length }, error: null };
  console.warn(`HUOM: ${csvPath} puuttuu, käytetään testidataa (${items.length} tuotetta).`);
} else {
  try {
    const { products, info } = loadProducts(csvPath);
    payload = { items: products, info, error: null };
    console.log(`Ladattu ${products.length} viivakoodia tiedostosta ${info.source}:`, JSON.stringify(info));
  } catch (err) {
    // Jos tiedostoa ei voi lukea, tuotelista jää TYHJÄKSI ja virhe näkyy /api/tila-osoitteessa.
    // Väärää dataa ei näytetä henkilökunnalle.
    payload = { items: [], info: { version: VERSION, source: "tuotteet.csv", loaded: 0 }, error: String(err.message ?? err) };
    console.error(`VIRHE: tuotteet.csv:n lataus epäonnistui: ${payload.error}`);
    if (process.env.NETLIFY) process.exitCode = 1; // älä julkaise rikkinäistä tuotelistaa
  }
}

payload.builtAt = new Date().toISOString();
// Julkinen kokeiluversio (DEMO_MODE=1 käännösvaiheessa): tiedot pidetään vain muistissa.
payload.demo = process.env.DEMO_MODE === "1";
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `export default JSON.parse(${JSON.stringify(JSON.stringify(payload))});\n`);
