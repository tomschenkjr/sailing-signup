// Profile setup (#63): the steps, where to resume, and the small rules around them.
import type { Profile, Seasickness, SailingExperience } from './types';

export const SETUP_STEPS = ['About you', 'Sailing', 'Food & drink', 'On the water', 'Music', 'Alerts'] as const;
/** 0 is the welcome screen, 1–6 the questions, 7 the final welcome. */
export const LAST_STEP = SETUP_STEPS.length + 1;

const STEP_KEY = 'setup-step';
const SKIP_KEY = 'setup-skipped';

export const clampStep = (n: number) => (Number.isInteger(n) ? Math.min(Math.max(n, 0), LAST_STEP) : 0);

export function savedStep(): number {
  try { return clampStep(Number(sessionStorage.getItem(STEP_KEY) ?? 0)); } catch { return 0; }
}
export function saveStep(step: number) {
  try { sessionStorage.setItem(STEP_KEY, String(clampStep(step))); } catch { /* private mode: not remembered */ }
}
export function skippedThisSession(): boolean {
  try { return sessionStorage.getItem(SKIP_KEY) === '1'; } catch { return false; }
}
export function skipSetup() {
  try { sessionStorage.setItem(SKIP_KEY, '1'); } catch { /* private mode */ }
}
export function resetSetupSession() {
  try { sessionStorage.removeItem(SKIP_KEY); sessionStorage.removeItem(STEP_KEY); } catch { /* private mode */ }
}

export const needsSetup = (profile: Pick<Profile, 'status' | 'setup_completed_at'> | null) =>
  profile?.status === 'approved' && !profile.setup_completed_at;

/** Approved members who haven't finished are sent to the flow when they land on the sails list. */
export function shouldStartSetup(profile: Pick<Profile, 'status' | 'setup_completed_at'> | null, route: string[], skipped: boolean) {
  return needsSetup(profile) && !skipped && (route.length === 0 || route[0] === 'sails');
}

/** "No restrictions" clears the food picks and leaves everything else the person picked. */
export function toggleOption(picked: Set<string>, id: string): Set<string> {
  const next = new Set(picked);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}
export function clearFood(picked: Set<string>, foodIds: string[]): Set<string> {
  const food = new Set(foodIds);
  return new Set([...picked].filter((id) => !food.has(id)));
}

export const EXPERIENCE_CHOICES: { value: SailingExperience; title: string; hint: string }[] = [
  { value: 'never', title: 'Never: this is my first time', hint: 'We’ll show you around before we leave the dock.' },
  { value: 'a_few', title: 'A few times', hint: 'Happy to sit back and enjoy the ride.' },
  { value: 'regular', title: 'Regularly', hint: 'Comfortable moving around a boat.' },
  { value: 'crew', title: 'I can crew', hint: 'Lines, winches, tacking: put me to work.' },
];
export const SEASICKNESS_CHOICES: { value: Seasickness; title: string; hint?: string }[] = [
  { value: 'never', title: 'I never get seasick' },
  { value: 'sometimes', title: 'Sometimes, on rough days', hint: 'We’ll mention it when waves are over 3 ft.' },
  { value: 'often', title: 'Often', hint: 'We’ll give you a heads-up and a spot with a view of the horizon.' },
  { value: 'unsure', title: 'Not sure yet' },
];

/** Counts for the captains' heads-up list on a sail. */
export function setupHeadsUp(answers: Pick<Profile, 'sailing_experience' | 'seasickness' | 'dietary_note'>[]): string[] {
  const n = (f: (a: (typeof answers)[number]) => boolean) => answers.filter(f).length;
  const out: string[] = [];
  const first = n((a) => a.sailing_experience === 'never');
  const often = n((a) => a.seasickness === 'often');
  const sometimes = n((a) => a.seasickness === 'sometimes');
  const notes = n((a) => Boolean(a.dietary_note?.trim()));
  if (first) out.push(`${first} first-time sailor${first === 1 ? '' : 's'}`);
  if (often) out.push(`${often} seasick: often`);
  if (sometimes) out.push(`${sometimes} seasick: sometimes`);
  if (notes) out.push(`${notes} allergy note${notes === 1 ? '' : 's'}`);
  return out;
}
