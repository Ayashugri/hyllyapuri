// Päivämäärät lasketaan Suomen ajassa, jotta "tänään" vaihtuu keskiyöllä myymälän kellon mukaan.

const isoInFinland = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Helsinki",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Tämä päivä muodossa VVVV-KK-PP. */
export const todayIso = () => isoInFinland.format(new Date());

/** Päivämäärä, joka on `days` päivän päässä tästä päivästä, muodossa VVVV-KK-PP. */
export function addDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Montako päivää päivämäärään on (0 = tänään, negatiivinen = mennyt). */
export const daysUntil = (iso: string) =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / 86_400_000);

/** "18.10.2026" */
export const formatDate = (iso: string) => {
  const [year, month, day] = iso.split("-");
  return `${Number(day)}.${Number(month)}.${year}`;
};

/** "Tänään", "Huomenna", "3 päivää", "Vanhentunut 2 pv sitten" */
export function describeDays(days: number) {
  if (days < -1) return `Vanhentunut ${-days} pv sitten`;
  if (days === -1) return "Vanhentunut eilen";
  if (days === 0) return "Tänään";
  if (days === 1) return "Huomenna";
  return `${days} päivää`;
}
