import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

// data_matrix: GS1-koodit, joissa voi olla myös päiväys (ks. gs1.ts)
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "data_matrix"] as const;
const SCAN_INTERVAL_MS = 120;

interface Detector {
  detect(source: HTMLVideoElement | HTMLCanvasElement): Promise<{ rawValue: string }[]>;
}

/**
 * Käyttää selaimen omaa viivakoodintunnistusta, jos se tukee EAN-koodeja (Android Chrome).
 * Muuten (mm. iPhonen Safari) ladataan ZXing-WASM-lukija omalta palvelimelta.
 */
export async function createDetector(preferNative = true): Promise<Detector> {
  const Native = (window as unknown as { BarcodeDetector?: any }).BarcodeDetector;
  if (Native && preferNative) {
    try {
      const supported: string[] = await Native.getSupportedFormats();
      if (supported.includes("ean_13") && supported.includes("ean_8")) {
        return new Native({ formats: FORMATS.filter((f) => supported.includes(f)) });
      }
    } catch {
      // jatketaan WASM-lukijalla
    }
  }
  const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import("barcode-detector/ponyfill"),
    import("zxing-wasm/reader/zxing_reader.wasm?url"),
  ]);
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) },
  });
  return new BarcodeDetector({ formats: [...FORMATS] });
}

function describeError(err: unknown): string {
  switch ((err as Error)?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Kameran käyttö on estetty. Salli kamera selaimen asetuksista ja yritä uudelleen.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "Laitteesta ei löytynyt kameraa.";
    case "NotReadableError":
      return "Kamera on toisen sovelluksen käytössä. Sulje se ja yritä uudelleen.";
    case "NotSupportedError":
      return "Tämä selain ei tue kameraa. Käytä hakua tai avaa sivu Safarilla tai Chromella.";
    default:
      return "Kameran käynnistys epäonnistui. Yritä uudelleen.";
  }
}

export type ScannerState = "idle" | "starting" | "scanning" | "error";

export function useScanner(
  videoRef: RefObject<HTMLVideoElement | null>,
  active: boolean,
  onCode: (code: string) => void,
) {
  const [state, setState] = useState<ScannerState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [attempt, setAttempt] = useState(0);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  // Kamera vapautetaan, kun sivu menee taustalle (säästää akkua, ja iOS jäädyttää kuvan muutenkin).
  useEffect(() => {
    const onChange = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  useEffect(() => {
    if (!active || !visible) return;
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    setState("starting");
    setError(null);

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("", "NotSupportedError");
        const detectorPromise = createDetector();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (cancelled) return;
        video.srcObject = stream;
        await video.play();
        const detector = await detectorPromise;
        if (cancelled) return;

        const track = stream.getVideoTracks()[0];
        trackRef.current = track;
        setTorchSupported(Boolean((track.getCapabilities?.() as { torch?: boolean } | undefined)?.torch));
        setState("scanning");

        const tick = async () => {
          if (cancelled) return;
          if (video.readyState >= 2) {
            try {
              const codes = await detector.detect(video);
              if (!cancelled && codes.length > 0) onCodeRef.current(codes[0].rawValue);
            } catch {
              // yksittäisen kuvan virhe ei ole kriittinen, jatketaan
            }
          }
          timer = window.setTimeout(tick, SCAN_INTERVAL_MS);
        };
        tick();
      } catch (err) {
        if (cancelled) return;
        setError(describeError(err));
        setState("error");
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      trackRef.current = null;
      setTorchSupported(false);
      setTorchOn(false);
      setState("idle");
    };
  }, [active, visible, attempt, videoRef]);

  const toggleTorch = useCallback(async () => {
    const track = trackRef.current;
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  }, [torchOn]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { state, error, torchSupported, torchOn, toggleTorch, retry };
}
