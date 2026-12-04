import { useEffect, useRef, useState, type FormEvent } from "react";
import { DEMO } from "./demo";
import { ApiError, login, type Session } from "./api";
import { unlockAudio } from "./feedback";

export function Login({ notice, onLogin }: { notice: string | null; onLogin: (session: Session) => void }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = pin.trim();
    if (!value || busy) return;
    unlockAudio();
    setBusy(true);
    setError(null);
    try {
      onLogin(await login(value));
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(status === 401 ? "Väärä PIN-koodi, yritä uudelleen." : (err as Error).message);
      setPin("");
      setBusy(false);
      input.current?.focus();
    }
  };

  return (
    <div className="shell shell-center">
      <form className="login" onSubmit={submit}>
        <span className="brand-mark brand-mark-large" aria-hidden="true">
          H
        </span>
        <p className="eyebrow">{DEMO ? "Demo" : "Henkilökunta"}</p>
        <h1 className="login-title">Hyllyapuri</h1>
        {DEMO && (
          <p className="demo-note">
            Kokeiluversio keksityillä tuotteilla. Kirjaudu esihenkilönä PIN-koodilla <strong>1234</strong>. Tiedot
            nollautuvat joka päivä.
          </p>
        )}

        <label className="field-label" htmlFor="pin">
          Oma PIN-koodi
        </label>
        <input
          ref={input}
          id="pin"
          className="pin-input"
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={8}
          autoComplete="off"
          placeholder="••••"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby="pin-message"
        />
        <button className="button button-primary" type="submit" disabled={busy || !pin.trim()}>
          {busy ? "Tarkistetaan…" : "Kirjaudu"}
        </button>
        <p id="pin-message" className={error ? "message message-error" : "message"} role="status">
          {error ?? notice ?? ""}
        </p>
      </form>
    </div>
  );
}
