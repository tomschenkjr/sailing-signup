import { useId } from 'react';

// #64: passengers' tiers (1, 2, 3). Only captains ever load or see them.
export const TIERS = [1, 2, 3] as const;
export type Tier = (typeof TIERS)[number];

export function TierBadge({ tier }: { tier: number | null | undefined }) {
  if (!tier) return null;
  return <span className="captain-tier" title="Only captains see tiers">Tier {tier}</span>;
}

/** A compact tier picker with its own visible label, for approval and member rows. */
export function TierSelect({ value, onChange, disabled, who }: {
  value: number | null; onChange: (tier: Tier) => void; disabled?: boolean; who: string;
}) {
  const id = useId();
  return (
    <span className="captain-tier-select">
      <label htmlFor={id}>Tier</label>
      <select id={id} value={value ?? ''} disabled={disabled} aria-label={`Tier for ${who}`}
        onChange={(e) => onChange(Number(e.target.value) as Tier)}>
        {value === null && <option value="" disabled>Pick…</option>}
        {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
    </span>
  );
}
