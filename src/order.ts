import { useCallback, useEffect, useRef, useState } from "react";
import {
  addOrderItem,
  ApiError,
  clearOrderList,
  fetchOrder,
  removeOrderItem,
  setOrderItemQuantity,
  type OrderItem,
  type Product,
} from "./api";

export const MAX_QUANTITY = 9999;

// Ennen yhteistä listaa tilaus tallennettiin puhelimeen. Vanha lista siirretään kerran palvelimelle.
const LEGACY_KEY = "hyllyapuri.tilauslista";
// Lista päivittyy muiden puhelimien muutoksilla, kun Tilaus-välilehti on auki.
const POLL_MS = 15_000;
// Plus- ja miinuspainallukset kootaan yhdeksi tallennukseksi.
const SAVE_DELAY_MS = 500;

const clamp = (quantity: number) => Math.min(MAX_QUANTITY, Math.max(1, Math.round(quantity) || 1));

async function migrateLegacyList(token: string) {
  let items: { barcode?: unknown; quantity?: unknown }[];
  try {
    items = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? "[]");
  } catch {
    return;
  }
  if (!Array.isArray(items) || items.length === 0) return;
  for (const item of items) {
    if (typeof item.barcode !== "string" || typeof item.quantity !== "number") continue;
    try {
      await addOrderItem(token, item.barcode, clamp(item.quantity));
    } catch (err) {
      // Tuote on voinut poistua valikoimasta: se ohitetaan. Muu virhe: yritetään seuraavalla kerralla.
      if (!(err instanceof ApiError) || err.status !== 400) return;
    }
  }
  localStorage.removeItem(LEGACY_KEY);
}

/**
 * Yhteinen tilauslista palvelimella. `watching` kertoo, onko lista näkyvissä:
 * silloin se haetaan säännöllisesti uudelleen.
 */
export function useOrderList(token: string, watching: boolean) {
  const [items, setItems] = useState<OrderItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Tallennusta odottavat määrämuutokset: viivakoodi -> ajastin
  const pending = useRef(new Map<string, number>());

  const refresh = useCallback(async () => {
    try {
      const fresh = await fetchOrder(token);
      // Kesken olevaa määrämuutosta ei ylikirjoiteta palvelimen vanhalla arvolla.
      setItems((current) =>
        fresh.map((item) => (pending.current.has(item.barcode) ? (current.find((c) => c.barcode === item.barcode) ?? item) : item)),
      );
      setLoaded(true);
      setError(null);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) setError((err as Error).message);
    }
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    void migrateLegacyList(token).finally(() => !cancelled && refresh());
    return () => {
      cancelled = true;
    };
  }, [token, refresh]);

  useEffect(() => {
    if (!watching) return;
    void refresh();
    const timer = window.setInterval(() => !document.hidden && refresh(), POLL_MS);
    const onVisible = () => !document.hidden && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [watching, refresh]);

  useEffect(() => {
    const timers = pending.current;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);

  /** Lisää tuotetta listaan. Heittää virheen, jos tallennus epäonnistuu. */
  const add = useCallback(
    async (product: Product, quantity: number) => {
      const saved = await addOrderItem(token, product.barcode, quantity);
      setItems((list) =>
        list.some((item) => item.barcode === saved.barcode)
          ? list.map((item) => (item.barcode === saved.barcode ? saved : item))
          : [...list, saved],
      );
      return saved;
    },
    [token],
  );

  const setQuantity = useCallback(
    (barcode: string, quantity: number) => {
      const value = clamp(quantity);
      setItems((list) => list.map((item) => (item.barcode === barcode ? { ...item, quantity: value } : item)));
      window.clearTimeout(pending.current.get(barcode));
      pending.current.set(
        barcode,
        window.setTimeout(async () => {
          pending.current.delete(barcode);
          try {
            const saved = await setOrderItemQuantity(token, barcode, value);
            if (!pending.current.has(barcode)) {
              setItems((list) => list.map((item) => (item.barcode === barcode ? saved : item)));
            }
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 401)) setError((err as Error).message);
            void refresh();
          }
        }, SAVE_DELAY_MS),
      );
    },
    [token, refresh],
  );

  const remove = useCallback(
    async (barcode: string) => {
      window.clearTimeout(pending.current.get(barcode));
      pending.current.delete(barcode);
      const before = items;
      setItems((list) => list.filter((item) => item.barcode !== barcode));
      try {
        await removeOrderItem(token, barcode);
      } catch (err) {
        setItems(before);
        if (!(err instanceof ApiError && err.status === 401)) setError((err as Error).message);
      }
    },
    [token, items],
  );

  const clear = useCallback(async () => {
    try {
      await clearOrderList(token);
      setItems([]);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) setError((err as Error).message);
    }
  }, [token]);

  return { items, loaded, error, add, setQuantity, remove, clear, refresh };
}
