import { MinusIcon, PlusIcon } from "./icons";
import { MAX_QUANTITY } from "./order";

interface Props {
  value: number;
  onChange: (value: number) => void;
  label: string;
}

/** Määrän valinta: miinus, numerokenttä ja plus. */
export function Stepper({ value, onChange, label }: Props) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(value - 1)} disabled={value <= 1} aria-label="Vähennä">
        <MinusIcon />
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        aria-label={label}
        value={value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
          onChange(digits ? Number(digits) : 1);
        }}
      />
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= MAX_QUANTITY} aria-label="Lisää">
        <PlusIcon />
      </button>
    </div>
  );
}
