import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { DEMO } from "./demo";
import {
  ApiError,
  fetchPrice,
  fetchReports,
  fetchStatus,
  loadSession,
  saveSession,
  setUnauthorizedHandler,
  type DataStatus,
  type Product,
  type Session,
} from "./api";
import { countUrgent, EXPIRY_FOR_STAFF, useExpiryEntries } from "./expiry";
import { ExpiryView } from "./ExpiryView";
import { signalScan } from "./feedback";
import { parseScan } from "./gs1";
import { CalendarIcon, ListIcon, LogoutIcon, ScanIcon, SearchIcon, TagIcon, UploadIcon, UsersIcon } from "./icons";
import { Login } from "./Login";
import { useOrderList } from "./order";
import { OrderView } from "./OrderView";
import { PricesView } from "./PricesView";
import { ImageProvider, prefetchImage } from "./productImage";
import { ReportsView } from "./ReportsView";
import { ScanView, type Lookup } from "./ScanView";
import { SearchView } from "./SearchView";
import { UsersView } from "./UsersView";

type Tab = "scan" | "search" | "order" | "expiry" | "reports" | "users" | "prices";

const RECENT_LIMIT = 8;
const PRICE_CACHE_MS = 2 * 60_000;
// Sama koodi ei laukaise uutta hakua niin kauan kuin se pysyy kameran edessä.
const SAME_CODE_MS = 2500;

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [notice, setNotice] = useState<string | null>(null);

  const signIn = (next: Session) => {
    saveSession(next);
    setNotice(null);
    setSession(next);
  };

  // Ilman syytä kutsuttuna säilyttää jo näytettävän syyn (esim. palvelimen kertoman).
  const signOut = useCallback((reason?: string) => {
    saveSession(null);
    setNotice((previous) => reason ?? previous);
    setSession(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(signOut);
    return () => setUnauthorizedHandler(() => {});
  }, [signOut]);

  return session ? <Main session={session} onSignOut={signOut} /> : <Login notice={notice} onLogin={signIn} />;
}

function Main({ session, onSignOut }: { session: Session; onSignOut: (reason?: string) => void }) {
  const { token, user } = session;
  const isManager = user.role === "manager";
  const showExpiry = isManager || EXPIRY_FOR_STAFF;
  const [tab, setTab] = useState<Tab>("scan");
  const [openReports, setOpenReports] = useState(0);
  const expiry = useExpiryEntries(token, showExpiry);
  const order = useOrderList(token, tab === "order");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [recent, setRecent] = useState<Product[]>([]);
  const [status, setStatus] = useState<DataStatus | null>(null);
  // Luettujen tuotteiden hinnat muistissa hetken, jottei sama tuote hae hintaa joka kerta.
  // Lyhyt aika, koska esihenkilö voi ladata uudet hinnat kesken päivän.
  const cache = useRef(new Map<string, { product: Product; at: number }>());
  const lastSeen = useRef({ code: "", at: 0 });
  const requestId = useRef(0);

  // Palvelimen hylkäämä istunto: syy on jo välitetty kirjautumisruudulle (setUnauthorizedHandler).
  const expire = useCallback(() => onSignOut(), [onSignOut]);

  useEffect(() => {
    fetchStatus(token)
      .then(setStatus)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) expire();
      });
  }, [token, expire]);

  // Avointen hintaeroilmoitusten määrä välilehden merkkiin.
  useEffect(() => {
    fetchReports(token)
      .then((reports) => setOpenReports(reports.filter((r) => !r.resolvedAt).length))
      .catch(() => {
        // määrä päivittyy, kun Hintaerot-välilehti avataan
      });
  }, [token]);

  // Kirjaa ulos, kun istunto vanhenee kesken käytön.
  useEffect(() => {
    const ms = session.expiresAt * 1000 - Date.now();
    const timer = window.setTimeout(
      () => onSignOut("Kirjautuminen vanhentui. Kirjaudu uudelleen."),
      Math.min(Math.max(ms, 0), 2 ** 31 - 1),
    );
    return () => window.clearTimeout(timer);
  }, [session.expiresAt, onSignOut]);

  const remember = (product: Product) =>
    setRecent((list) => [product, ...list.filter((p) => p.barcode !== product.barcode)].slice(0, RECENT_LIMIT));

  const lookupBarcode = useCallback(
    async (barcode: string, expiresOn?: string) => {
      const id = ++requestId.current;
      const hit = cache.current.get(barcode);
      const cached = hit && Date.now() - hit.at < PRICE_CACHE_MS ? hit.product : null;
      if (cached) {
        void expiry.refresh(true);
        setLookup({ status: "found", product: cached, expiresOn });
        remember(cached);
        signalScan(true);
        return;
      }
      setLookup({ status: "loading", barcode });
      prefetchImage(token, barcode);
      try {
        const product = await fetchPrice(token, barcode);
        if (product) cache.current.set(barcode, { product, at: Date.now() });
        if (id !== requestId.current) return;
        if (product) {
          void expiry.refresh(true);
          setLookup({ status: "found", product, expiresOn });
          remember(product);
        } else {
          setLookup({ status: "notfound", barcode });
        }
        signalScan(Boolean(product));
      } catch (err) {
        if (id !== requestId.current) return;
        if (err instanceof ApiError && err.status === 401) return expire();
        // Epäonnistunut haku saa yrittää uudelleen heti, kun koodi luetaan seuraavan kerran.
        lastSeen.current = { code: "", at: 0 };
        setLookup({ status: "error", barcode, message: (err as Error).message });
      }
    },
    [token, expire, expiry.refresh],
  );

  const onCode = useCallback(
    (code: string) => {
      const now = Date.now();
      const same = code === lastSeen.current.code && now - lastSeen.current.at < SAME_CODE_MS;
      lastSeen.current = { code, at: now };
      if (same) return;
      // GS1-koodista saadaan tuotenumero ja mahdollisesti päiväys; tavallinen viivakoodi sellaisenaan.
      const scan = parseScan(code);
      void lookupBarcode(scan.code, scan.expiresOn);
    },
    [lookupBarcode],
  );

  const showProduct = (product: Product) => {
    requestId.current++;
    setLookup({ status: "found", product });
    remember(product);
    setTab("scan");
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            H
          </span>
          <div>
            <p className="brand-name">
              {DEMO ? "Demo" : "Henkilökunta"} · {user.name}
            </p>
            <h1 className="brand-title">Hyllyapuri</h1>
          </div>
        </div>
        <div className="topbar-actions">
          {isManager && (
            <button
              className={tab === "prices" ? "icon-button is-active" : "icon-button"}
              onClick={() => setTab(tab === "prices" ? "scan" : "prices")}
              aria-label="Päivitä hinnat"
              aria-pressed={tab === "prices"}
              title="Päivitä hinnat"
            >
              <UploadIcon />
            </button>
          )}
          {isManager && (
            <button
              className={tab === "users" ? "icon-button is-active" : "icon-button"}
              onClick={() => setTab(tab === "users" ? "scan" : "users")}
              aria-label="Työntekijät"
              aria-pressed={tab === "users"}
              title="Työntekijät"
            >
              <UsersIcon />
            </button>
          )}
          <button className="icon-button" onClick={() => onSignOut()} aria-label="Kirjaudu ulos" title="Kirjaudu ulos">
            <LogoutIcon />
          </button>
        </div>
      </header>

      {status?.error && (
        <p className="banner" role="alert">
          Tuotelistaa ei voitu ladata. Ilmoita ylläpitäjälle.
        </p>
      )}

      <ImageProvider token={token} isManager={isManager} onExpired={expire}>
      <main className="content">
        {tab === "scan" && (
          <ScanView
            token={token}
            lookup={lookup}
            recent={recent}
            onCode={onCode}
            onPick={showProduct}
            onDismiss={() => {
              requestId.current++;
              setLookup(null);
            }}
            onAddToOrder={order.add}
            onReported={() => setOpenReports((n) => n + 1)}
            isManager={isManager}
            onProductAdded={(product) => {
              requestId.current++;
              cache.current.set(product.barcode, { product, at: Date.now() });
              setLookup({ status: "found", product });
              remember(product);
              fetchStatus(token).then(setStatus).catch(() => {});
            }}
            expiryEnabled={showExpiry}
            expiryEntries={expiry.entries}
            onDated={() => void expiry.refresh()}
            onExpired={expire}
          />
        )}
        {tab === "search" && <SearchView token={token} onPick={showProduct} onExpired={expire} />}
        {tab === "order" && (
          <OrderView
            items={order.items}
            loaded={order.loaded}
            error={order.error}
            onQuantity={order.setQuantity}
            onRemove={order.remove}
            onClear={order.clear}
          />
        )}
        {tab === "expiry" && showExpiry && (
          <ExpiryView
            entries={expiry.entries}
            loaded={expiry.loaded}
            error={expiry.error}
            onRefresh={expiry.refresh}
            onHandle={expiry.handle}
            onExpired={expire}
          />
        )}
        {tab === "reports" && (
          <ReportsView
            token={token}
            isManager={isManager}
            onExpired={expire}
            onCount={setOpenReports}
            onPriceChanged={() => {
              cache.current.clear();
              fetchStatus(token).then(setStatus).catch(() => {});
            }}
          />
        )}
        {tab === "users" && isManager && <UsersView token={token} onExpired={expire} />}
        {tab === "prices" && isManager && (
          <PricesView
            token={token}
            onExpired={expire}
            onUpdated={(next) => {
              cache.current.clear();
              setStatus(next);
            }}
          />
        )}
      </main>
      </ImageProvider>

      {status && !status.error && (
        <footer className="footnote">
          {status.loaded.toLocaleString("fi-FI")} viivakoodia · hinnat päivitetty{" "}
          {new Date(status.builtAt).toLocaleDateString("fi-FI")}
        </footer>
      )}

      {/* Valikko on ruudun alareunassa, peukalon ulottuvilla. */}
      <nav className="tabs" role="tablist" aria-label="Näkymä">
        <TabButton tab="scan" current={tab} onSelect={setTab} icon={<ScanIcon />} label="Skannaa" />
        <TabButton tab="search" current={tab} onSelect={setTab} icon={<SearchIcon />} label="Haku" />
        <TabButton
          tab="order"
          current={tab}
          onSelect={setTab}
          icon={<ListIcon />}
          label="Tilaus"
          count={order.items.length}
        />
        {showExpiry && (
          <TabButton
            tab="expiry"
            current={tab}
            onSelect={setTab}
            icon={<CalendarIcon />}
            label="Päiväys"
            count={countUrgent(expiry.entries)}
          />
        )}
        <TabButton
          tab="reports"
          current={tab}
          onSelect={setTab}
          icon={<TagIcon />}
          label="Hintaerot"
          count={openReports}
        />
      </nav>
    </div>
  );
}

interface TabButtonProps {
  tab: Tab;
  current: Tab;
  onSelect: (tab: Tab) => void;
  icon: ReactNode;
  label: string;
  count?: number;
}

function TabButton({ tab, current, onSelect, icon, label, count = 0 }: TabButtonProps) {
  return (
    <button role="tab" aria-selected={tab === current} className="tab" onClick={() => onSelect(tab)}>
      <span className="tab-icon">
        {icon}
        {count > 0 && <span className="badge">{count > 99 ? "99+" : count}</span>}
      </span>
      {label}
    </button>
  );
}
