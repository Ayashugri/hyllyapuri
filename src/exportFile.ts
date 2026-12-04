// CSV-vienti Excelille: puolipiste-erotin, desimaalipilkku ja BOM, jotta ääkköset näkyvät oikein.

type Cell = string | number;

const escapeCell = (value: Cell) => {
  if (typeof value === "number") return String(value).replace(".", ",");
  // Kaavamerkillä alkava teksti saa eteen heittomerkin, ettei Excel suorita sitä kaavana.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const toCsv = (header: string[], rows: Cell[][]) =>
  "﻿" + [header, ...rows].map((row) => row.map(escapeCell).join(";")).join("\r\n") + "\r\n";

export const dateStamp = () => new Date().toLocaleDateString("sv-SE"); // vvvv-kk-pp

/**
 * Avaa puhelimen jakovalikon (sähköposti, WhatsApp, Tiedostot...) CSV-tiedosto liitteenä.
 * Jos selain ei tue tiedoston jakamista, tiedosto ladataan laitteelle.
 */
export async function shareOrDownload(filename: string, csv: string, title: string): Promise<"shared" | "downloaded" | "cancelled"> {
  const file = new File([csv], filename, { type: "text/csv" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return "shared";
    } catch (err) {
      if ((err as Error).name === "AbortError") return "cancelled";
      // jakaminen epäonnistui: ladataan tiedosto
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}
