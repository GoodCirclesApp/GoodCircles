/**
 * Central time, wherever the server happens to run.
 *
 * The server's clock is UTC. Appointments, business hours and "paid on Mondays"
 * are all local to the merchant, so arithmetic on the server clock was up to six
 * hours out: a 9 AM block did not block 9 AM, and a Sunday evening sale fell
 * into the next pay week. When Good Circles opens beyond Central time this
 * becomes a property of the merchant.
 */
export const LAUNCH_TIME_ZONE = 'America/Chicago';

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: LAUNCH_TIME_ZONE, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

const read = (d: Date) => Object.fromEntries(parts.formatToParts(d).map(p => [p.type, p.value])) as Record<string, string>;

/** The local calendar day, as YYYY-MM-DD. */
export const localDay = (d: Date): string => { const p = read(d); return `${p.year}-${p.month}-${p.day}`; };

/** The exact moment of a local day and HH:mm, correct either side of a clock change. */
export const localInstant = (day: string, time: string): Date => {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = read(new Date(guess));
    guess += wanted - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
  }
  return new Date(guess);
};

/** Calendar arithmetic on a day, with no clock involved. */
export const addDaysTo = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** 0 is Sunday. */
export const weekdayOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Bookings store their day as midnight UTC; this reads the day back out. */
export const storedDay = (d: Date): string => d.toISOString().slice(0, 10);

/** "Tue, Jan 5 at 2:30 PM" */
export const describeAppointment = (day: string, time: string): string => {
  const [h, m] = time.split(':').map(Number);
  const date = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  return `${date} at ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
