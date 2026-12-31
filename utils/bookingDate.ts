import { format } from 'date-fns';

/**
 * The day of an appointment, for display.
 *
 * It is stored as midnight UTC. Read as an ordinary date it becomes the evening
 * before anywhere in the United States, so every booking showed a day early.
 */
export const bookingDay = (stored: string): Date => {
  const [y, m, d] = stored.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const formatBookingDay = (stored: string, pattern = 'EEE, MMM d, yyyy') => format(bookingDay(stored), pattern);

/** "14:30" becomes "2:30 PM". */
export const formatSlot = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
