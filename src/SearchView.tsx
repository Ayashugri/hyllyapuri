import { useEffect, useRef, useState } from "react";
import { ApiError, searchProducts, type Product } from "./api";
import { CloseIcon, MicIcon, SearchIcon } from "./icons";
import { speechSupported, useSpeechSearch } from "./speech";
import { ProductRow } from "./ScanView";

interface Props {
  token: string;
  onPick: (product: Product) => void;
  onExpired: () => void;
}

type Results =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; query: string; results: Product[]; more: boolean; approximate?: boolean }
  | { status: "error"; message: string };

const MIN_LENGTH = 2;
const DEBOUNCE_MS = 220;

export function SearchView({ token, onPick, onExpired }: Props) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<Results>({ status: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const canSpeak = speechSupported();
  const speech = useSpeechSearch(setQuery);

  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    const q = query.trim();
    if (q.replace(/\s/g, "").length < MIN_LENGTH) {
      setState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    setState((prev) => (prev.status === "done" ? prev : { status: "loading" }));
    const timer = window.setTimeout(async () => {
      try {
        const { results, more, approximate } = await searchProducts(token, q, controller.signal);
        setState({ status: "done", query: q, results, more, approximate });
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) return onExpired();
        setState({ status: "error", message: (err as Error).message });
      }
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, token, onExpired]);

  return (
    <>
      <div className="search-field">
        <SearchIcon />
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Tuotteen nimi tai viivakoodi"
          aria-label="Hae tuotetta nimellä tai viivakoodilla"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && !speech.listening && (
          <button
            className="icon-button icon-button-small"
            aria-label="Tyhjennä haku"
            onClick={() => {
              setQuery("");
              input.current?.focus();
            }}
          >
            <CloseIcon />
          </button>
        )}
        {canSpeak && (
          <button
            className={speech.listening ? "mic-button is-listening" : "mic-button"}
            aria-label={speech.listening ? "Lopeta kuuntelu" : "Hae puhumalla"}
            aria-pressed={speech.listening}
            onClick={() => {
              if (speech.listening) return speech.stop();
              setQuery("");
              input.current?.blur();
              speech.start();
            }}
          >
            <MicIcon />
          </button>
        )}
      </div>
      {speech.listening && (
        <p className="listening" role="status">
          Kuuntelen… sano tuotteen nimi, esim. ”golden eagle”
        </p>
      )}
      {speech.error && (
        <p className="empty empty-error" role="alert">
          {speech.error}
        </p>
      )}

      <div aria-live="polite">
        {state.status === "idle" && (
          <p className="empty">
            Kirjoita vähintään kaksi merkkiä{canSpeak ? " tai paina mikrofonia ja sano tuotteen nimi" : ""}. Voit hakea
            usealla sanalla, esim. ”maito 1 l”.
          </p>
        )}

        {state.status === "loading" && (
          <ul className="product-list" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <li key={i} className="skeleton skeleton-row" />
            ))}
          </ul>
        )}

        {state.status === "error" && <p className="empty empty-error">{state.message}</p>}

        {state.status === "done" && state.results.length === 0 && (
          <p className="empty">Ei tuloksia haulla ”{state.query}”.</p>
        )}

        {state.status === "done" && state.results.length > 0 && (
          <>
            {state.approximate && <p className="summary">Lähimmät osumat haulle ”{state.query}”</p>}
            <ul className="product-list">
              {state.results.map((product) => (
                <ProductRow key={product.barcode} product={product} onPick={onPick} />
              ))}
            </ul>
            {state.more && <p className="empty">Näytetään 20 ensimmäistä. Tarkenna hakua nähdäksesi loput.</p>}
          </>
        )}
      </div>
    </>
  );
}
