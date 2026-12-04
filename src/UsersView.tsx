import { useEffect, useState, type FormEvent } from "react";
import { addEmployee, ApiError, fetchEmployees, removeEmployee, setEmployeePin, type Employee } from "./api";

interface Props {
  token: string;
  onExpired: () => void;
}

type State = { status: "loading" } | { status: "error"; message: string } | { status: "done"; users: Employee[] };

const PIN_PATTERN = /^\d{4,8}$/;

/** Arpoo kuusinumeroisen PIN-koodin selaimen satunnaislukugeneraattorilla. */
function randomPin(): string {
  const [value] = crypto.getRandomValues(new Uint32Array(1));
  return String(value % 1_000_000).padStart(6, "0");
}

interface PinFieldProps {
  id: string;
  value: string;
  onChange: (pin: string) => void;
}

function PinField({ id, value, onChange }: PinFieldProps) {
  return (
    <div className="pin-row">
      <input
        id={id}
        className="text-input"
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={8}
        autoComplete="off"
        placeholder="4–8 numeroa"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
      />
      <button type="button" className="button button-secondary" onClick={() => onChange(randomPin())}>
        Arvo
      </button>
    </div>
  );
}

export function UsersView({ token, onExpired }: Props) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // PIN näytetään esihenkilölle kerran tallennuksen jälkeen; sitä ei voi katsoa myöhemmin.
  const [revealed, setRevealed] = useState<{ name: string; pin: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; mode: "pin" | "remove"; pin: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchEmployees(token)
      .then((users) => !cancelled && setState({ status: "done", users }))
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) return onExpired();
        setState({ status: "error", message: (err as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [token, onExpired]);

  if (state.status === "loading") {
    return (
      <ul className="product-list" aria-hidden="true">
        {[0, 1].map((i) => (
          <li key={i} className="skeleton skeleton-row" />
        ))}
      </ul>
    );
  }

  if (state.status === "error") return <p className="empty empty-error">{state.message}</p>;

  const { users } = state;

  /** Ajaa tallennuksen ja näyttää virheen lomakkeella. Palauttaa true, jos tallennus onnistui. */
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onExpired();
      else setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !PIN_PATTERN.test(pin) || busy) return;
    await run(async () => {
      const user = await addEmployee(token, name, pin);
      setState({ status: "done", users: [...users, user] });
      setRevealed({ name: user.name, pin });
      setName("");
      setPin("");
    });
  };

  const changePin = async (user: Employee, newPin: string) => {
    const ok = await run(async () => {
      await setEmployeePin(token, user.id, newPin);
      setRevealed({ name: user.name, pin: newPin });
    });
    if (ok) setEditing(null);
  };

  const remove = async (user: Employee) => {
    const ok = await run(async () => {
      await removeEmployee(token, user.id);
      setState({ status: "done", users: users.filter((u) => u.id !== user.id) });
    });
    if (ok) setEditing(null);
  };

  return (
    <>
      <h2 className="section-title">Työntekijät</h2>

      {revealed && (
        <div className="pin-reveal" role="status">
          <span>
            Anna tämä PIN-koodi henkilölle <b>{revealed.name}</b>
          </span>
          <strong>{revealed.pin}</strong>
          <span className="result-note">Koodia ei voi katsoa myöhemmin, mutta sen voi vaihtaa.</span>
          <button className="button button-secondary" onClick={() => setRevealed(null)}>
            Selvä
          </button>
        </div>
      )}

      {users.length === 0 ? (
        <p className="empty">
          Ei vielä työntekijöitä. Lisää jokaiselle oma PIN-koodi, niin hintaeroilmoituksista näkee, kuka ne teki.
        </p>
      ) : (
        <ul className="product-list">
          {users.map((user) => {
            const edit = editing?.id === user.id ? editing : null;
            return (
              <li key={user.id} className="user-item">
                <span className="product-text">
                  <span className="product-name">{user.name}</span>
                  <span className="reporter">Lisätty {new Date(user.createdAt).toLocaleDateString("fi-FI")}</span>
                </span>

                {!edit && (
                  <div className="button-row">
                    <button
                      className="button button-secondary"
                      onClick={() => {
                        setError(null);
                        setEditing({ id: user.id, mode: "pin", pin: "" });
                      }}
                    >
                      Vaihda PIN
                    </button>
                    <button
                      className="button button-secondary"
                      onClick={() => {
                        setError(null);
                        setEditing({ id: user.id, mode: "remove", pin: "" });
                      }}
                    >
                      Poista
                    </button>
                  </div>
                )}

                {edit?.mode === "pin" && (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (PIN_PATTERN.test(edit.pin) && !busy) void changePin(user, edit.pin);
                    }}
                  >
                    <label className="field-label" htmlFor={`pin-${user.id}`}>
                      Uusi PIN-koodi
                    </label>
                    <PinField
                      id={`pin-${user.id}`}
                      value={edit.pin}
                      onChange={(value) => setEditing({ ...edit, pin: value })}
                    />
                    {error && <p className="message message-error">{error}</p>}
                    <div className="button-row">
                      <button type="button" className="button button-quiet" onClick={() => setEditing(null)}>
                        Peruuta
                      </button>
                      <button
                        type="submit"
                        className="button button-primary"
                        disabled={!PIN_PATTERN.test(edit.pin) || busy}
                      >
                        Tallenna
                      </button>
                    </div>
                  </form>
                )}

                {edit?.mode === "remove" && (
                  <div role="alertdialog" aria-label={`Poista ${user.name}`}>
                    <p className="result-note">
                      Poistetaanko {user.name}? Hän ei voi enää kirjautua. Hänen tekemänsä ilmoitukset säilyvät.
                    </p>
                    {error && <p className="message message-error">{error}</p>}
                    <div className="button-row">
                      <button className="button button-quiet" onClick={() => setEditing(null)}>
                        Peruuta
                      </button>
                      <button className="button button-danger" onClick={() => remove(user)} disabled={busy}>
                        Poista
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <form className="user-form" onSubmit={add}>
        <h2 className="section-title">Lisää työntekijä</h2>
        <label className="field-label" htmlFor="user-name">
          Nimi
        </label>
        <input
          id="user-name"
          className="text-input"
          type="text"
          maxLength={40}
          autoComplete="off"
          placeholder="Esim. Matti"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label className="field-label" htmlFor="user-pin">
          PIN-koodi
        </label>
        <PinField id="user-pin" value={pin} onChange={setPin} />
        <p className={error && !editing ? "message message-error" : "message"} role="status">
          {error && !editing ? error : ""}
        </p>
        <button type="submit" className="button button-primary" disabled={!name.trim() || !PIN_PATTERN.test(pin) || busy}>
          {busy && !editing ? "Tallennetaan…" : "Lisää työntekijä"}
        </button>
      </form>
    </>
  );
}
