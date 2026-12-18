const KG_TO_LB = 2.2046226218;

export function isImperial(unitSystem) {
  return unitSystem === "imperial";
}

export function weightToDisplay(kg, unitSystem) {
  if (kg === null || kg === undefined) return null;
  const val = isImperial(unitSystem) ? kg * KG_TO_LB : kg;
  return Number(val.toFixed(1));
}

export function weightFromInput(val, unitSystem) {
  const num = Number(val);
  if (!Number.isFinite(num)) return NaN;
  return isImperial(unitSystem) ? num / KG_TO_LB : num;
}

export function weightUnit(unitSystem) {
  return isImperial(unitSystem) ? "lbs" : "kg";
}

export function formatWeight(kg, unitSystem) {
  if (kg === null || kg === undefined) return "—";
  return `${weightToDisplay(kg, unitSystem)} ${weightUnit(unitSystem)}`;
}

export function formatSignedWeight(kg, unitSystem) {
  if (kg === null || kg === undefined) return "—";
  const d = weightToDisplay(kg, unitSystem);
  const sign = d > 0 ? "+" : "";
  return `${sign}${d} ${weightUnit(unitSystem)}`;
}

export function cmToFtIn(cm) {
  const totalIn = cm / 2.54;
  const ft = Math.floor(totalIn / 12);
  const inches = Number((totalIn - ft * 12).toFixed(1));
  return { ft, inches };
}

export function ftInToCm(ft, inches) {
  return Number((((Number(ft) || 0) * 12 + (Number(inches) || 0)) * 2.54).toFixed(1));
}

export function todayLocalDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}
