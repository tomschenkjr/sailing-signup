const TZ = 'America/Chicago';

export const fmtDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });

export const fmtRange = (start: string, end: string) => `${fmtDay(start)} · ${fmtTime(start)}–${fmtTime(end)}`;

export const fmtStamp = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** ISO -> value for <input type="datetime-local"> in the browser's zone. */
export function toLocalInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const displayName = (m?: { full_name?: string | null; email?: string | null } | null) =>
  (m?.full_name && m.full_name.trim()) || m?.email || 'Someone';

// #60: sign-ups close at the lock time; only captains add people after that.
export const signupsClosed = (locksAt: string, now: Date = new Date()) => new Date(locksAt).getTime() <= now.getTime();

export const LOCK_CHOICES = [0, 1, 2, 3, 6, 12, 24, 48];

/** #75: true while a passenger's signup window (from `my_signup_opens_at`) is still in the future. */
export const signupNotOpen = (opensAt: string | null | undefined, now: Date = new Date()) =>
  Boolean(opensAt) && new Date(opensAt!).getTime() > now.getTime();
