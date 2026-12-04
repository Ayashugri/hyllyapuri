import { useCallback, useEffect, useRef, useState } from "react";

// Puhehaku selaimen omalla puheentunnistuksella (Android Chrome, iPhonen Safari).
// Ilmainen; puhelin lähettää äänen tekstiksi muutettavaksi Googlelle tai Applelle.

interface RecognitionResult {
  0: { transcript: string };
  isFinal: boolean;
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;

const SpeechRecognition = (): RecognitionConstructor | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export const speechSupported = () => typeof window !== "undefined" && Boolean(SpeechRecognition());

function describe(error: string): string {
  switch (error) {
    case "not-allowed":
    case "service-not-allowed":
      return "Mikrofonin käyttö on estetty. Salli mikrofoni selaimen asetuksista.";
    case "no-speech":
      return "En kuullut mitään. Paina mikrofonia ja sano tuotteen nimi.";
    case "audio-capture":
      return "Mikrofonia ei löytynyt.";
    case "network":
      return "Puheentunnistus vaatii nettiyhteyden.";
    default:
      return "Puheentunnistus epäonnistui. Yritä uudelleen tai kirjoita.";
  }
}

/** `onText` saa tekstin jo puhuttaessa (väliaikainen) ja lopuksi valmiin tekstin. */
export function useSpeechSearch(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  useEffect(() => () => recognition.current?.abort(), []);

  const start = useCallback(() => {
    const Constructor = SpeechRecognition();
    if (!Constructor) return;
    recognition.current?.abort();
    const r = new Constructor();
    r.lang = "fi-FI";
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.continuous = false;
    r.onresult = (event) => {
      let text = "";
      for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript;
      onTextRef.current(text.trim());
    };
    r.onerror = (event) => {
      if (event.error !== "aborted") setError(describe(event.error));
    };
    r.onend = () => setListening(false);
    recognition.current = r;
    setError(null);
    setListening(true);
    try {
      r.start();
    } catch {
      setListening(false);
      setError(describe("unknown"));
    }
  }, []);

  const stop = useCallback(() => recognition.current?.stop(), []);

  return { listening, error, start, stop };
}
