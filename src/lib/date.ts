/**
 * Formats a Date object as YYYY-MM-DD using local calendar fields
 * (avoids UTC day-shift issues from Date.prototype.toISOString()).
 */
export function formatLocalYYYYMMDD(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
