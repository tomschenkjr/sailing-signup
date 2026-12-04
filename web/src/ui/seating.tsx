import type { ReactNode } from 'react';

const seatLabels = {
  captain: 'Captain',
  passenger: 'Passenger',
  guest: 'Guest',
  held: 'Held',
  open: 'Open',
  you: 'You',
};

type SeatKind = Exclude<keyof typeof seatLabels, 'you'>;
type Seat = { kind: SeatKind; you?: boolean };

export function SeatStrip({ seats, onDark = false, showLegend = false }: {
  seats: readonly Seat[];
  onDark?: boolean;
  showLegend?: boolean;
}) {
  const capacity = 12;
  return (
    <div className={onDark ? 'seating seating-dark' : 'seating'}>
      <ol className="seat-strip" role="list" aria-label="12 seats">
        {Array.from({ length: capacity }, (_, index) => {
          const { kind, you } = seats[index] ?? { kind: 'open' };
          return (
            <li key={index} className={`seat seat-${you ? 'you' : kind}`}>
              <span className="sr-only">{seatLabels[kind]}{you ? ' (you)' : ''}</span>
              {you && <span aria-hidden="true">✓</span>}
            </li>
          );
        })}
      </ol>
      {showLegend && (
        <ul className="seat-legend" role="list" aria-label="Seat legend">
          {Object.entries(seatLabels).map(([kind, label]) => (
            <li key={kind}><span aria-hidden="true" className={`seat seat-${kind}`} />{label}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Avatar({ name, variant = 'passenger', size = 'medium' }: {
  name: string;
  variant?: 'captain' | 'passenger' | 'guest' | 'you';
  size?: 'small' | 'medium' | 'large';
}) {
  const initials = name.trim().split(/\s+/).slice(0, 2)
    .map((part) => Array.from(part)[0] ?? '').join('').toUpperCase();
  return <span aria-hidden="true" className={`avatar avatar-${variant} avatar-${size}`}>{initials || '?'}</span>;
}

export function StatusBadge({ tone, children }: { tone: 'good' | 'calm' | 'warn'; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
