import { useState } from "react";
import type { OrderItem } from "./api";
import { dateStamp, shareOrDownload, toCsv } from "./exportFile";
import { TrashIcon } from "./icons";
import { Stepper } from "./Stepper";

interface Props {
  items: OrderItem[];
  loaded: boolean;
  error: string | null;
  onQuantity: (barcode: string, quantity: number) => void;
  onRemove: (barcode: string) => void;
  onClear: () => Promise<void>;
}

export function OrderView({ items, loaded, error, onQuantity, onRemove, onClear }: Props) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const units = items.reduce((sum, item) => sum + item.quantity, 0);

  const exportCsv = async () => {
    const csv = toCsv(
      ["Viivakoodi", "Tuote", "Määrä", "Viimeksi muokannut"],
      items.map((item) => [item.barcode, item.name, item.quantity, item.updatedBy]),
    );
    const outcome = await shareOrDownload(`tilaus-${dateStamp()}.csv`, csv, "Tilauslista");
    setNotice(outcome === "downloaded" ? "Tiedosto ladattu laitteelle." : null);
  };

  const emailHref = () => {
    const lines = items.map((item) => `${item.quantity} kpl  ${item.name}  (${item.barcode})`);
    const body = [`Tilauslista ${new Date().toLocaleDateString("fi-FI")}`, "", ...lines].join("\n");
    return `mailto:?subject=${encodeURIComponent("Tilauslista")}&body=${encodeURIComponent(body)}`;
  };

  if (!loaded && !error) {
    return (
      <ul className="product-list" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="skeleton skeleton-row" />
        ))}
      </ul>
    );
  }

  if (items.length === 0) {
    return (
      <>
        {error && <p className="empty empty-error">{error}</p>}
        <p className="empty">
          Yhteinen tilauslista on tyhjä. Lue tuotteen viivakoodi tai hae tuote, valitse määrä ja paina ”Tilaukseen”.
        </p>
      </>
    );
  }

  return (
    <>
      <p className="summary">
        Yhteinen lista · {items.length} {items.length === 1 ? "tuote" : "tuotetta"} · yhteensä {units} kpl
      </p>
      {error && (
        <p className="banner" role="alert">
          {error}
        </p>
      )}

      <ul className="product-list">
        {items.map((item) => (
          <li key={item.barcode} className="order-item">
            <span className="product-text">
              <span className="product-name">{item.name}</span>
              <span className="barcode">{item.barcode}</span>
              <span className="reporter">Viimeksi: {item.updatedBy}</span>
            </span>
            <div className="order-item-controls">
              <Stepper
                value={item.quantity}
                onChange={(quantity) => onQuantity(item.barcode, quantity)}
                label={`Määrä: ${item.name}`}
              />
              <button
                className="icon-button icon-button-small"
                onClick={() => onRemove(item.barcode)}
                aria-label={`Poista ${item.name}`}
              >
                <TrashIcon />
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="button-row">
        <button className="button button-primary" onClick={exportCsv}>
          Jaa tai lataa CSV
        </button>
        <a className="button button-secondary" href={emailHref()}>
          Sähköposti
        </a>
      </div>
      {notice && (
        <p className="message" role="status">
          {notice}
        </p>
      )}

      {confirmClear ? (
          <div className="confirm-box" role="alertdialog" aria-label="Tyhjennä tilauslista">
            <p>Tyhjennetäänkö koko tilauslista kaikilta puhelimilta?</p>
            <div className="button-row">
              <button className="button button-quiet" onClick={() => setConfirmClear(false)} disabled={clearing}>
                Peruuta
              </button>
              <button
                className="button button-danger"
                disabled={clearing}
                onClick={async () => {
                  setClearing(true);
                  await onClear();
                  setClearing(false);
                  setConfirmClear(false);
                }}
              >
                {clearing ? "Tyhjennetään…" : "Tyhjennä"}
              </button>
            </div>
          </div>
        ) : (
          <button className="link-button link-button-center" onClick={() => setConfirmClear(true)}>
            Tyhjennä lista
          </button>
        )}
    </>
  );
}
