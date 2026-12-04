import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { displayName } from '../lib/format';
import type { Announcement, Member } from '../lib/types';
import { ErrorNote, MessageItem, useLoader } from '../components';
import { Button, FormField } from '../ui/controls';
import '../styles/other.css';

export default function News() {
  const { profile, isCaptain } = useSession();
  const me = profile!.id;
  const [body, setBody] = useState('');
  const { data, error, setError, busy, act } = useLoader(async () => {
    const [a, m] = await Promise.all([
      supabase.from('announcements').select('*').is('sail_id', null).order('created_at', { ascending: false }).limit(50),
      supabase.from('member_directory').select('*'),
    ]);
    if (a.error) throw a.error;
    return {
      items: (a.data ?? []) as Announcement[],
      members: new Map(((m.data ?? []) as Member[]).map((x) => [x.id, x])),
    };
  }, []);

  return (
    <div className="other-page stack">
      <h1>Announcements</h1>
      <ErrorNote error={error} onClose={() => setError(null)} />
      {isCaptain && (
        <form className="card stack-s" onSubmit={(e) => {
          e.preventDefault();
          if (!body.trim()) return;
          act(() => rpc('post_message', { p_sail: null, p_body: body })).then(() => setBody(''));
        }}>
          <FormField label="New announcement" hint="Members who subscribe to announcements will get an email.">
            {(props) => <textarea {...props} rows={3} value={body} onChange={(e) => setBody(e.target.value)} />}
          </FormField>
          <Button type="submit" busy={busy} disabled={!body.trim()}>Post to everyone</Button>
        </form>
      )}
      {data?.items.length === 0 && <div className="card muted">No announcements yet.</div>}
      {data?.items.map((a) => {
        const author = a.author_id ? data.members.get(a.author_id) : null;
        const captainPost = author?.role === 'captain';
        const authorName = captainPost ? `${displayName(author)} · Captain` : displayName(author);
        return (
          <article key={a.id} className={captainPost ? 'card captain-announcement' : 'card'}>
            <MessageItem m={a} busy={busy} authorName={authorName}
              canEdit={a.author_id === me} canDelete={a.author_id === me || isCaptain}
              onEdit={(text) => act(() => rpc('edit_message', { p_id: a.id, p_body: text }))}
              onDelete={() => act(() => rpc('delete_message', { p_id: a.id }))} />
          </article>
        );
      })}
    </div>
  );
}
