/**
 * Excel 1900 date-system conversion helpers.
 *
 * Excel serials count the nonexistent 1900-02-29 as serial 60. The conversion
 * below treats 1900 as a leap year only for serial/date-part conversion, while
 * `utcDateToSerial1900` maps real JavaScript dates onto the corresponding
 * Excel serials.
 */

export interface ExcelDateParts {
  year: number;
  month: number;
  day: number;
}

/** Excel's maximum worksheet date serial: 9999-12-31. */
export const MAX_EXCEL_1900_SERIAL = 2958465;

const DAYS_BEFORE_MONTH = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

function floorDiv(n: number, d: number): number {
  return Math.floor(n / d);
}

function mod(n: number, d: number): number {
  return ((n % d) + d) % d;
}

function isGregorianLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Leap rule of Excel's fictional 1900 date calendar. */
export function isExcel1900LeapYear(year: number): boolean {
  return year === 1900 || isGregorianLeapYear(year);
}

export function daysInExcel1900Month(year: number, month: number): number {
  if (month === 2) return isExcel1900LeapYear(year) ? 29 : 28;
  return [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

function daysBeforeGregorianYear(year: number): number {
  const n = year - 1;
  return 365 * n + floorDiv(n, 4) - floorDiv(n, 100) + floorDiv(n, 400);
}

function daysBeforeExcelYear(year: number): number {
  const real = daysBeforeGregorianYear(year) - daysBeforeGregorianYear(1900);
  // Dates after 1900 inherit the one extra fictional day in 1900.
  return real + (year > 1900 ? 1 : 0);
}

function daysBeforeExcelMonth(year: number, month: number): number {
  let days = DAYS_BEFORE_MONTH[month - 1] ?? 0;
  if (month > 2 && isExcel1900LeapYear(year)) days++;
  return days;
}

function firstSerialOfYear(year: number): number {
  return 1 + daysBeforeExcelYear(year);
}

function firstSerialOfMonth(year: number, month: number): number {
  return firstSerialOfYear(year) + daysBeforeExcelMonth(year, month);
}

/**
 * Converts DATE-style year/month/day components to an Excel 1900 serial.
 * Month and day may overflow/underflow as they do in Excel. Returns null for
 * years outside Excel's valid DATE range.
 */
export function serialFromDateParts1900(year: number, month: number, day: number): number | null {
  let y = Math.trunc(year);
  const m = Math.trunc(month);
  const d = Math.trunc(day);

  // Excel DATE adds 1900 to year values 0 through 1899.
  if (y >= 0 && y < 1900) y += 1900;
  if (y < 0 || y >= 10000) return null;

  const monthIndex = (y - 1900) * 12 + (m - 1);
  const normalizedYear = 1900 + floorDiv(monthIndex, 12);
  const normalizedMonth = mod(monthIndex, 12) + 1;
  if (normalizedYear < 0 || normalizedYear >= 10000) return null;

  const serial = firstSerialOfMonth(normalizedYear, normalizedMonth) + (d - 1);
  return serial >= 0 && serial <= MAX_EXCEL_1900_SERIAL ? serial : null;
}

/** Converts an Excel 1900 serial to year/month/day in Excel's fictional calendar. */
export function serialToDateParts1900(serial: number): ExcelDateParts | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > MAX_EXCEL_1900_SERIAL) return null;
  let s = Math.floor(serial);
  let year = 1900 + Math.floor((s - 1) / 365.2425);

  while (s < firstSerialOfYear(year)) year--;
  while (s >= firstSerialOfYear(year + 1)) year++;

  let dayOfYear = s - firstSerialOfYear(year) + 1;
  let month = 1;
  while (month < 12) {
    const dim = daysInExcel1900Month(year, month);
    if (dayOfYear <= dim) break;
    dayOfYear -= dim;
    month++;
  }
  return { year, month, day: dayOfYear };
}

/** Converts a real UTC calendar date to the corresponding Excel 1900 serial. */
export function utcDateToSerial1900(date: Date): number {
  const dayMs = 86400000;
  const serial = Math.floor((date.getTime() - Date.UTC(1900, 0, 1)) / dayMs) + 1;
  return date.getTime() >= Date.UTC(1900, 2, 1) ? serial + 1 : serial;
}

/**
 * Weekday as Excel's serial-linear 1900 system, 0=Sunday through 6=Saturday.
 * This intentionally preserves the pre-1900-03-01 weekday compatibility bug.
 */
export function excel1900Weekday(serial: number): number {
  return mod(Math.floor(serial) + 6, 7);
}

/** Serial for the Unix epoch in the Excel 1900 system. */
export const UNIX_EPOCH_SERIAL_1900 = 25569;
