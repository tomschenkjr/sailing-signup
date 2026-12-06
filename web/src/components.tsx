import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Forecast } from './lib/types';
import { fmtStamp } from './lib/format';
import { RemovableChip } from './ui/controls';
import { StatusBadge } from './ui/seating';
import { useSession } from './lib/session';
import { needsSetup } from './lib/setup';
import './styles/setup.css';

/** Conditions are only shown within a day of the sail; marine forecasts change too much before that. */
const WINDOW_MS = 24 * 3600_000;
const inWindow = (startsAt: string) => new Date(startsAt).getTime() - Date.now() <= WINDOW_MS;
const usable = (startsAt: string, f?: Forecast | null) =>
  inWindow(startsAt) && f && Date.now() - new Date(f.fetched_at).getTime() < 6 * 3600_000 ? f : null;

export function WeatherBadge({ startsAt, f }: { startsAt: string; f?: Forecast | null }) {
  if (!inWindow(startsAt)) return <span className="badge muted">Weather: check day before</span>;
  const cur = usable(startsAt, f);
  if (!cur) return <span className="badge muted">Weather coming soon</span>;
  const cls = cur.flags.includes('might be bumpy') ? 'warn' : cur.flags.includes('likely motoring') ? 'calm' : 'good';
  return <StatusBadge tone={cls}>{cur.verdict}</StatusBadge>;
}

export function WeatherPanel({ startsAt, f }: { startsAt: string; f?: Forecast | null }) {
  if (!inWindow(startsAt)) {
    return <p className="muted small">Lake conditions change too much to call early. Check back within a day of the sail
      for wind, waves and whether it looks like good sailing or motoring.</p>;
  }
  const cur = usable(startsAt, f);
  if (!cur) return <p className="muted small">Conditions will show up here shortly.</p>;
  return (
    <div className="stack-s">
      {cur.alerts && <div className="error"><span>⚠️ {cur.alerts}</span></div>}
      <div className="row wrap gap-s"><WeatherBadge startsAt={startsAt} f={cur} />
        {cur.short_forecast && <span className="small">{cur.short_forecast}</span>}</div>
      <div className="weather">
        <div><strong>{cur.temp_f !== null ? `${Math.round(cur.temp_f)}°F` : '—'}</strong><span>Air</span></div>
        <div><strong>{cur.wind_text ?? '—'}</strong><span>Wind{cur.gust_kt ? `, gusts ${cur.gust_kt} kt` : ''}</span></div>
        <div><strong>{cur.waves_text ?? '—'}</strong><span>Waves</span></div>
      </div>
      <p className="muted small">Nearshore marine forecast + hourly weather for Monroe Harbor · updated {fmtStamp(cur.fetched_at)}</p>
    </div>
  );
}

export function ErrorNote({ error, onClose }: { error: string | null; onClose: () => void }) {
  if (!error) return null;
  return <div className="error" role="alert"><span>{error}</span><button className="link" onClick={onClose}>Dismiss</button></div>;
}

/** Load data, expose reload, and wrap actions so errors show in one place. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => load().then(setData).catch((e) => setError(e.message)), deps);
  useEffect(() => { reload(); }, [reload]);
  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [reload]);
  return { data, error, setError, busy, reload, act };
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="card">
      <div className="section-head"><h3>{title}</h3>{right}</div>
      {children}
    </section>
  );
}

/** Type a word or phrase and press Enter (or comma) to make it a chip. */
export function ChipInput({ chips, onChange, placeholder }: {
  chips: string[]; onChange: (next: string[]) => void; placeholder?: string;
}) {
  const [text, setText] = useState('');
  const add = (value = text) => {
    const v = value.trim().replace(/,$/, '').trim();
    if (v && !chips.some((c) => c.toLowerCase() === v.toLowerCase())) onChange([...chips, v]);
    setText('');
  };
  return (
    <div className="chip-input">
      {chips.map((c) => (
        <RemovableChip key={c} label={c} onRemove={() => onChange(chips.filter((x) => x !== c))} />
      ))}
      <input
        value={text}
        placeholder={chips.length ? 'Add another…' : placeholder}
        onChange={(e) => {
          const value = e.target.value;
          if (value.endsWith(',')) add(value); else setText(value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); add(); }
          if (e.key === 'Backspace' && !text && chips.length) onChange(chips.slice(0, -1));
        }}
        onBlur={() => add()}
      />
    </div>
  );
}

/** A list captains can add to, rename and delete from (special events, preference options). */
export function EditableList({ items, onAdd, onRename, onDelete, busy, addLabel, deleteWarning }: {
  items: { id: string; label: string }[];
  onAdd: (label: string) => void;
  onRename: (id: string, label: string) => void;
  onDelete: (id: string) => void;
  busy: boolean;
  addLabel: string;
  deleteWarning?: (label: string) => string;
}) {
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  return (
    <div className="stack-s">
      <ul className="list">
        {items.map((it) => (
          <li key={it.id} className="row between">
            {editing === it.id ? (
              <form className="row gap-s grow" onSubmit={(e) => {
                e.preventDefault();
                if (draft.trim() && draft.trim() !== it.label) onRename(it.id, draft.trim());
                setEditing(null);
              }}>
                <input className="grow" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} />
                <button className="small-btn" disabled={busy}>Save</button>
                <button type="button" className="small-btn link" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <span>{it.label}</span>
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() => { setEditing(it.id); setDraft(it.label); }}>Rename</button>
                  <button className="small-btn link" disabled={busy} onClick={() =>
                    (!deleteWarning || confirm(deleteWarning(it.label))) && onDelete(it.id)}>Delete</button>
                </span>
              </>
            )}
          </li>
        ))}
        {items.length === 0 && <li className="muted small">Nothing on the list yet.</li>}
      </ul>
      <form className="row gap-s" onSubmit={(e) => { e.preventDefault(); if (adding.trim()) { onAdd(adding.trim()); setAdding(''); } }}>
        <input className="grow" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={addLabel} />
        <button className="secondary" disabled={busy || !adding.trim()}>Add</button>
      </form>
    </div>
  );
}

/** One announcement or sail message, with Edit (author) and Delete (author or captain). */
export function MessageItem({ m, authorName, canEdit, canDelete, busy, onEdit, onDelete }: {
  m: { id: string; body: string; created_at: string; edited_at: string | null };
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  busy: boolean;
  onEdit: (body: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  return (
    <div className="stack-s">
      <div className="row between wrap">
        <span className="small muted">{authorName} · {fmtStamp(m.created_at)}{m.edited_at && ' · edited'}</span>
        {!editing && (canEdit || canDelete) && (
          <span className="row gap-s">
            {canEdit && <button className="small-btn link" disabled={busy} onClick={() => { setDraft(m.body); setEditing(true); }}>Edit</button>}
            {canDelete && <button className="small-btn link" disabled={busy}
              onClick={() => confirm('Delete this message? This can’t be undone.') && onDelete()}>Delete</button>}
          </span>
        )}
      </div>
      {editing ? (
        <form className="stack-s" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { onEdit(draft); setEditing(false); } }}>
          <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <p className="muted small m0">Edits don’t send a new email.</p>
          <div className="row gap-s">
            <button className="small-btn primary" disabled={busy || !draft.trim()}>Save</button>
            <button type="button" className="small-btn link" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      ) : <div className="pre">{m.body}</div>}
    </div>
  );
}

/** #63: a slim reminder on Sails and Profile until the setup flow is finished. */
export function SetupBanner() {
  const { profile } = useSession();
  if (!needsSetup(profile)) return null;
  return (
    <div className="setup-banner" role="note">
      <span>Finish setting up your profile</span>
      <a href="#/setup">Continue setup →</a>
    </div>
  );
}
