import { useState } from 'react';
import { ChipInput, Section } from '../components';
import { AppFrame } from './AppFrame';
import { Button, FormField, ToggleChip, ToggleSwitch } from './controls';
import { Avatar, SeatStrip, StatusBadge } from './seating';
import './foundation-gallery.css';

const sampleSeats = [
  { kind: 'captain' }, { kind: 'captain' }, { kind: 'captain' },
  { kind: 'passenger', you: true }, { kind: 'passenger' }, { kind: 'passenger' },
  { kind: 'guest' }, { kind: 'guest' }, { kind: 'held' },
] as const;

export default function FoundationGallery() {
  const [captain, setCaptain] = useState(true);
  const [selected, setSelected] = useState(false);
  const [reminders, setReminders] = useState(false);
  const [chips, setChips] = useState(['Water', 'Snacks']);

  return (
    <AppFrame activePath="/" isCaptain={captain}>
      <div className="foundation-gallery">
        <h1>Yacht Club components</h1>
        <div className="foundation-examples">
          <Section title="Buttons and chips">
            <div className="row wrap gap-s">
              <Button>Save changes</Button>
              <Button variant="secondary">Edit sail</Button>
              <Button variant="ghost">View sail</Button>
              <Button variant="destructive">Remove</Button>
              <Button disabled>Unavailable</Button>
              <Button busy>Saving…</Button>
            </div>
            <div className="row wrap gap-s">
              <ToggleChip selected={selected} onClick={() => setSelected(!selected)}>My sails</ToggleChip>
              <ToggleChip selected disabled>All sails</ToggleChip>
            </div>
            <ChipInput chips={chips} onChange={setChips} placeholder="What to bring" />
          </Section>
          <Section title="Form fields">
            <FormField label="Sail name" hint="Visible to all approved members.">
              {(props) => <input {...props} defaultValue="Saturday sail" />}
            </FormField>
            <FormField label="Special event">
              {(props) => <select {...props}><option>None</option><option>Fireworks</option></select>}
            </FormField>
            <FormField label="Notes">
              {(props) => <textarea {...props} rows={2} placeholder="Add details for passengers" />}
            </FormField>
            <ToggleSwitch checked={reminders} onChange={(event) => setReminders(event.target.checked)}>Email members</ToggleSwitch>
            <ToggleSwitch checked={captain} onChange={(event) => setCaptain(event.target.checked)}>Show captain navigation</ToggleSwitch>
            <ToggleSwitch disabled>Unavailable setting</ToggleSwitch>
          </Section>
          <Section title="Seat strips">
            <SeatStrip seats={sampleSeats} showLegend />
            <SeatStrip seats={sampleSeats} onDark showLegend />
          </Section>
          <Section title="Avatars and statuses" right={<a className="link" href="https://github.com/tomschenkjr/sailing-signup/blob/redesign/docs/design/README.md">Design reference</a>}>
            <div className="row wrap gap-s">
              <span className="row gap-s"><Avatar name="Tom" variant="captain" />Tom</span>
              <span className="row gap-s"><Avatar name="Sam" size="small" />Sam</span>
              <span className="row gap-s"><Avatar name="Alex" variant="guest" />Alex</span>
              <span className="row gap-s"><Avatar name="Priya" variant="you" size="large" />Priya</span>
            </div>
            <div className="row wrap gap-s">
              <StatusBadge tone="good">Confirmed</StatusBadge>
              <StatusBadge tone="calm">Waitlisted</StatusBadge>
              <StatusBadge tone="warn">Cancelled</StatusBadge>
            </div>
          </Section>
        </div>
      </div>
    </AppFrame>
  );
}
