// Tyypit JavaScript-tiedostolle csv-loader.mjs, jota käytetään myös palvelimella (hintojen lataus).

export type ProductRow = [key: string, barcode: string, name: string, price: number];

export interface LoadResult {
  products: ProductRow[];
  info: Record<string, unknown>;
}

export const VERSION: string;
export function decodeText(bytes: Uint8Array): [text: string, encoding: string];
export function loadProductsFromText(
  text: string,
  options?: { source?: string; encoding?: string; env?: Record<string, string | undefined> },
): LoadResult;
export function loadProducts(path: string, env?: Record<string, string | undefined>): LoadResult;
export function barcodeKey(barcode: string): string;
