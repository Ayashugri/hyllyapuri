// Julkinen kokeiluversio. Päätetään käännösvaiheessa (DEMO_MODE=1, ks. netlify.toml), koska
// netlify.toml-tiedoston muuttujat eivät näy funktiolle ajon aikana.
// Demossa PIN-koodi on julkinen 1234 (ellei STAFF_PIN ole asetettu), vierailijoiden tiedot
// tallentuvat päiväkohtaisiin varastoihin (eli nollautuvat joka päivä) eikä omia kuvia voi lisätä.
// @ts-ignore generoitu tiedosto, ei tyyppejä
import generated from "./generated/products.js";

export const isDemo = () => (generated as { demo?: boolean }).demo === true;

/** Netlify Blobs -varaston nimi. Demossa uusi tyhjä varasto joka päivä (tuotekuvien välimuistia lukuun ottamatta). */
export function storeName(name: string): string {
  if (!isDemo()) return name;
  if (name === "kuvat") return "demo-kuvat";
  return `demo-${new Date().toISOString().slice(0, 10)}-${name}`;
}
