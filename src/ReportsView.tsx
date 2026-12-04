import { useEffect, useState } from "react";
import { ApiError, fetchReports, formatPrice, markReportResolved, type Report } from "./api";
import { dateStamp, shareOrDownload, toCsv } from "./exportFile";
import { CheckIcon, TagIcon } from "./icons";

interface Props {
  token: string;
  /** Esihenkilö voi päivittää ilmoituksen hinnan sovellukseen. */
  isManager: boolean;
  onExpired: () => void;
  onCount: (open: number) => void;
  /** Hinta muuttui sovelluksessa: muistissa olevat hinnat pitää unohtaa. */
  onPriceChanged: () => void;
}

type State = { status: "loading" } | { status: "error"; message: string } | { status: "done"; reports: Report[] };

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("fi-FI", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

export function ReportsView({ token, isManager, onExpired, onCount, onPriceChanged }: Props) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleError = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onExpired();
    setNotice((err as Error).message);
  };

  useEffect(() => {
    let cancelled = false;
    fetchReports(token)
      .then((reports) => !cancelled && setState({ status: "done", reports }))
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) return onExpired();
        setState({ status: "error", message: (err as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [token, onExpired]);

  const open = state.status === "done" ? state.reports.filter((r) => !r.resolvedAt) : [];
  useEffect(() => {
    if (state.status === "done") onCount(open.length);
  }, [state.status, open.length, onCount]);

  if (state.status === "loading") {
    return (
      <ul className="product-list" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="skeleton skeleton-row" />
        ))}
      </ul>
    );
  }

  if (state.status === "error") return <p className="empty empty-error">{state.message}</p>;

  const resolve = async (report: Report, applyPrice = false) => {
    setBusyId(report.id);
    setNotice(null);
    try {
      const result = await markReportResolved(token, report.id, applyPrice);
      if (result.price) {
        onPriceChanged();
        setNotice(
          `${result.price.name}: hinta päivitetty sovellukseen ${formatPrice(result.price.from)} → ${formatPrice(result.price.to)}.`,
        );
      }
      if (result.added) {
        onPriceChanged();
        setNotice(`${result.added.name} (${formatPrice(result.added.price)}) lisätty sovellukseen.`);
      }
      const resolvedAt = new Date().toISOString();
      setState({
        status: "done",
        reports: state.reports.map((r) => (r.id === report.id ? { ...r, resolvedAt } : r)),
      });
    } catch (err) {
      handleError(err);
    } finally {
      setBusyId(null);
    }
  };

  const exportCsv = async () => {
    const csv = toCsv(
      ["Ilmoitettu", "Tyyppi", "Ilmoittaja", "Viivakoodi", "Tuote", "Kassan hinta", "Hyllyhinta", "Ero", "Lisätieto"],
      open.map((r) => [
        new Date(r.createdAt).toLocaleString("fi-FI"),
        r.kind === "new" ? "Uusi tuote" : "Hintaero",
        r.reportedBy ?? "",
        r.barcode,
        r.name,
        r.systemPrice,
        r.shelfPrice,
        Math.round((r.shelfPrice - r.systemPrice) * 100) / 100,
        r.note,
      ]),
    );
    const outcome = await shareOrDownload(`hintaerot-${dateStamp()}.csv`, csv, "Hintaerot");
    setNotice(outcome === "downloaded" ? "Tiedosto ladattu laitteelle." : null);
  };

  if (open.length === 0) {
    return (
      <p className="empty">
        Ei avoimia hintaeroilmoituksia. Ilmoitus tehdään tuotteen hintakortista painamalla ”Hyllyhinta on eri”.
      </p>
    );
  }

  return (
    <>
      <p className="summary">
        {open.length} {open.length === 1 ? "avoin ilmoitus" : "avointa ilmoitusta"}
      </p>

      <ul className="product-list">
        {open.map((report) => (
          <li key={report.id} className="report-item">
            {report.kind === "new" && <span className="kind-badge">Uusi tuote</span>}
            <span className="product-name">{report.name}</span>
            <span className="barcode">
              {report.barcode} · {formatTime(report.createdAt)}
            </span>
            {report.reportedBy && <span className="reporter">Ilmoittaja: {report.reportedBy}</span>}
            {report.kind === "new" ? (
              <div className="price-compare price-compare-single">
                <span>
                  <small>Hinta kassalla</small>
                  {formatPrice(report.shelfPrice)}
                </span>
              </div>
            ) : (
              <div className="price-compare">
                <span>
                  <small>Kassa</small>
                  {formatPrice(report.systemPrice)}
                </span>
                <span className="price-compare-shelf">
                  <small>Hylly</small>
                  {formatPrice(report.shelfPrice)}
                </span>
              </div>
            )}
            {report.note && <p className="report-note">{report.note}</p>}
            {isManager && report.kind === "new" ? (
              <div className="report-actions">
                <button
                  className="button button-primary"
                  onClick={() => resolve(report, true)}
                  disabled={busyId === report.id}
                >
                  <CheckIcon />
                  {busyId === report.id ? "Tallennetaan…" : "Lisätty kassalle – lisää sovellukseen"}
                </button>
                <button
                  className="button button-secondary"
                  onClick={() => resolve(report)}
                  disabled={busyId === report.id}
                >
                  Hylkää (ei lisätä)
                </button>
              </div>
            ) : isManager && report.shelfPrice !== report.systemPrice ? (
              <div className="report-actions">
                <button
                  className="button button-primary"
                  onClick={() => resolve(report, true)}
                  disabled={busyId === report.id}
                >
                  <CheckIcon />
                  {busyId === report.id
                    ? "Tallennetaan…"
                    : `Hinta muutettu kassalle – päivitä sovellukseen ${formatPrice(report.shelfPrice)}`}
                </button>
                <button
                  className="button button-secondary"
                  onClick={() => resolve(report)}
                  disabled={busyId === report.id}
                >
                  <TagIcon />
                  Hintalappu korjattu (hinta ei muutu)
                </button>
              </div>
            ) : (
              <button className="button button-secondary" onClick={() => resolve(report)} disabled={busyId === report.id}>
                <CheckIcon />
                {busyId === report.id ? "Tallennetaan…" : "Merkitse korjatuksi"}
              </button>
            )}
          </li>
        ))}
      </ul>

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
