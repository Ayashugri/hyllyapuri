import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  addExpiryEntry,
  addProductDirect,
  ApiError,
  formatPrice,
  parsePriceInput,
  sendNewProductReport,
  sendReport,
  type ExpiryEntry,
  type Product,
} from "./api";
import { addDays, daysUntil, describeDays, formatDate, todayIso } from "./dates";
import { entriesFor, URGENT_DAYS } from "./expiry";
import { CalendarIcon, CameraOffIcon, CheckIcon, CloseIcon, ListIcon, PlusIcon, TagIcon, TorchIcon } from "./icons";
import { Stepper } from "./Stepper";
import { ProductPhoto, ProductThumb } from "./productImage";
import { useScanner } from "./useScanner";

export type Lookup =
  | { status: "loading"; barcode: string }
  | { status: "found"; product: Product; expiresOn?: string }
  | { status: "notfound"; barcode: string }
  | { status: "error"; barcode: string; message: string };

interface Props {
  token: string;
  lookup: Lookup | null;
  recent: Product[];
  onCode: (code: string) => void;
  onPick: (product: Product) => void;
  onDismiss: () => void;
  onAddToOrder: (product: Product, quantity: number) => Promise<unknown>;
  onReported: () => void;
  /** Esihenkilö voi lisätä puuttuvan tuotteen suoraan; työntekijä ilmoittaa sen. */
  isManager: boolean;
  /** Esihenkilö lisäsi tuotteen: näytetään sen hintakortti. */
  onProductAdded: (product: Product) => void;
  /** Kaikki avoimet päiväyserät; kortti näyttää luetun tuotteen omat. */
  /** Näytetäänkö päiväystoiminnot (testivaiheessa vain esihenkilölle). */
  expiryEnabled: boolean;
  expiryEntries: ExpiryEntry[];
  onDated: () => void;
  onExpired: () => void;
}

export function ScanView({
  token,
  lookup,
  recent,
  onCode,
  onPick,
  onDismiss,
  onAddToOrder,
  onReported,
  isManager,
  onProductAdded,
  expiryEnabled,
  expiryEntries,
  onDated,
  onExpired,
}: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [cameraOn, setCameraOn] = useState(true);
  // Kun hintaerolomake on auki, uusi luettu koodi ei saa vaihtaa tuotetta kesken kirjoittamisen.
  const formOpen = useRef(false);
  const setFormOpen = useCallback((open: boolean) => {
    formOpen.current = open;
  }, []);
  const handleCode = useCallback(
    (code: string) => {
      if (!formOpen.current) onCode(code);
    },
    [onCode],
  );
  const scanner = useScanner(video, cameraOn, handleCode);
  const scanning = scanner.state === "scanning";
  const shown = lookup?.status === "found" ? lookup.product.barcode : null;
  const others = recent.filter((p) => p.barcode !== shown);

  return (
    <>
      <section className={lookup ? "viewfinder viewfinder-compact" : "viewfinder"} aria-label="Kamera">
        <video ref={video} playsInline muted className={scanning ? "" : "is-hidden"} />

        {scanning && (
          <>
            <div className="reticle" aria-hidden="true">
              <span className="laser" />
            </div>
            {scanner.torchSupported && (
              <button
                className={scanner.torchOn ? "overlay-button is-on" : "overlay-button"}
                onClick={scanner.toggleTorch}
                aria-pressed={scanner.torchOn}
                aria-label="Salama"
              >
                <TorchIcon />
              </button>
            )}
            <p className="viewfinder-hint">Kohdista viivakoodi kehykseen</p>
          </>
        )}

        {scanner.state === "starting" && (
          <div className="viewfinder-state">
            <span className="spinner" aria-hidden="true" />
            <p>Käynnistetään kameraa…</p>
          </div>
        )}

        {scanner.state === "error" && (
          <div className="viewfinder-state" role="alert">
            <CameraOffIcon />
            <p>{scanner.error}</p>
            <button className="button button-primary" onClick={scanner.retry}>
              Yritä uudelleen
            </button>
          </div>
        )}

        {!cameraOn && (
          <div className="viewfinder-state">
            <CameraOffIcon />
            <p>Kamera on pysäytetty</p>
          </div>
        )}
      </section>

      <button className="button button-quiet" onClick={() => setCameraOn((on) => !on)}>
        {cameraOn ? "Pysäytä kamera" : "Käynnistä kamera"}
      </button>

      <div aria-live="polite">
        {lookup && (
          <ResultCard
            key={(lookup.status === "found" ? lookup.product.barcode : lookup.barcode) + lookup.status}
            token={token}
            lookup={lookup}
            onDismiss={() => {
              formOpen.current = false;
              onDismiss();
            }}
            onAddToOrder={onAddToOrder}
            onFormOpen={setFormOpen}
            onReported={onReported}
            isManager={isManager}
            onProductAdded={onProductAdded}
            expiryEnabled={expiryEnabled}
            batches={lookup.status === "found" && expiryEnabled ? entriesFor(expiryEntries, lookup.product.barcode) : []}
            onDated={onDated}
            onExpired={onExpired}
          />
        )}
      </div>

      {others.length > 0 && (
        <section className="recent">
          <h2 className="section-title">Viimeisimmät</h2>
          <ul className="product-list">
            {others.map((product) => (
              <ProductRow key={product.barcode} product={product} onPick={onPick} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

interface ResultProps {
  token: string;
  lookup: Lookup;
  onDismiss: () => void;
  onAddToOrder: (product: Product, quantity: number) => Promise<unknown>;
  onFormOpen: (open: boolean) => void;
  onReported: () => void;
  isManager: boolean;
  onProductAdded: (product: Product) => void;
  expiryEnabled: boolean;
  batches: ExpiryEntry[];
  onDated: () => void;
  onExpired: () => void;
}

function ResultCard({
  token,
  lookup,
  onDismiss,
  onAddToOrder,
  onFormOpen,
  onReported,
  isManager,
  onProductAdded,
  expiryEnabled,
  batches,
  onDated,
  onExpired,
}: ResultProps) {
  const barcode = lookup.status === "found" ? lookup.product.barcode : lookup.barcode;
  return (
    <article className={`result result-${lookup.status}`}>
      <div className="result-head">
        <span className="result-id">
          {lookup.status === "found" && (
            <span className="status status-found">
              <CheckIcon />
              <span className="visually-hidden">Tuote löytyi</span>
            </span>
          )}
          {lookup.status === "notfound" && (
            <span className="status status-notfound">
              <CloseIcon />
              <span className="visually-hidden">Tuotetta ei löytynyt</span>
            </span>
          )}
          <span className="barcode">{barcode}</span>
        </span>
        <button className="icon-button icon-button-small" onClick={onDismiss} aria-label="Sulje tulos">
          <CloseIcon />
        </button>
      </div>

      {lookup.status === "loading" && (
        <>
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-price" />
          <span className="visually-hidden">Haetaan hintaa…</span>
        </>
      )}

      {lookup.status === "found" && (
        <>
          <div className="result-main">
            <div className="result-text">
              <h2 className="result-name">{lookup.product.name}</h2>
              <p className="result-price">{formatPrice(lookup.product.price)}</p>
            </div>
            <ProductPhoto barcode={lookup.product.barcode} name={lookup.product.name} />
          </div>
          {lookup.product.price === 0 && (
            <p className="result-note">Tuotteelle ei ole asetettu hintaa kassajärjestelmässä.</p>
          )}
          {batches.length > 0 && <BatchList batches={batches} />}
          <ProductActions
            token={token}
            product={lookup.product}
            expiryEnabled={expiryEnabled}
            scannedDate={expiryEnabled ? lookup.expiresOn : undefined}
            onAddToOrder={onAddToOrder}
            onFormOpen={onFormOpen}
            onReported={onReported}
            onDated={onDated}
            onExpired={onExpired}
          />
        </>
      )}

      {lookup.status === "notfound" && (
        <>
          <h2 className="result-name">Tuotetta ei löytynyt</h2>
          <p className="result-note">Tarkista koodi tai kokeile hakea tuotetta nimellä Haku-välilehdeltä.</p>
          <NewProduct
            token={token}
            barcode={lookup.barcode}
            isManager={isManager}
            onFormOpen={onFormOpen}
            onReported={onReported}
            onAdded={onProductAdded}
            onExpired={onExpired}
          />
        </>
      )}

      {lookup.status === "error" && (
        <>
          <h2 className="result-name">Hinnan haku epäonnistui</h2>
          <p className="result-note">{lookup.message} Lue koodi uudelleen.</p>
        </>
      )}
    </article>
  );
}

/** Tuotteelle jo kirjatut päiväyserät, aikaisin vanheneva ensin. */
function BatchList({ batches }: { batches: ExpiryEntry[] }) {
  return (
    <section className="batches" aria-label="Seurattavat päiväykset">
      <h3 className="batches-title">Seurattavat päiväykset</h3>
      <ul>
        {batches.map((batch) => {
          const days = daysUntil(batch.expiresOn);
          const tone = days <= 0 ? "batch-urgent" : days <= URGENT_DAYS ? "batch-soon" : "";
          return (
            <li key={batch.id} className={`batch ${tone}`}>
              <span className="batch-date">{formatDate(batch.expiresOn)}</span>
              <span className="batch-days">{describeDays(days)}</span>
              <span className="batch-qty">{batch.quantity} kpl</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface NewProductProps {
  token: string;
  barcode: string;
  isManager: boolean;
  onFormOpen: (open: boolean) => void;
  onReported: () => void;
  onAdded: (product: Product) => void;
  onExpired: () => void;
}

/**
 * Tuote puuttuu hintalistasta, mutta se on jo lisätty kassalle: esihenkilö lisää sen suoraan,
 * työntekijä ilmoittaa sen esihenkilölle (Hintaerot-välilehti).
 */
function NewProduct({ token, barcode, isManager, onFormOpen, onReported, onAdded, onExpired }: NewProductProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [priceText, setPriceText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const price = parsePriceInput(priceText);
  const codeOk = /^\d{6,14}$/.test(barcode);

  useEffect(() => () => onFormOpen(false), [onFormOpen]);

  const toggle = (value: boolean) => {
    setOpen(value);
    setError(null);
    onFormOpen(value);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || price === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (isManager) {
        const product = await addProductDirect(token, barcode, name, price);
        onFormOpen(false);
        onAdded(product);
      } else {
        await sendNewProductReport(token, barcode, name, price);
        toggle(false);
        setSent(true);
        onReported();
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onExpired();
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!codeOk) return null;
  if (sent) {
    return (
      <p className="confirmation new-product-sent">
        <CheckIcon />
        Ilmoitettu esihenkilölle. Tuote lisätään sovellukseen, kun se on hyväksytty.
      </p>
    );
  }
  if (!open) {
    return (
      <button className="link-button link-button-plain" onClick={() => toggle(true)}>
        <PlusIcon />
        {isManager ? "Lisää tuote sovellukseen" : "Ilmoita uusi tuote"}
      </button>
    );
  }
  return (
    <form className="report-form" onSubmit={submit}>
      <p className="result-note">
        {isManager
          ? "Lisää vain, jos tuote on jo lisätty kassalle samalla viivakoodilla ja hinnalla."
          : "Ilmoita, jos tuote on uusi ja se on jo lisätty kassalle. Esihenkilö hyväksyy sen."}
      </p>
      <label className="field-label" htmlFor="new-name">
        Tuotteen nimi
      </label>
      <input
        id="new-name"
        className="text-input new-product-name"
        type="text"
        maxLength={80}
        autoComplete="off"
        autoFocus
        placeholder="Esim. GOLDEN EAGLE MANGO 250 ML"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label className="field-label" htmlFor="new-price">
        Hinta kassalla
      </label>
      <div className="price-field">
        <input
          id="new-price"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          value={priceText}
          onChange={(e) => setPriceText(e.target.value)}
        />
        <span aria-hidden="true">€</span>
      </div>
      <p className={error ? "message message-error" : "message"} role="status">
        {error ?? ""}
      </p>
      <div className="button-row">
        <button type="button" className="button button-quiet" onClick={() => toggle(false)}>
          Peruuta
        </button>
        <button type="submit" className="button button-primary" disabled={!name.trim() || price === null || busy}>
          {busy ? "Tallennetaan…" : isManager ? "Lisää tuote" : "Lähetä ilmoitus"}
        </button>
      </div>
    </form>
  );
}

interface ActionsProps {
  token: string;
  product: Product;
  expiryEnabled: boolean;
  /** Päiväys, joka luettiin GS1-koodista. Lomake avautuu silloin valmiiksi täytettynä. */
  scannedDate?: string;
  onAddToOrder: (product: Product, quantity: number) => Promise<unknown>;
  onFormOpen: (open: boolean) => void;
  onReported: () => void;
  onDated: () => void;
  onExpired: () => void;
}

function ProductActions({
  token,
  product,
  expiryEnabled,
  scannedDate,
  onAddToOrder,
  onFormOpen,
  onReported,
  onDated,
  onExpired,
}: ActionsProps) {
  const [dating, setDating] = useState(Boolean(scannedDate));
  const [dated, setDated] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(0);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState<number | null>(null);
  const [shelfText, setShelfText] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Jos kortti vaihtuu toiseen tuotteeseen kesken lomakkeen, skannaus vapautetaan taas.
  useEffect(() => {
    if (scannedDate) onFormOpen(true);
    return () => onFormOpen(false);
  }, [onFormOpen, scannedDate]);

  const openDateForm = (open: boolean) => {
    setDating(open);
    onFormOpen(open);
  };

  const shelfPrice = parsePriceInput(shelfText);
  const samePrice = shelfPrice !== null && shelfPrice === product.price;

  const openForm = (open: boolean) => {
    setReporting(open);
    setError(null);
    onFormOpen(open);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (shelfPrice === null || samePrice || busy) return;
    setBusy(true);
    setError(null);
    try {
      await sendReport(token, product.barcode, shelfPrice, note);
      setReported(shelfPrice);
      openForm(false);
      onReported();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onExpired();
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const addToOrder = async () => {
    setAdding(true);
    setAddError(null);
    try {
      await onAddToOrder(product, quantity);
      setAdded((total) => total + quantity);
      setQuantity(1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onExpired();
      setAddError((err as Error).message);
    } finally {
      setAdding(false);
    }
  };

  if (dating) {
    return (
      <ExpiryForm
        token={token}
        product={product}
        scannedDate={scannedDate}
        onCancel={() => openDateForm(false)}
        onSaved={(date) => {
          setDated(date);
          openDateForm(false);
          onDated();
        }}
        onExpired={onExpired}
      />
    );
  }

  if (reporting) {
    return (
      <form className="report-form" onSubmit={submit}>
        <label className="field-label" htmlFor="shelf-price">
          Hyllyssä oleva hinta
        </label>
        <div className="price-field">
          <input
            id="shelf-price"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            autoFocus
            value={shelfText}
            onChange={(e) => setShelfText(e.target.value)}
          />
          <span aria-hidden="true">€</span>
        </div>
        <label className="field-label" htmlFor="shelf-note">
          Lisätieto (valinnainen)
        </label>
        <input
          id="shelf-note"
          className="text-input"
          type="text"
          maxLength={200}
          autoComplete="off"
          placeholder="Esim. hyllypaikka"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <p className={error ? "message message-error" : "message"} role="status">
          {error ?? (samePrice ? "Hinta on sama kuin kassajärjestelmässä." : "")}
        </p>
        <div className="button-row">
          <button type="button" className="button button-quiet" onClick={() => openForm(false)}>
            Peruuta
          </button>
          <button type="submit" className="button button-primary" disabled={shelfPrice === null || samePrice || busy}>
            {busy ? "Lähetetään…" : "Lähetä ilmoitus"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="actions">
      <div className="order-row">
        <Stepper value={quantity} onChange={setQuantity} label="Määrä" />
        <button className="button button-secondary" onClick={addToOrder} disabled={adding}>
          <ListIcon />
          {adding ? "Lisätään…" : "Tilaukseen"}
        </button>
      </div>
      {addError ? (
        <p className="message message-error" role="alert">
          {addError}
        </p>
      ) : (
        added > 0 && (
          <p className="confirmation">
            <CheckIcon />
            Lisätty yhteiselle tilauslistalle {added} kpl
          </p>
        )
      )}

      {expiryEnabled &&
        (dated ? (
          <p className="confirmation">
            <CheckIcon />
            Päiväys tallennettu: {formatDate(dated)}
          </p>
        ) : (
          <button className="link-button link-button-plain" onClick={() => openDateForm(true)}>
            <CalendarIcon />
            Lisää päiväys
          </button>
        ))}

      {reported === null ? (
        <button className="link-button" onClick={() => openForm(true)}>
          <TagIcon />
          Hyllyhinta on eri
        </button>
      ) : (
        <p className="confirmation">
          <CheckIcon />
          Hintaero ilmoitettu: hyllyssä {formatPrice(reported)}
        </p>
      )}
    </div>
  );
}

interface ExpiryFormProps {
  token: string;
  product: Product;
  scannedDate?: string;
  onCancel: () => void;
  onSaved: (date: string) => void;
  onExpired: () => void;
}

/** Viimeisen käyttöpäivän kirjaus: päivämäärä, kappalemäärä ja vapaaehtoinen lisätieto. */
function ExpiryForm({ token, product, scannedDate, onCancel, onSaved, onExpired }: ExpiryFormProps) {
  const today = todayIso();
  const [date, setDate] = useState(scannedDate ?? "");
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await addExpiryEntry(token, product.barcode, date, quantity, note);
      onSaved(date);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onExpired();
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="report-form" onSubmit={submit}>
      <label className="field-label" htmlFor="expiry-date">
        Viimeinen käyttöpäivä / parasta ennen
      </label>
      <input
        id="expiry-date"
        className="text-input date-input"
        type="date"
        min={addDays(today, -365)}
        max={addDays(today, 5 * 365)}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <div className="chip-row" role="group" aria-label="Pikavalinnat">
        {[
          ["Tänään", 0],
          ["Huomenna", 1],
          ["+3 pv", 3],
          ["+7 pv", 7],
        ].map(([label, days]) => (
          <button
            key={label}
            type="button"
            className={date === addDays(today, days as number) ? "chip is-active" : "chip"}
            onClick={() => setDate(addDays(today, days as number))}
          >
            {label}
          </button>
        ))}
      </div>
      {scannedDate && <p className="result-note">Päiväys luettiin koodista. Tarkista se ennen tallennusta.</p>}

      <p className="field-label">Määrä hyllyssä</p>
      <div className="stepper-field">
        <Stepper value={quantity} onChange={setQuantity} label="Määrä hyllyssä" />
      </div>

      <label className="field-label" htmlFor="expiry-note">
        Lisätieto (valinnainen)
      </label>
      <input
        id="expiry-note"
        className="text-input"
        type="text"
        maxLength={200}
        autoComplete="off"
        placeholder="Esim. hyllypaikka tai erä"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <p className={error ? "message message-error" : "message"} role="status">
        {error ?? (valid ? describeDays(daysUntil(date)) : "")}
      </p>
      <div className="button-row">
        <button type="button" className="button button-quiet" onClick={onCancel}>
          Peruuta
        </button>
        <button type="submit" className="button button-primary" disabled={!valid || busy}>
          {busy ? "Tallennetaan…" : "Tallenna päiväys"}
        </button>
      </div>
    </form>
  );
}

export function ProductRow({ product, onPick }: { product: Product; onPick: (product: Product) => void }) {
  return (
    <li>
      <button className="product-row" onClick={() => onPick(product)}>
        <ProductThumb barcode={product.barcode} />
        <span className="product-text">
          <span className="product-name">{product.name}</span>
          <span className="barcode">{product.barcode}</span>
        </span>
        <span className="product-price">{formatPrice(product.price)}</span>
      </button>
    </li>
  );
}
