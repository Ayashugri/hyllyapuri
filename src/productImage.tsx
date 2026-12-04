import { createContext, useCallback, useContext, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { ApiError } from "./api";
import { DEMO } from "./demo";
import { CameraIcon } from "./icons";

// Tuotekuvat: haetaan sovelluksen palvelimelta (joka hakee ne tarvittaessa Open Food Factsista),
// tai henkilökunta ottaa kuvan puhelimella. Kuvat pidetään muistissa istunnon ajan.

interface Loaded {
  url: string;
  source: "oma" | "off";
}

interface ImageContextValue {
  token: string;
  isManager: boolean;
  onExpired: () => void;
}

const ImageContext = createContext<ImageContextValue | null>(null);

export function ImageProvider({ children, ...value }: ImageContextValue & { children: ReactNode }) {
  return <ImageContext.Provider value={value}>{children}</ImageContext.Provider>;
}

// Viivakoodi -> kuva (tai null = ei kuvaa). "Täysi" haku muistetaan erikseen, koska pelkkä
// tallennettujen haku (pikkukuvat) voi palauttaa null, vaikka Open Food Factsissa kuva olisi.
const cache = new Map<string, Loaded | null>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const cacheKey = (barcode: string, cachedOnly: boolean) => `${cachedOnly ? "t" : "k"}:${barcode}`;

function forget(barcode: string) {
  for (const key of [cacheKey(barcode, true), cacheKey(barcode, false)]) {
    const entry = cache.get(key);
    if (entry) URL.revokeObjectURL(entry.url);
    cache.delete(key);
  }
  notify();
}

// Käynnissä olevat haut: sama kuva haetaan vain kerran, vaikka sitä pyydettäisiin monesta kohtaa.
const pending = new Map<string, Promise<Loaded | null>>();

function loadImage(token: string, barcode: string, cachedOnly: boolean): Promise<Loaded | null> {
  const key = cacheKey(barcode, cachedOnly);
  let promise = pending.get(key);
  if (!promise) {
    promise = fetchImage(token, barcode, cachedOnly).finally(() => pending.delete(key));
    pending.set(key, promise);
  }
  return promise;
}

/**
 * Aloittaa kuvan haun heti viivakoodin luvusta, samaan aikaan hinnan kanssa, jotta kuva on
 * valmiina (tai lähes) kun hintakortti tulee näkyviin.
 */
export function prefetchImage(token: string, barcode: string) {
  if (!/^\d{6,14}$/.test(barcode) || cache.has(cacheKey(barcode, false))) return;
  loadImage(token, barcode, false)
    .then((loaded) => {
      if (!cache.has(cacheKey(barcode, false))) cache.set(cacheKey(barcode, false), loaded);
    })
    .catch(() => {});
}

async function fetchImage(token: string, barcode: string, cachedOnly: boolean): Promise<Loaded | null> {
  const response = await fetch(`/api/kuva/${encodeURIComponent(barcode)}${cachedOnly ? "?vain-tallennetut=1" : ""}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (response.status === 401) throw new ApiError(401, "Kirjautuminen vanhentui");
  if (response.status !== 200) return null;
  const source = response.headers.get("x-kuva-lahde") === "oma" ? "oma" : "off";
  return { url: URL.createObjectURL(await response.blob()), source };
}

function useProductImage(barcode: string, cachedOnly: boolean) {
  const context = useContext(ImageContext);
  const key = cacheKey(barcode, cachedOnly);
  const fullKey = cacheKey(barcode, false);
  const read = () => (cache.has(fullKey) ? cache.get(fullKey) : cache.get(key));
  const [image, setImage] = useState<Loaded | null | undefined>(read);
  // Kasvaa, kun jokin kuva vaihtuu (lisäys tai poisto): saa kuvan latautumaan uudelleen.
  const [generation, setGeneration] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    const update = () => setGeneration((n) => n + 1);
    listeners.add(update);
    return () => void listeners.delete(update);
  }, []);

  useEffect(() => {
    if (!context || !/^\d{6,14}$/.test(barcode)) return;
    if (cache.has(fullKey) || cache.has(key)) {
      setImage(readRef.current());
      return;
    }
    let cancelled = false;
    setImage(undefined);
    loadImage(context.token, barcode, cachedOnly)
      .then((loaded) => {
        if (!cache.has(key)) cache.set(key, loaded);
        if (!cancelled) setImage(readRef.current());
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) context.onExpired();
        if (!cancelled) setImage(null);
      });
    return () => {
      cancelled = true;
    };
  }, [barcode, cachedOnly, key, fullKey, context, generation]);

  return image;
}

/** Pienentää kuvan (pidempi sivu 640 px) ja pakkaa JPEGiksi, jotta lataus on nopea. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Kuvan käsittely epäonnistui"))), "image/jpeg", 0.8),
  );
}

/** Hintakortin kuva: näyttää kuvan ja lähteen, tai painikkeen kuvan ottamiseen. */
export function ProductPhoto({ barcode, name }: { barcode: string; name: string }) {
  const context = useContext(ImageContext);
  const image = useProductImage(barcode, false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const post = useCallback(
    async (path: string, body?: Blob) => {
      if (!context) return;
      const response = await fetch(`/api/kuva/${encodeURIComponent(barcode)}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${context.token}`, "content-type": "application/octet-stream" },
        body,
      });
      if (response.status === 401) return context.onExpired();
      if (!response.ok) {
        const detail = (await response.json().catch(() => null))?.detail;
        throw new Error(detail ?? `Palvelinvirhe (${response.status})`);
      }
      forget(barcode);
    },
    [barcode, context],
  );

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await post("", await shrink(file));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await post("/poista");
      setConfirmRemove(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (image === undefined) return <div className="product-photo skeleton" aria-hidden="true" />;

  if (!image && DEMO) {
    // Kokeiluversiossa vierailijat eivät voi lisätä kuvia.
    return (
      <div className="product-photo product-photo-add" aria-hidden="true">
        <CameraIcon />
        <span>Ei kuvaa</span>
      </div>
    );
  }

  if (!image) {
    return (
      <div className="product-photo-wrap">
        <label className={busy ? "product-photo product-photo-add is-busy" : "product-photo product-photo-add"}>
          <CameraIcon />
          <span>{busy ? "Tallennetaan…" : "Lisää kuva"}</span>
          <input type="file" accept="image/*" capture="environment" onChange={pick} disabled={busy} />
        </label>
        {error && <p className="photo-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="product-photo-wrap">
      <img className="product-photo" src={image.url} alt={name} />
      <span className="photo-source">{image.source === "off" ? "Kuva: Open Food Facts" : "Oma kuva"}</span>
      {context?.isManager &&
        (confirmRemove ? (
          <span className="photo-remove">
            Väärä kuva?{" "}
            <button type="button" onClick={remove} disabled={busy}>
              Poista
            </button>{" "}
            <button type="button" onClick={() => setConfirmRemove(false)} disabled={busy}>
              Peruuta
            </button>
          </span>
        ) : (
          <button type="button" className="photo-remove-link" onClick={() => setConfirmRemove(true)}>
            Poista kuva
          </button>
        ))}
      {error && <p className="photo-error">{error}</p>}
    </div>
  );
}

/** Pieni kuva hakutuloksissa: vain jo tallennetut kuvat, jottei haku hidastu. */
export function ProductThumb({ barcode }: { barcode: string }) {
  const image = useProductImage(barcode, true);
  return image ? (
    <img className="product-thumb" src={image.url} alt="" loading="lazy" />
  ) : (
    <span className="product-thumb product-thumb-empty" aria-hidden="true" />
  );
}
