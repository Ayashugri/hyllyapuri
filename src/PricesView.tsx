import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchStatus,
  formatPrice,
  NeedsConfirmation,
  restorePrices,
  uploadPrices,
  type DataStatus,
  type UploadSummary,
} from "./api";
import { CheckIcon, UploadIcon } from "./icons";

interface Props {
  token: string;
  onExpired: () => void;
  /** Hinnat vaihtuivat: tyhjennä sovelluksen muistissa olevat hinnat ja päivitä alareunan tieto. */
  onUpdated: (status: DataStatus) => void;
}

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("fi-FI", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });

const n = (value: number) => value.toLocaleString("fi-FI");

/** Esihenkilön näkymä: kassajärjestelmän hintaviennin lataus sovellukseen. */
export function PricesView({ token, onExpired, onUpdated }: Props) {
  const [status, setStatus] = useState<DataStatus | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<UploadSummary | null>(null);
  const [done, setDone] = useState<UploadSummary | null>(null);
  const [restored, setRestored] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const reloadStatus = async () => {
    const next = await fetchStatus(token);
    setStatus(next);
    return next;
  };

  useEffect(() => {
    reloadStatus().catch((err) => {
      if (err instanceof ApiError && err.status === 401) onExpired();
      else setError((err as Error).message);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleError = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onExpired();
    setError((err as Error).message);
  };

  const upload = async (confirmed: boolean) => {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setRestored(false);
    try {
      const summary = await uploadPrices(token, file, confirmed);
      setConfirm(null);
      setDone(summary);
      setFile(null);
      if (input.current) input.current.value = "";
      onUpdated(await reloadStatus());
    } catch (err) {
      if (err instanceof NeedsConfirmation) setConfirm(err.summary);
      else handleError(err);
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await restorePrices(token);
      setRestored(true);
      onUpdated(await reloadStatus());
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2 className="section-title">Hinnat</h2>

      {status && (
        <div className="price-status">
          <p>
            <strong>{n(status.loaded)}</strong> viivakoodia käytössä
          </p>
          <p className="reporter">
            Päivitetty {formatTime(status.builtAt)}
            {status.updatedBy ? ` · ladannut ${status.updatedBy}` : " · GitHubin tiedostosta"}
          </p>
          {Boolean(status.manualChanges) && (
            <p className="reporter">
              Lisäksi {n(status.manualChanges!)} {status.manualChanges === 1 ? "hinta" : "hintaa"} päivitetty
              hintaeroilmoituksista. Seuraava tiedosto korvaa ne.
            </p>
          )}
        </div>
      )}

      <form
        className="user-form"
        onSubmit={(event) => {
          event.preventDefault();
          void upload(false);
        }}
      >
        <h2 className="section-title">Päivitä hinnat</h2>
        <p className="result-note upload-help">
          Vie tuotteet kassajärjestelmästä CSV-tiedostoksi ja valitse tiedosto tästä. Uudet hinnat ovat käytössä kaikilla
          puhelimilla noin minuutin kuluessa. Tiedostosta luetaan vain viivakoodi, nimi ja myyntihinta.
        </p>
        <label className="file-pick">
          <UploadIcon />
          <span>{file ? file.name : "Valitse tiedosto"}</span>
          <input
            ref={input}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(null);
              setConfirm(null);
              setDone(null);
            }}
          />
        </label>
        {error && (
          <p className="message message-error" role="alert">
            {error}
          </p>
        )}
        {!confirm && (
          <button type="submit" className="button button-primary" disabled={!file || busy}>
            {busy ? "Ladataan…" : "Lataa ja ota käyttöön"}
          </button>
        )}
      </form>

      {confirm && (
        <div className="confirm-box" role="alertdialog" aria-label="Vahvista hintojen päivitys">
          <p>
            Uudessa tiedostossa on vain <strong>{n(confirm.loaded)}</strong> viivakoodia, kun nyt käytössä on{" "}
            <strong>{n(confirm.previous)}</strong>. Onko tiedosto varmasti oikea ja kokonainen?
          </p>
          <div className="button-row">
            <button className="button button-quiet" onClick={() => setConfirm(null)} disabled={busy}>
              Peruuta
            </button>
            <button className="button button-danger" onClick={() => upload(true)} disabled={busy}>
              {busy ? "Ladataan…" : "Ota silti käyttöön"}
            </button>
          </div>
        </div>
      )}

      {done && (
        <div className="pin-reveal" role="status">
          <p className="confirmation upload-done">
            <CheckIcon />
            Hinnat päivitetty
          </p>
          <ul className="upload-summary">
            <li>
              <strong>{n(done.loaded)}</strong> viivakoodia käytössä
            </li>
            <li>
              <strong>{n(done.priceChanges)}</strong> hintaa muuttui
            </li>
            <li>
              <strong>{n(done.added)}</strong> uutta, <strong>{n(done.removed)}</strong> poistui
            </li>
            {(done.manualDiffers?.length ?? 0) > 0 && (
              <li className="manual-differs">
                Käsin päivitetyistä hinnoista tai lisätyistä tuotteista {done.manualDiffers!.length} poikkesi
                tiedostosta, ja tiedoston tiedot otettiin käyttöön. Tarkista kassalta:
                <ul>
                  {done.manualDiffers!.map((d) => (
                    <li key={d.name}>
                      {d.name}: sovelluksessa oli {formatPrice(d.manual)},{" "}
                      {d.file === null ? "tiedostossa tuotetta ei ole" : `tiedostossa ${formatPrice(d.file)}`}
                    </li>
                  ))}
                </ul>
              </li>
            )}
            {done.skipped > 0 && (
              <li className="reporter">{n(done.skipped)} riviä ohitettiin (puuttuva viivakoodi, nimi tai hinta)</li>
            )}
          </ul>
        </div>
      )}

      {restored && (
        <p className="confirmation" role="status">
          <CheckIcon />
          Edellinen hintalista palautettu
        </p>
      )}

      {status?.hasPrevious && !confirm && (
        <button className="link-button link-button-center" onClick={restore} disabled={busy}>
          Palauta edellinen hintalista
        </button>
      )}
    </>
  );
}
