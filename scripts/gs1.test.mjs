import assert from "node:assert/strict";
import { test } from "node:test";
import { parseScan } from "../src/gs1.ts";

const GS = "\u001d";

test("tavallinen EAN-viivakoodi palautetaan sellaisenaan", () => {
  assert.deepEqual(parseScan("6400000000026"), { code: "6400000000026" });
  assert.deepEqual(parseScan("12345678"), { code: "12345678" });
});

test("GS1-koodista luetaan tuotenumero ja viimeinen käyttöpäivä", () => {
  assert.deepEqual(parseScan("]d2010640000000002617261018"), { code: "06400000000026", expiresOn: "2026-10-18" });
  // erä (10) on vaihtuvanmittainen ja päättyy GS-merkkiin ennen päiväystä
  assert.deepEqual(parseScan(`0106400000000026` + `10ABC123${GS}` + `17261031`), {
    code: "06400000000026",
    expiresOn: "2026-10-31",
  });
});

test("parasta ennen (15) käytetään, jos viimeistä käyttöpäivää (17) ei ole", () => {
  assert.deepEqual(parseScan("010640000000002615270300"), { code: "06400000000026", expiresOn: "2027-03-31" });
});

test("virheellinen päiväys jätetään pois", () => {
  assert.deepEqual(parseScan("010640000000002617261340"), { code: "06400000000026" });
});

test("luettava muoto suluilla", () => {
  assert.deepEqual(parseScan("(01)06400000000026(10)ABC(17)261018"), { code: "06400000000026", expiresOn: "2026-10-18" });
  assert.deepEqual(parseScan("(01)06400000000026"), { code: "06400000000026" });
});
