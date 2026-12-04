import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { EVENT_FAQ, FAQ_SECTIONS, faqHref, type FaqQuestion } from '../lib/faq';
import type { EventType } from '../lib/types';
import { ErrorNote, useLoader } from '../components';
import { Button, FormField } from '../ui/controls';
import { FaqPhotos, type FaqImage } from './FaqPhotos';
import '../styles/other.css';

interface Draft {
  id: string;
  section: string;
  question: string;
  answer: string;
}

export default function Faq({ topic, anchor }: { topic?: string; anchor?: string }) {
  const { isCaptain } = useSession();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const { data, busy, error, setError, reload, act } = useLoader(async () => {
    const [questions, events, images] = await Promise.all([
      supabase.from('faq_questions').select('id, section, anchor, question, answer').order('sort'),
      supabase.from('event_types').select('id, name, description').order('name'),
      supabase.from('faq_images').select('id, question_id, path, alt_text, caption').order('sort'),
    ]);
    const failure = questions.error ?? events.error ?? images.error;
    if (failure) throw failure;
    const byQuestion = new Map<string, FaqImage[]>();
    for (const image of (images.data ?? []) as FaqImage[]) {
      const previous = byQuestion.get(image.question_id) ?? [];
      previous.push(image);
      byQuestion.set(image.question_id, previous);
    }
    return { questions: (questions.data ?? []) as FaqQuestion[], events: (events.data ?? []) as EventType[], byQuestion };
  }, []);
  const loaded = data !== null;

  useEffect(() => {
    if (!loaded || !topic) return;
    const section = document.getElementById(`faq-${topic}`);
    const question = anchor && document.getElementById(`faq-${topic}-${anchor}`);
    if (question instanceof HTMLDetailsElement) question.open = true;
    (question || section)?.scrollIntoView({ block: 'start' });
  }, [loaded, topic, anchor]);

  const save = (entry: Draft) => act(async () => {
    await rpc('save_faq_question', {
      p_id: entry.id, p_section: entry.section, p_question: entry.question, p_answer: entry.answer,
    });
    setDraft(null);
  });
  const editingFaq = isCaptain && editing;

  return (
    <div className="other-page stack">
      <div className="row between wrap">
        <h1>FAQ</h1>
        {isCaptain && <Button variant="secondary" aria-pressed={editingFaq} disabled={busy || !loaded} onClick={() => {
          setEditing(!editing);
          setDraft(null);
        }}>{editingFaq ? 'Done editing' : 'Edit FAQ'}</Button>}
      </div>
      <nav aria-label="FAQ topics" className="chips">
        {FAQ_SECTIONS.map((s) => <a key={s.id} href={faqHref(s.id)} className="chip">{s.title}</a>)}
        <a href={faqHref('events')} className="chip">Special events</a>
      </nav>
      <ErrorNote error={error} onClose={() => setError(null)} />
      {!loaded && (error ? <Button variant="secondary" onClick={reload}>Try again</Button> : <p>Loading FAQ…</p>)}

      {data && FAQ_SECTIONS.map((s) => {
        const questions = data.questions.filter((question) => question.section === s.id);
        return (
          <section key={s.id} id={`faq-${s.id}`} className="card">
            <h2>{s.title}</h2>
            {questions.map((entry) => (
              <div className="faq-entry" key={entry.id}>
                <details className="faq-question" id={`faq-${s.id}-${entry.anchor}`} open>
                  <summary>{entry.question}</summary>
                  <p className="pre">{entry.answer}</p>
                  <FaqPhotos question={entry.id} images={data.byQuestion.get(entry.id) ?? []}
                    key={String(editingFaq)} editing={editingFaq} busy={busy} act={act} />
                </details>
                {editingFaq && (draft?.id === entry.id ? <FaqEditor
                  draft={draft} onChange={setDraft} busy={busy} onSave={save} onCancel={() => setDraft(null)}
                /> : (
                  <div className="row wrap gap-s faq-editor-actions">
                    <Button variant="ghost" disabled={busy} onClick={() => setDraft(entry)} aria-label={`Edit ${entry.question}`}>Edit</Button>
                    <Button variant="destructive" disabled={busy} aria-label={`Delete ${entry.question}`} onClick={() => {
                      if (confirm(`Delete “${entry.question}” and any photos from the FAQ?`)) {
                        void act(async () => { await rpc('delete_faq_question', { p_id: entry.id }); });
                      }
                    }}>Delete</Button>
                  </div>
                ))}
              </div>
            ))}
            {!questions.length && <p className="muted small">No questions yet.</p>}
            {editingFaq && (draft?.section === s.id && !questions.some((q) => q.id === draft.id)
              ? <FaqEditor draft={draft} onChange={setDraft} busy={busy} onSave={save} onCancel={() => setDraft(null)} />
              : <Button variant="secondary" disabled={busy} onClick={() =>
                setDraft({ id: crypto.randomUUID(), section: s.id, question: '', answer: '' })
              }>Add a question</Button>)}
          </section>
        );
      })}

      {data && <section id="faq-events" className="card">
        <h2>Special events</h2>
        {data.events.length > 1 && (
          <nav aria-label="Special events" className="chips faq-event-topics">
            {data.events.map((ev) => <a key={ev.id} href={faqHref('events', ev.id)} className="chip">{ev.name}</a>)}
          </nav>
        )}
        {data.events.map((ev) => {
          const extra = EVENT_FAQ[ev.name];
          return (
            <div key={ev.id} id={`faq-events-${ev.id}`} className="faq-event">
              <h3>{ev.name}</h3>
              <p className="m0">{ev.description || extra?.summary || 'Details coming soon.'}</p>
              {extra && <ul>{extra.tips.map((t) => <li key={t}>{t}</li>)}</ul>}
            </div>
          );
        })}
        {data.events.length === 0 && <p className="muted small">No special events on the list yet.</p>}
      </section>}
    </div>
  );
}

function FaqEditor({ draft, onChange, busy, onSave, onCancel }: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  busy: boolean;
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  return (
    <form className="stack-s faq-editor" onSubmit={(event) => {
      event.preventDefault();
      onSave(draft);
    }}>
      <FormField label="Question">
        {(field) => <input {...field} required maxLength={200} value={draft.question}
          onChange={(event) => onChange({ ...draft, question: event.target.value })} />}
      </FormField>
      <FormField label="Answer">
        {(field) => <textarea {...field} required rows={4} maxLength={5000} value={draft.answer}
          onChange={(event) => onChange({ ...draft, answer: event.target.value })} />}
      </FormField>
      <div className="row wrap gap-s">
        <Button type="submit" busy={busy} disabled={!draft.question.trim() || !draft.answer.trim()}>Save question</Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
