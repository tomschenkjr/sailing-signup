import { useState, type ReactNode } from 'react';
import { Section } from '../components';
import { displayName, fmtDay, fmtStamp } from '../lib/format';
import { rpc } from '../lib/supabase';
import type { Member, Profile, Sail, Signup } from '../lib/types';
import { Button, FormField } from '../ui/controls';
import { Avatar, SeatStrip } from '../ui/seating';
import { TierBadge } from './Tiers';
import { setupHeadsUp } from '../lib/setup';

/** What a member said in profile setup (#63). */
export type SetupAnswers = Pick<Profile, 'id' | 'sailing_experience' | 'seasickness' | 'dietary_note'>;

interface CaptainSailManagementProps {
  sail: Sail;
  crew: string[];
  confirmed: Signup[];
  waitlist: Signup[];
  members: Map<string, Member>;
  allMembers: Member[];
  prefsByUser: Map<string, string[]>;
  answers: Map<string, SetupAnswers>;
  guestNotes: Map<string, string | null>;
  tiers: Map<string, number>;   // #64
  me: string;
  busy: boolean;
  act: (run: () => Promise<unknown>) => Promise<void>;
  windows: { tier2_at: string; tier3_at: string } | null;   // #75: set only while some passengers still wait
  children: ReactNode;
}

export default function CaptainSailManagement({
  sail, crew, confirmed, waitlist, members, allMembers, prefsByUser, answers, guestNotes, tiers, me, busy, act, windows, children,
}: CaptainSailManagementProps) {
  const [fillWith, setFillWith] = useState('');
  const [addCaptain, setAddCaptain] = useState('');
  const cancelled = sail.status === 'cancelled';
  const name = (id: string | null) => (id ? displayName(members.get(id)) : 'Former member');
  // #27: a captain leaving takes their guests along.
  const guestsOf = (id: string) => [...confirmed, ...waitlist].filter((signup) => signup.host_user_id === id).length;
  const leaveWarning = (id: string) => {
    const n = guestsOf(id);
    return n ? ` ${id === me ? 'Your' : 'Their'} ${n === 1 ? 'guest is' : `${n} guests are`} removed too.` : '';
  };
  const who = (signup: Signup) => signup.guest_name ?? name(signup.user_id);
  const guestCount = confirmed.filter((signup) => signup.guest_name).length;
  const open = Math.max(0, sail.passenger_capacity - sail.confirmed_count);
  const captainsNotAboard = allMembers.filter((member) => member.role === 'captain' && !crew.includes(member.id));
  const fillCandidates = allMembers.filter((member) =>
    !crew.includes(member.id) && !confirmed.some((signup) => signup.user_id === member.id));
  const firstWaiting = waitlist[0];
  const noteCount = confirmed.filter((signup) => signup.guest_name && guestNotes.get(signup.id)).length;
  const preferenceCounts = new Map<string, number>();
  for (const signup of confirmed) {
    for (const label of (signup.user_id ? prefsByUser.get(signup.user_id) ?? [] : [])) {
      preferenceCounts.set(label, (preferenceCounts.get(label) ?? 0) + 1);
    }
  }
  const headsUp = [...preferenceCounts.entries()].sort((a, b) => b[1] - a[1]).map(([label, count]) => `${count} ${label.toLowerCase()}`);
  headsUp.push(...setupHeadsUp(confirmed.flatMap((signup) => {
    const a = signup.user_id ? answers.get(signup.user_id) : undefined;
    return a ? [a] : [];
  })));
  if (noteCount) headsUp.push(`${noteCount} guest note${noteCount === 1 ? '' : 's'}`);

  const counts = [
    ['Captains', crew.length],
    ['Passengers', confirmed.length - guestCount],
    ['Guests', guestCount],
    ['Held', sail.held_seats],
    ['Open', open],
  ] as const;
  const seats = [
    ...crew.map((id) => ({ kind: 'captain' as const, you: id === me })),
    ...confirmed.filter((signup) => !signup.guest_name).map((signup) => ({ kind: 'passenger' as const, you: signup.user_id === me })),
    ...Array.from({ length: guestCount }, () => ({ kind: 'guest' as const })),
    ...Array.from({ length: sail.held_seats }, () => ({ kind: 'held' as const })),
  ];

  const changeCaptain = (id: string, aboard: boolean) => act(() => rpc('set_captain_aboard', {
    p_sail: sail.id, p_captain: id, p_aboard: aboard,
  }));
  const removeSignup = (signup: Signup) => act(() => rpc(signup.guest_name ? 'remove_guest' : 'remove_signup', {
    p_signup: signup.id,
  }));

  const roster = (rows: Signup[], waiting: boolean) => (
    <table className="captain-roster-table" role="table" aria-label={waiting ? 'Waitlist' : 'Passengers and guests'}>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">Name</th>
          <th role="columnheader" scope="col">With</th>
          <th role="columnheader" scope="col">Notes</th>
          <th role="columnheader" scope="col">{waiting ? 'Waiting since' : 'Seat since'}</th>
          {!cancelled && <th role="columnheader" scope="col" className="captain-actions-heading">Actions</th>}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((signup, index) => {
          const label = who(signup);
          const guest = Boolean(signup.guest_name);
          const host = signup.host_user_id === me ? 'you' : signup.host_user_id ? name(signup.host_user_id) : 'a former member';
          const prefs = signup.user_id ? prefsByUser.get(signup.user_id) ?? [] : [];
          const note = guestNotes.get(signup.id);
          const date = waiting ? signup.created_at : signup.confirmed_at;

          return (
            <tr key={signup.id} role="row">
              <td role="cell" className="captain-roster-person">
                <div className="captain-person">
                  {waiting && <span className="captain-waitlist-position">{index + 1}<span className="sr-only"> on waitlist</span></span>}
                  <Avatar name={label} variant={signup.user_id === me ? 'you' : guest ? 'guest' : 'passenger'} />
                  <strong>{label}{signup.user_id === me && ' (you)'}</strong>
                  {signup.user_id && <TierBadge tier={tiers.get(signup.user_id)} />}
                </div>
              </td>
              <td role="cell" className="captain-roster-with muted small">
                {guest ? `Guest of ${host}` : signup.added_by && signup.added_by !== signup.user_id ? 'Invited' : <span className="captain-roster-empty">—</span>}
              </td>
              <td role="cell" className="captain-roster-notes">
                {prefs.length || note ? (
                  <div className="chips">
                    {prefs.map((pref) => <span className="chip pref" key={pref}>{pref}</span>)}
                    {note && <span className="chip pref">{note}</span>}
                  </div>
                ) : <span className="captain-roster-empty muted">—</span>}
              </td>
              <td role="cell" className="captain-roster-date muted small">
                {date ? <time dateTime={date}><span>{waiting ? 'Waiting since ' : 'Since '}</span>{fmtDay(date)}</time> : <span className="captain-roster-empty">—</span>}
              </td>
              {!cancelled && (
                <td role="cell" className="captain-roster-actions">
                  <div className="captain-actions">
                    <Button variant={waiting ? 'secondary' : 'ghost'} disabled={busy}
                      aria-label={`${waiting ? 'Move to boat' : 'Move to waitlist'}: ${label}`}
                      onClick={() => act(() => rpc(waiting ? 'move_to_boat' : 'move_to_waitlist', { p_signup: signup.id }))}>
                      {waiting ? 'Move to boat' : 'Move to waitlist'}
                    </Button>
                    <Button variant="ghost" disabled={busy} className="captain-remove" aria-label={`Remove ${label}`}
                      onClick={() => {
                        if (waiting || confirm(guest ? `Remove ${label}?` : `Remove ${label} from this sail? Any guests they brought are removed too.`)) {
                          void removeSignup(signup);
                        }
                      }}>Remove</Button>
                  </div>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div className="captain-management">
      <div className="captain-management-main">
        <div className="captain-seat-card">
          <Section title="Seats" right={<span className="muted small">{crew.length + confirmed.length} / 12 aboard</span>}>
            <SeatStrip seats={seats} />
            <dl className="captain-seat-counts">
              {counts.map(([label, count]) => (
                <div key={label} className={label === 'Held' ? 'captain-held-count' : undefined}>
                  <dt>{label}</dt><dd>{count}</dd>
                </div>
              ))}
            </dl>
            {sail.held_seats > 0 && (
              <div className="captain-held-notice">
                <p className="m0">
                  <strong>{sail.held_seats} {sail.held_seats === 1 ? 'seat' : 'seats'} held.</strong>{' '}
                  {firstWaiting
                    ? `Release a hold to give the seat to ${who(firstWaiting)}, first on the waitlist.`
                    : 'Held seats are reserved for captains to give to someone.'}
                </p>
                {!cancelled && (
                  <div className="captain-actions">
                    <FormField label="Give a held seat to">
                      {(control) => (
                        <select {...control} value={fillWith} onChange={(event) => setFillWith(event.target.value)}>
                          <option value="">Choose someone…</option>
                          {fillCandidates.map((member) => <option key={member.id} value={member.id}>{displayName(member)}</option>)}
                        </select>
                      )}
                    </FormField>
                    <Button disabled={!fillWith || busy}
                      onClick={() => act(() => rpc('fill_hold', { p_sail: sail.id, p_user: fillWith })).then(() => setFillWith(''))}>Give seat</Button>
                    <Button variant="secondary" disabled={busy} onClick={() => act(() => rpc('release_hold', { p_sail: sail.id }))}>Release a hold</Button>
                  </div>
                )}
              </div>
            )}
            {!cancelled &&
              <Button variant="secondary" disabled={busy} onClick={() => act(() => rpc('add_hold', { p_sail: sail.id }))}>Hold a seat</Button>}
          </Section>
        </div>

        <div className="captain-passengers-card">
          <Section title="Passengers & guests" right={<span className="muted small">{confirmed.length} of {sail.passenger_capacity}</span>}>
            {confirmed.length ? roster(confirmed, false) : <p className="muted small">No passengers yet.</p>}
          </Section>
        </div>
        <div className="captain-waitlist-card">
          <Section title="Waitlist" right={<span className="muted small">{waitlist.length}</span>}>
            {waitlist.length ? roster(waitlist, true) : <p className="muted small">Nobody waiting.</p>}
          </Section>
        </div>
      </div>

      <div className="captain-management-side">
        {windows && !cancelled && (
          <div className="captain-windows-card">
            <Section title="Early access">
              <p className="muted small m0">
                Tier 1 and captains can sign up now. Tier 2 opens {fmtStamp(windows.tier2_at)}; tier 3 opens {fmtStamp(windows.tier3_at)}.
              </p>
              <Button variant="secondary" disabled={busy}
                onClick={() => confirm('Open this sail to every passenger now?') && void act(() => rpc('open_sail_to_all', { p_sail: sail.id }))}>
                Open to all now
              </Button>
            </Section>
          </div>
        )}
        {headsUp.length > 0 && <div className="captain-heads-up"><strong>Heads up:</strong> {headsUp.join(' · ')}</div>}
        <div className="captain-crew-card">
          <Section title="Captains" right={<span className="muted small">{crew.length}</span>}>
            {crew.length > 0 ? (
              <ul className="captain-crew-list">
                {crew.map((id) => (
                  <li key={id}>
                    <div className="captain-person">
                      <Avatar name={name(id)} variant="captain" />
                      <strong>{name(id)}{id === me && ' (you)'}</strong>
                    </div>
                    {id !== me && !cancelled && (
                      <Button variant="ghost" className="captain-remove" disabled={busy} aria-label={`Remove captain ${name(id)}`}
                        onClick={() => confirm(`Remove ${name(id)} as a captain on this trip?${leaveWarning(id)}`) && void changeCaptain(id, false)}>×</Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p className="muted small">No captains aboard.</p>}
            {!cancelled && crew.includes(me) &&
              <Button variant="secondary" disabled={busy} onClick={() =>
                confirm(`Take yourself off as a captain? Your seat goes to the waitlist.${leaveWarning(me)}`) && void changeCaptain(me, false)}>
                I can’t make it
              </Button>}
            {!cancelled && captainsNotAboard.length > 0 && (
              <div className="captain-actions">
                <FormField label="Captain to add">
                  {(control) => (
                    <select {...control} value={addCaptain} onChange={(event) => setAddCaptain(event.target.value)}>
                      <option value="">Choose a captain…</option>
                      {captainsNotAboard.map((member) => <option key={member.id} value={member.id}>{displayName(member)}</option>)}
                    </select>
                  )}
                </FormField>
                <Button variant="secondary" disabled={!addCaptain || busy}
                  onClick={() => changeCaptain(addCaptain, true).then(() => setAddCaptain(''))}>Add captain</Button>
              </div>
            )}
          </Section>
        </div>
        {children}
      </div>
    </div>
  );
}
