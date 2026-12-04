/**
 * CSV-lukija tuotetiedoille
 * --------------------------
 * Lukee kassajärjestelmän CSV-viennin ja poimii siitä VAIN
 * viivakoodin, tuotenimen ja myyntihinnan. Muut sarakkeet (ostohinta, kate jne.)
 * jätetään kokonaan lukematta eikä niitä tallenneta mihinkään.
 *
 * Lukija tunnistaa itse:
 *   - erottimen (;  ,  tab)
 *   - merkistön (UTF-8 tai Windows-1252)
 *   - desimaalipilkun hinnoissa (1,29 tai 1 234,50)
 *   - otsikkorivin (vaikka tiedoston alussa olisi ylimääräisiä rivejä)
 *   - oikeat sarakkeet nimen perusteella
 *
 * Jos tunnistus valitsee väärän sarakkeen, sen voi ohittaa Netlifyn
 * ympäristömuuttujilla COL_BARCODE, COL_NAME ja COL_PRICE
 * (arvoksi sarakkeen otsikko sellaisenaan).
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";

// Versiomerkintä: näkyy build-lokissa ja /api/tila-osoitteessa.
export const VERSION = "v6-aakkoskorjaus";

const BARCODE_HINTS = ["ean", "viivakoodi", "barcode", "viivak"];
// Kassajärjestelmän vienti, jossa vk1, vk2, vk3 ... = tuotteen eri viivakoodit (kaikki luetaan)
const BARCODE_COLUMN_RE = /^vk\d*$/;
// Näissä sarakkeissa viivakoodi voi olla, jos arvot näyttävät viivakoodeilta (8-14 numeroa)
const CODE_LIKE_HEADERS = ["numero", "tuotenumero", "tuotenro", "koodi", "tuotekoodi", "nro"];
const NAME_HINTS = ["tuotenimi", "tuotteen nimi", "nimike", "nimi", "kuvaus", "name", "tuote", "product"];
const PRICE_EXCLUDE = ["osto", "kate", "cost", "ilman", "veroton", "alv%", "alv %", "alv-%", "alviprosentti", "vero%", "excl"];

// Windows-1252-merkistön merkit kohdissa 0x80-0x9F (muut tavut ovat samat kuin Latin-1:ssä).
// Taulukko on tässä itse, koska kaikki ajoympäristöt eivät tue TextDecoderin "windows-1252"-tilaa.
const CP1252_HIGH =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

function decodeCp1252(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    const chunk = bytes.subarray(i, i + 8192);
    text += String.fromCharCode(...chunk.map((b) => b)).replace(/[\u0080-\u009f]/g, (c) => CP1252_HIGH[c.charCodeAt(0) - 0x80]);
  }
  return text;
}

/** Kelpaako tavujono UTF-8:ksi? Tarkistetaan itse (TextDecoderin fatal-tilaa ei tueta kaikkialla). */
function isUtf8(bytes) {
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    const extra = b < 0x80 ? 0 : b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : -1;
    if (extra < 0) return false;
    for (let k = 1; k <= extra; k++) if ((bytes[i + k] & 0xc0) !== 0x80) return false;
    i += extra + 1;
  }
  return true;
}

export function decodeText(bytes) {
  if (isUtf8(bytes)) {
    const text = new TextDecoder("utf-8").decode(bytes); // poistaa myös BOM-merkin alusta
    return [text, "utf-8-sig"];
  }
  return [decodeCp1252(bytes), "cp1252"];
}

export function detectDelimiter(text) {
  const sample = text.split(/\r\n|\r|\n/).slice(0, 20).join("\n");
  let best = ";";
  let bestCount = 0;
  for (const d of [";", ",", "\t", "|"]) {
    const count = sample.split(d).length - 1;
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/** CSV-jäsennin: lainausmerkit, tuplalainaus ("") ja rivinvaihdot kentän sisällä. */
export function parseCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let fieldStart = true;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        field += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' && fieldStart) {
      inQuotes = true;
      fieldStart = false;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
      fieldStart = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStart = true;
    } else {
      field += ch;
      fieldStart = false;
    }
    i++;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const norm = (s) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

export function parsePrice(value) {
  let s = (value ?? "").trim().replace(/[  ]/g, "");
  s = s.replaceAll("€", "").replaceAll("EUR", "").replaceAll("eur", "");
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) {
    // viimeinen merkki on desimaalierotin, toinen tuhaterotin
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replaceAll(".", "").replace(",", ".");
    else s = s.replaceAll(",", "");
  } else {
    s = s.replace(",", ".");
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const price = Number(s);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

export function cleanBarcode(value) {
  let s = (value ?? "").trim();
  if (!s) return null;
  if (/[eE]\+?\d+$/.test(s)) return null; // Excelin tieteellinen merkintä (6,41E+12)
  s = s.replace(/\.0+$/, ""); // "6414893386488.0" -> "6414893386488"
  const digits = s.replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 14 ? digits : null;
}

// Osa kassajärjestelmän riveistä on tallennettu vanhalla DOS-merkistöllä (CP850), jolloin
// ääkköset näkyvät viennissä väärinä merkkeinä: Ä -> Ž, Ö -> ™, ä -> „, ö -> ”.
const SLAVIC_LETTERS = /[ŠšČčĆćĐđŘřĚěŁłŻżŹźŃńĘęĄą]/;

/** Palauttaa ääkköset tuotenimeen, jos ne ovat vääristyneet DOS-merkistön takia. */
export function fixDosUmlauts(name) {
  if (!/[Žž™„”]/.test(name)) return name;
  let fixed = name;
  // „ aloittaa oikeasti lainauksen: korjataan vain kirjaimen jäljestä (toistetaan, jotta „„ -> ää)
  for (let previous = ""; previous !== fixed; ) {
    previous = fixed;
    fixed = fixed.replace(/(?<=\p{L})„/gu, "ä");
  }
  // ™ on oikeasti tavaramerkki sanan lopussa: korjataan vain kirjaimen edeltä
  fixed = fixed.replace(/™(?=\p{L})/gu, "Ö");
  // ” on oikeasti tuumamerkki numeron jäljessä tai lainauksen loppu
  fixed = fixed.replace(/”(?=\p{L})/gu, "ö");
  if (!/[„“"]/.test(fixed)) fixed = fixed.replace(/(?<=\p{L})”/gu, "ö");
  // Ž on oikea kirjain mm. tšekissä ja puolassa: ei kosketa nimiin, joissa on muita slaavilaisia kirjaimia
  if (!SLAVIC_LETTERS.test(name)) fixed = fixed.replaceAll("Ž", "Ä").replaceAll("ž", "ä");
  return fixed;
}

/** Kertoo miksi viivakoodi hylättiin (vain tyyppi, ei itse arvoa). */
function barcodeProblem(value) {
  const s = (value ?? "").trim();
  if (!s) return "tyhja";
  if (/[eE]\+?\d+$/.test(s)) return "tieteellinen_merkinta";
  const digits = s.replace(/\.0+$/, "").replace(/\D/g, "");
  if (!digits) return "ei_numeroita";
  return `pituus_${digits.length}`;
}

/** Vertailuavain: EAN-13, UPC-A ja etunollilliset muodot täsmäävät keskenään. */
export function barcodeKey(barcode) {
  return (barcode ?? "").replace(/\D/g, "").replace(/^0+/, "");
}

function findHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = rows[i].map(norm);
    const hasBarcode = cells.some((c) => BARCODE_HINTS.some((h) => c.includes(h)) || BARCODE_COLUMN_RE.test(c));
    const hasPrice = cells.some((c) => c.includes("hinta") || c.includes("price"));
    if (hasBarcode && hasPrice) return i;
  }
  return 0;
}

function pickColumn(headers, overrideName, hints) {
  const normed = headers.map(norm);
  if (overrideName) {
    const idx = normed.indexOf(norm(overrideName));
    if (idx !== -1) return idx;
  }
  for (const hint of hints) {
    const idx = normed.indexOf(hint);
    if (idx !== -1) return idx;
  }
  for (const hint of hints) {
    const idx = normed.findIndex((h) => h.includes(hint));
    if (idx !== -1) return idx;
  }
  return null;
}

function pickPriceColumn(headers, overrideName) {
  const normed = headers.map(norm);
  if (overrideName && normed.includes(norm(overrideName))) return normed.indexOf(norm(overrideName));

  const allowed = (h) => !PRICE_EXCLUDE.some((bad) => h.includes(bad));
  const rules = [
    (h) => h.includes("myynti") && ["sis", "verollinen", "incl"].some((k) => h.includes(k)),
    (h) => h.includes("myyntihinta"),
    (h) => h.includes("myynti") && h.includes("hinta"),
    (h) => h === "hinta",
    (h) => h.includes("hinta"),
    (h) => h.includes("price"),
  ];
  for (const rule of rules) {
    const idx = normed.findIndex((h) => allowed(h) && rule(h));
    if (idx !== -1) return idx;
  }
  return null;
}

function guessBarcodeByContent(dataRows, ncols) {
  let best = null;
  let bestScore = 0;
  for (let col = 0; col < ncols; col++) {
    const values = dataRows.slice(0, 200).filter((r) => col < r.length && r[col].trim()).map((r) => r[col]);
    if (!values.length) continue;
    const score = values.filter((v) => cleanBarcode(v)).length / values.length;
    if (score > bestScore) {
      best = col;
      bestScore = score;
    }
  }
  return bestScore >= 0.8 ? best : null;
}

/** Sisältääkö sarake viivakoodin näköisiä arvoja (vähintään 20 kpl, 8-14 numeroa)? */
function hasBarcodeLikeValues(dataRows, col) {
  let count = 0;
  for (const r of dataRows) {
    if (col < r.length && r[col].trim()) {
      const b = cleanBarcode(r[col]);
      if (b && b.length >= 8 && ++count >= 20) return true;
    }
  }
  return false;
}

/**
 * Palauttaa [sarakkeet, tiukatSarakkeet]. Tiukoista sarakkeista (esim. 'numero',
 * jossa on myös lyhyitä sisäisiä tuotenumeroita) hyväksytään vain vähintään 8-numeroiset arvot.
 */
function pickBarcodeColumns(headers, dataRows, override) {
  const normed = headers.map(norm);
  if (override) {
    const cols = override.split(",").filter((n) => normed.includes(norm(n))).map((n) => normed.indexOf(norm(n)));
    if (cols.length) return [cols, new Set()];
  }
  let cols = [];
  normed.forEach((h, i) => {
    if (BARCODE_HINTS.some((k) => h.includes(k)) || BARCODE_COLUMN_RE.test(h)) cols.push(i);
  });
  const strict = new Set();
  normed.forEach((h, i) => {
    if (!cols.includes(i) && CODE_LIKE_HEADERS.includes(h) && hasBarcodeLikeValues(dataRows, i)) {
      cols.push(i);
      strict.add(i);
    }
  });
  if (!cols.length) {
    const guess = guessBarcodeByContent(dataRows, headers.length);
    if (guess !== null) cols = [guess];
  }
  return [cols, strict];
}

/**
 * Palauttaa { products, info }. products: [[avain, viivakoodi, nimi, hinta], ...]
 * Yhdellä tuotteella voi olla useita viivakoodeja (vk1, vk2 ...): jokainen saa oman rivin
 * samalla nimellä ja hinnalla.
 */
export function loadProductsFromText(text, { source = "csv", encoding = "utf-8", env = process.env } = {}) {
  const delimiter = detectDelimiter(text);
  const rows = parseCsv(text, delimiter).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) throw new Error("Tiedostossa ei ole tuoterivejä");

  const headerIdx = findHeaderRow(rows);
  const headers = rows[headerIdx];
  const dataRows = rows.slice(headerIdx + 1);

  const [barCols, strictCols] = pickBarcodeColumns(headers, dataRows, env.COL_BARCODE);
  const cName = pickColumn(headers, env.COL_NAME, NAME_HINTS);
  const cPrice = pickPriceColumn(headers, env.COL_PRICE);

  const missing = [
    ["viivakoodi", barCols.length ? barCols : null],
    ["tuotenimi", cName],
    ["myyntihinta", cPrice],
  ].filter(([, c]) => c === null).map(([n]) => n);
  if (missing.length) {
    throw new Error(`Sarakkeita ei tunnistettu: ${missing.join(", ")}. Tiedoston sarakeotsikot: ${headers.join(" | ")}`);
  }

  const products = new Map();
  const reasons = new Map();
  const colCounts = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let skipped = 0;
  let rowsLoaded = 0;
  let conflicts = 0;
  let namesFixed = 0;

  for (const row of dataRows) {
    if (Math.max(cName, cPrice) >= row.length) {
      skipped++;
      bump(reasons, "lyhyt_rivi");
      continue;
    }
    const barcodes = [];
    for (const c of barCols) {
      if (c < row.length) {
        const b = cleanBarcode(row[c]);
        if (b && (!strictCols.has(c) || b.length >= 8)) barcodes.push([c, b]);
      }
    }
    const rawName = row[cName].trim();
    const name = fixDosUmlauts(rawName);
    const price = parsePrice(row[cPrice]);
    if (!barcodes.length) {
      const nonempty = barCols.filter((c) => c < row.length && row[c].trim()).map((c) => row[c]);
      bump(reasons, "viivakoodi_" + (nonempty.length ? barcodeProblem(nonempty[0]) : "tyhja"));
    } else if (!name) {
      bump(reasons, "nimi_tyhja");
    } else if (price === null) {
      bump(reasons, "hinta_virheellinen_tai_tyhja");
    }
    if (!barcodes.length || !name || price === null) {
      skipped++;
      continue;
    }
    rowsLoaded++;
    if (name !== rawName) namesFixed++;
    for (const [c, b] of barcodes) {
      const key = barcodeKey(b);
      const existing = products.get(key);
      if (existing && existing[2] !== name) conflicts++; // sama viivakoodi eri tuotteilla: viimeinen voittaa
      products.set(key, [key, b, name, price]);
      bump(colCounts, headers[c]);
    }
  }

  const list = [...products.values()];
  const topReasons = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const info = {
    version: VERSION,
    source,
    encoding,
    delimiter: delimiter === "\t" ? "tab" : delimiter,
    columns_used: {
      barcode: barCols.map((c) => headers[c]),
      name: headers[cName],
      price: headers[cPrice],
    },
    rows_total: dataRows.length,
    rows_loaded: rowsLoaded, // tuotteita (rivejä) jotka hyväksyttiin
    loaded: list.length, // viivakoodeja yhteensä (yhdellä tuotteella voi olla useita)
    barcodes_per_column: Object.fromEntries(colCounts),
    barcode_conflicts: conflicts,
    names_fixed: namesFixed, // rivejä, joiden nimestä korjattiin vääristyneet ääkköset
    skipped,
    // Miksi rivejä hylättiin (yleisimmät syyt). Sisältää vain syyn tyypin, ei tuotetietoja.
    skip_reasons: Object.fromEntries(topReasons),
    // Järkevyystarkistus: jos suurin hinta on outo (esim. 5000 €), hintasarake on todennäköisesti väärä.
    max_price: list.length ? Math.max(...list.map((p) => p[3])) : null,
    zero_price_count: list.filter((p) => p[3] === 0).length,
  };
  return { products: list, info };
}

export function loadProducts(path, env = process.env) {
  const [text, encoding] = decodeText(readFileSync(path));
  return loadProductsFromText(text, { source: basename(path), encoding, env });
}
