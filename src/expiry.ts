import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, fetchExpiryEntries, markExpiryHandled, type ExpiryEntry } from "./api";
import { daysUntil } from "./dates";

/**
 * Päiväysseuranta on toistaiseksi vain esihenkilön käytössä (testivaihe). Kun se avataan
 * kaikille, vaihda tämä ja palvelimen EXPIRY_FOR_STAFF (server/api.ts) arvoon true.
 */
export const EXPIRY_FOR_STAFF = false;

/** Näin monen päivän sisällä vanhenevat näytetään kiireellisinä ja lasketaan välilehden merkkiin. */
export const URGENT_DAYS = 2;

// Lista haetaan uudelleen, kun tuote luetaan ja edellisestä hausta on kulunut tätä kauemmin,
// jotta muiden puhelimien kirjaukset näkyvät hintakortissa.
const STALE_MS = 30_000;

export const countUrgent = (entries: ExpiryEntry[]) =>
  entries.filter((entry) => daysUntil(entry.expiresOn) <= URGENT_DAYS).length;

/** Vertailuavain: EAN-13, GTIN-14 ja etunollilliset muodot täsmäävät keskenään. */
const barcodeKey = (barcode: string) => barcode.replace(/\D/g, "").replace(/^0+/, "");

/** Tuotteen avoimet päiväyserät, aikaisin vanheneva ensin. */
export const entriesFor = (entries: ExpiryEntry[], barcode: string) =>
  entries.filter((entry) => barcodeKey(entry.barcode) === barcodeKey(barcode));

/** Kaikki avoimet päiväyskirjaukset. Jaetaan hintakortin ja Päiväys-välilehden kesken. */
export function useExpiryEntries(token: string, enabled: boolean) {
  const [entries, setEntries] = useState<ExpiryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchedAt = useRef(0);

  const refresh = useCallback(
    async (onlyIfStale = false) => {
      if (!enabled) return;
      if (onlyIfStale && Date.now() - fetchedAt.current < STALE_MS) return;
      fetchedAt.current = Date.now();
      try {
        setEntries(await fetchExpiryEntries(token));
        setLoaded(true);
        setError(null);
      } catch (err) {
        fetchedAt.current = 0;
        if (!(err instanceof ApiError && err.status === 401)) setError((err as Error).message);
      }
    },
    [token, enabled],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Merkitsee erän käsitellyksi. Heittää virheen, jos tallennus epäonnistuu. */
  const handle = useCallback(
    async (id: string) => {
      await markExpiryHandled(token, id);
      setEntries((list) => list.filter((entry) => entry.id !== id));
    },
    [token],
  );

  return { entries, loaded, error, refresh, handle };
}
