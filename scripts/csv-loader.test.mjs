import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  barcodeKey,
  cleanBarcode,
  decodeText,
  detectDelimiter,
  fixDosUmlauts,
  loadProducts,
  loadProductsFromText,
  parseCsv,
  parsePrice,
} from "./csv-loader.mjs";

const fixture = fileURLToPath(new URL("./fixtures/esimerkki.csv", import.meta.url));

test("parsePrice ymmärtää desimaalipilkun, tuhaterottimet ja euromerkin", () => {
  assert.equal(parsePrice("1,29"), 1.29);
  assert.equal(parsePrice("1 234,50 €"), 1234.5);
  assert.equal(parsePrice("1.234,50"), 1234.5);
  assert.equal(parsePrice("1,234.50"), 1234.5);
  assert.equal(parsePrice("0"), 0);
  assert.equal(parsePrice(""), null);
  assert.equal(parsePrice("-1"), null);
  assert.equal(parsePrice("abc"), null);
});

test("cleanBarcode ja barcodeKey", () => {
  assert.equal(cleanBarcode("6414893386488.0"), "6414893386488");
  assert.equal(cleanBarcode("6,41E+12"), null);
  assert.equal(cleanBarcode("12345"), null);
  assert.equal(cleanBarcode("123456789012345"), null);
  assert.equal(barcodeKey("0012345678905"), "12345678905");
  assert.equal(barcodeKey("012345678905"), barcodeKey("0012345678905"));
});

test("parseCsv käsittelee lainausmerkit ja rivinvaihdot kentän sisällä", () => {
  assert.deepEqual(parseCsv('a;"b ""c""";d\r\n"x\ny";z;\n', ";"), [
    ["a", 'b "c"', "d"],
    ["x\ny", "z", ""],
  ]);
  assert.equal(detectDelimiter("a,b,c\n1,2,3"), ",");
  assert.equal(detectDelimiter("a;b;c\n1,5;2;3"), ";");
});

test("loadProducts poimii vain viivakoodin, nimen ja myyntihinnan", () => {
  const { products, info } = loadProducts(fixture, {});
  const byKey = new Map(products.map((p) => [p[0], p]));

  assert.equal(info.delimiter, ";");
  assert.deepEqual(info.columns_used, { barcode: ["vk1", "vk2"], name: "nimi", price: "myyntihinta" });

  // vk1-viivakoodi luetaan, ostohintaa ei koskaan
  assert.deepEqual(byKey.get("6400000000024"), ["6400000000024", "6400000000024", 'TESTI KAHVI "TUMMA" 500 G', 5.95]);
  // 'numero'-sarake ei ole mukana, koska siinä on alle 20 viivakoodin näköistä arvoa
  assert.equal(byKey.has("6400000000031"), false);
  assert.equal(info.rows_loaded, 1);
  assert.ok(!JSON.stringify(products).includes("3,10"));
});

test("loadProducts: COL_BARCODE-ohitus, ristiriidat ja hylkäyssyyt", () => {
  const { products, info } = loadProducts(fixture, { COL_BARCODE: "numero,vk1" });
  const byKey = new Map(products.map((p) => [p[0], p]));

  assert.equal(byKey.get("6400000000031")[3], 1234.5);
  assert.equal(byKey.get("6400000000079")[2], "TESTI\nKAKSI RIVIÄ");
  assert.equal(byKey.get("6400000000079")[3], 3.5);
  // etunolla poistuu avaimesta, alkuperäinen viivakoodi säilyy
  assert.deepEqual(byKey.get("6400000000062"), ["6400000000062", "06400000000062", "TESTI NOLLAHINTA", 0]);
  // sama viivakoodi kahdella rivillä: viimeinen voittaa
  assert.equal(byKey.get("6400000000017")[2], "TESTI KAHVI UUSI");
  assert.equal(info.barcode_conflicts, 1);
  assert.equal(info.zero_price_count, 1);
  assert.equal(info.skip_reasons.viivakoodi_pituus_2, 1);
  assert.equal(info.skip_reasons.nimi_tyhja, 1);
  assert.equal(info.skip_reasons.hinta_virheellinen_tai_tyhja, 1);
});

test("fixDosUmlauts palauttaa DOS-merkistön vääristämät ääkköset", () => {
  assert.equal(fixDosUmlauts("TESTI SŽILYKE HEDELMŽ"), "TESTI SÄILYKE HEDELMÄ");
  assert.equal(fixDosUmlauts("TESTI J™GURTTI ™LJY"), "TESTI JÖGURTTI ÖLJY");
  assert.equal(fixDosUmlauts("Testi j„„tel” p”yt„"), "Testi jäätelö pöytä");
  // oikein kirjoitetut nimet ja oikeat erikoismerkit säilyvät
  assert.equal(fixDosUmlauts("TESTI SÄILYKE 400 G"), "TESTI SÄILYKE 400 G");
  assert.equal(fixDosUmlauts("TESTI MERKKI™ 500 G"), "TESTI MERKKI™ 500 G");
  assert.equal(fixDosUmlauts("TESTI PANNU 12” MUSTA"), "TESTI PANNU 12” MUSTA");
  assert.equal(fixDosUmlauts("TESTI „LAINAUS” 1 KPL"), "TESTI „LAINAUS” 1 KPL");
  assert.equal(fixDosUmlauts("TESTI ŽUBRÓWKA KOŠICE"), "TESTI ŽUBRÓWKA KOŠICE");
});

test("loadProducts korjaa nimet ja kertoo määrän", () => {
  const csv = "vk1;nimi;myyntihinta\n6400000000109;TESTI HEDELMŽ;1,00\n6400000000116;TESTI OMENA;2,00\n";
  const { products, info } = loadProductsFromText(csv, { env: {} });
  assert.deepEqual(products.map((p) => p[2]), ["TESTI HEDELMÄ", "TESTI OMENA"]);
  assert.equal(info.names_fixed, 1);
});

test("decodeText tunnistaa UTF-8:n ja Windows-1252:n", () => {
  const utf8 = new TextEncoder().encode("\uFEFFRUISLEIPÄ;2,49");
  assert.deepEqual(decodeText(utf8), ["RUISLEIPÄ;2,49", "utf-8-sig"]);
  // Windows-1252: Ä = 0xC4, € = 0x80, Ž = 0x8E
  const cp1252 = new Uint8Array([0x52, 0xc4, 0x3b, 0x80, 0x3b, 0x8e]);
  assert.deepEqual(decodeText(cp1252), ["RÄ;€;Ž", "cp1252"]);
});
