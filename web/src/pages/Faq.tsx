import { supabase } from '../lib/supabase';
import { EVENT_FAQ, FAQ_SECTIONS } from '../lib/faq';
import type { EventType } from '../lib/types';
import { useLoader } from '../components';

// #17: FAQ with a section per topic and a sub-menu for each special event.
export default function Faq() {
  const { data: events } = useLoader(async () => {
    const { data } = await supabase.from('event_types').select('id, name, description').order('name');
    return (data ?? []) as EventType[];
  }, []);

  const jump = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="stack">
      <h2>FAQ</h2>
      <nav aria-label="FAQ topics" className="chips">
        {FAQ_SECTIONS.map((s) => <a key={s.id} href={`#faq-${s.id}`} className="chip" onClick={jump(`faq-${s.id}`)}>{s.title}</a>)}
        <a href="#faq-events" className="chip" onClick={jump('faq-events')}>Special events</a>
      </nav>

      {FAQ_SECTIONS.map((s) => (
        <section key={s.id} id={`faq-${s.id}`} className="card">
          <h3>{s.title}</h3>
          <dl className="faq">
            {s.items.map((it) => (
              <div key={it.q}><dt>{it.q}</dt><dd>{it.a}</dd></div>
            ))}
          </dl>
        </section>
      ))}

      <section id="faq-events" className="card">
        <h3>Special events</h3>
        {events && events.length > 1 && (
          <nav aria-label="Special events" className="chips" style={{ marginBottom: '.5rem' }}>
            {events.map((ev) => <a key={ev.id} href={`#faq-ev-${ev.id}`} className="chip" onClick={jump(`faq-ev-${ev.id}`)}>{ev.name}</a>)}
          </nav>
        )}
        {(events ?? []).map((ev) => {
          const extra = EVENT_FAQ[ev.name];
          return (
            <div key={ev.id} id={`faq-ev-${ev.id}`} className="faq-event">
              <h4>{ev.name}</h4>
              <p className="m0">{ev.description || extra?.summary || 'Details coming soon.'}</p>
              {extra && <ul>{extra.tips.map((t) => <li key={t}>{t}</li>)}</ul>}
            </div>
          );
        })}
        {events?.length === 0 && <p className="muted small">No special events on the list yet.</p>}
      </section>
    </div>
  );
}
