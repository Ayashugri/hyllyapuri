import { useEffect, useState } from "react";
import { ApiError, type ExpiryEntry } from "./api";
import { daysUntil, describeDays, formatDate } from "./dates";
import { countUrgent, URGENT_DAYS } from "./expiry";
import { dateStamp, shareOrDownload, toCsv } from "./exportFile";
import { CheckIcon } from "./icons";

interface Props {
  entries: ExpiryEntry[];
  loaded: boolean;
  error: string | null;
  onRefresh: () => void;
  onHandle: (id: string) => Promise<void>;
  onExpired: () => void;
}

const GROUPS = [
  { key: "expired", title: "Vanhentuneet", match: (days: number) => days < 0 },
  { key: "today", title: "Tänään", match: (days: number) => days === 0 },
  { key: "soon", title: `Seuraavat ${URGENT_DAYS} päivää`, match: (days: number) => days > 0 && days <= URGENT_DAYS },
  { key: "week", title: "Tällä viikolla", match: (days: number) => days > URGENT_DAYS && days <= 7 },
  { key: "later", title: "Myöhemmin", match: (days: number) => days > 7 },
] as const;

export function ExpiryView({ entries, loaded, error, onRefresh, onHandle, onExpired }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const urgent = countUrgent(entries);

  // Välilehteä avattaessa haetaan tuorein lista (muiden puhelimien kirjaukset).
  useEffect(() => {
    onRefresh();
  }, [onRefresh]);

  if (!loaded && !error) {
    return (
      <ul className="product-list" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="skeleton skeleton-row" />
        ))}
      </ul>
    );
  }

  if (!loaded && error) return <p className="empty empty-error">{error}</p>;

  const handle = async (entry: ExpiryEntry) => {
    setBusyId(entry.id);
    setNotice(null);
    try {
      await onHandle(entry.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onExpired();
      setNotice((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const exportCsv = async () => {
    const csv = toCsv(
      ["Viimeinen päivä", "Päiviä jäljellä", "Viivakoodi", "Tuote", "Määrä", "Lisätieto", "Kirjannut"],
      entries.map((e) => [formatDate(e.expiresOn), daysUntil(e.expiresOn), e.barcode, e.name, e.quantity, e.note, e.addedBy]),
    );
    const outcome = await shareOrDownload(`paivaykset-${dateStamp()}.csv`, csv, "Päiväykset");
    setNotice(outcome === "downloaded" ? "Tiedosto ladattu laitteelle." : null);
  };

  if (entries.length === 0) {
    return (
      <p className="empty">
        Ei seurattavia päiväyksiä. Lue tuotteen viivakoodi ja paina hintakortissa ”Lisää päiväys”.
      </p>
    );
  }

  return (
    <>
      <p className="summary">
        {entries.length} {entries.length === 1 ? "seurattava erä" : "seurattavaa erää"}
        {urgent > 0 && ` · ${urgent} vaatii toimia`}
      </p>

      {GROUPS.map((group) => {
        const items = entries.filter((entry) => group.match(daysUntil(entry.expiresOn)));
        if (items.length === 0) return null;
        return (
          <section key={group.key} className={`expiry-group expiry-${group.key}`}>
            <h2 className="section-title">
              {group.title} <span className="group-count">{items.length}</span>
            </h2>
            <ul className="product-list">
              {items.map((entry) => {
                const days = daysUntil(entry.expiresOn);
                return (
                  <li key={entry.id} className="report-item">
                    <span className="product-name">{entry.name}</span>
                    <span className="barcode">{entry.barcode}</span>
                    <div className="expiry-line">
                      <span className="expiry-date">{formatDate(entry.expiresOn)}</span>
                      <span className="expiry-days">{describeDays(days)}</span>
                    </div>
                    <span className="reporter">
                      {entry.quantity} kpl · kirjannut {entry.addedBy}
                    </span>
                    {entry.note && <p className="report-note">{entry.note}</p>}
                    <button
                      className="button button-secondary"
                      onClick={() => handle(entry)}
                      disabled={busyId === entry.id}
                    >
                      <CheckIcon />
                      {busyId === entry.id ? "Tallennetaan…" : "Käsitelty (poistettu tai alennettu)"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      <button className="button button-primary" onClick={exportCsv}>
        Jaa tai lataa CSV
      </button>
      {notice && (
        <p className="message" role="status">
          {notice}
        </p>
      )}
    </>
  );
}
