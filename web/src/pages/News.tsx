import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { displayName, fmtStamp } from '../lib/format';
import type { Announcement, Member } from '../lib/types';
import { ErrorNote, useLoader } from '../components';

export default function News() {
  const { isSailor } = useSession();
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
    <div className="stack">
      <h2>Announcements</h2>
      <ErrorNote error={error} onClose={() => setError(null)} />
      {isSailor && (
        <form className="card stack-s" onSubmit={(e) => {
          e.preventDefault();
          if (!body.trim()) return;
          act(() => rpc('post_message', { p_sail: null, p_body: body })).then(() => setBody(''));
        }}>
          <textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Announce something to everyone (sent by email)" />
          <button className="primary" disabled={busy || !body.trim()}>Post to everyone</button>
        </form>
      )}
      {data?.items.length === 0 && <div className="card muted">No announcements yet.</div>}
      {data?.items.map((a) => (
        <article key={a.id} className="card">
          <div className="small muted">{displayName(a.author_id ? data.members.get(a.author_id) : null)} · {fmtStamp(a.created_at)}</div>
          <p className="pre m0">{a.body}</p>
        </article>
      ))}
    </div>
  );
}
