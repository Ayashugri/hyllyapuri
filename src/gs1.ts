// GS1-koodit (2D DataMatrix, GS1-128) voivat sisältää tuotenumeron lisäksi päiväyksen.
// Tavallinen EAN-viivakoodi ei sisällä päiväystä, joten silloin päiväys syötetään käsin.
//
// Rakenne: sovellustunnus (AI) + arvo, esim. "01" + 14-numeroinen GTIN, "17" + VVKKPP.
// Vaihtuvanmittaiset kentät päättyvät GS-merkkiin (ASCII 29).

export interface ScanResult {
  /** Tuotenumero hakua varten (tavallinen viivakoodi sellaisenaan, GS1-koodista GTIN). */
  code: string;
  /** Viimeinen käyttöpäivä tai parasta ennen -päivä muodossa VVVV-KK-PP, jos koodissa oli sellainen. */
  expiresOn?: string;
}

const GS = "\u001d";
// Kiinteän mittaiset sovellustunnukset, joita tarvitaan koodin lukemiseen loppuun asti.
const FIXED_LENGTH: Record<string, number> = { "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6 };

/** Muuntaa GS1-päiväyksen VVKKPP muotoon VVVV-KK-PP. Päivä 00 tarkoittaa kuukauden viimeistä päivää. */
function gs1Date(value: string): string | undefined {
  if (!/^\d{6}$/.test(value)) return undefined;
  const yy = Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  let day = Number(value.slice(4, 6));
  if (month < 1 || month > 12) return undefined;
  const year = 2000 + yy; // GS1:n sääntö kattaa 1951-2050; tähän käyttöön 2000-luku riittää
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day === 0) day = lastDay;
  if (day > lastDay) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseScan(raw: string): ScanResult {
  // Symbologiatunniste (esim. "]d2" DataMatrix, "]C1" GS1-128, "]Q3" QR) poistetaan.
  let data = raw.replace(/^\][A-Za-z]\d/, "");
  if (data.startsWith(GS)) data = data.slice(1);

  const fields: Record<string, string> = {};

  // Luettava muoto "(01)06400000000026(17)261018": kentät on valmiiksi eroteltu suluilla.
  if (data.startsWith("(01)")) {
    for (const [, ai, value] of data.matchAll(/\((\d{2,4})\)([^(]*)/g)) fields[ai] = value;
    const expiresOn = gs1Date(fields["17"] ?? "") ?? gs1Date(fields["15"] ?? "");
    return /^\d{14}$/.test(fields["01"] ?? "") ? { code: fields["01"], ...(expiresOn ? { expiresOn } : {}) } : { code: raw };
  }

  // Tavallinen viivakoodi: pelkkiä numeroita eikä GS1-rakennetta.
  if (!/^01\d{14}/.test(data)) return { code: raw };

  let i = 0;
  while (i < data.length) {
    const ai = data.slice(i, i + 2);
    const fixed = FIXED_LENGTH[ai];
    if (fixed !== undefined) {
      fields[ai] = data.slice(i + 2, i + 2 + fixed);
      i += 2 + fixed;
    } else {
      // Tuntematon tai vaihtuvanmittainen kenttä: luetaan GS-merkkiin asti. Muita kenttiä ei tarvita.
      const end = data.indexOf(GS, i);
      if (end === -1) break;
      i = end;
    }
    if (data[i] === GS) i++;
  }

  const expiresOn = gs1Date(fields["17"] ?? "") ?? gs1Date(fields["15"] ?? "");
  return { code: fields["01"] ?? raw, ...(expiresOn ? { expiresOn } : {}) };
}
