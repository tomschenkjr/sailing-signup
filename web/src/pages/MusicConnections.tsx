import { useCallback, useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { navigate, useRoute } from '../lib/router';
import { fmtDay } from '../lib/format';
import type { ConnectService, MusicConnection, MusicImport } from '../lib/types';
import { Button } from '../ui/controls';

const NAMES: Record<ConnectService, string> = { spotify: 'Spotify', tidal: 'Tidal' };

// What the music-connect function redirects back with: #/profile/music/<service>/<outcome>
// (or #/setup/music/... when connecting from the setup flow)
const OUTCOMES: Record<string, (s: string) => string> = {
  connected: (s) => `${s} connected. Your favourites were imported.`,
  cancelled: (s) => `You cancelled connecting ${s}.`,
  refused: (s) => `${s} didn’t allow the connection.`,
  'not-allowed': (s) => s === 'Spotify'
    ? 'Spotify refused: the app can only be used by people a captain has added. Ask Tom to add the email on your Spotify account.'
    : `${s} refused access for your account.`,
  expired: () => 'That took too long. Try connecting again.',
  'not-set-up': (s) => `${s} isn’t set up yet.`,
  failed: (s) => `Couldn’t connect ${s}. Try again in a minute.`,
};

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('music-connect', { body });
  if (error) {
    // Show the function's own message when there is one.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const msg = await (error as any).context?.json?.().then((j: { error?: string }) => j.error).catch(() => null);
    throw new Error(msg || error.message);
  }
  return data as T;
}

/** `returnTo` is the page Tidal / Spotify send people back to: the Profile (default) or the setup flow. */
export function MusicConnections({ userId, returnTo = 'profile' }: { userId: string; returnTo?: 'profile' | 'setup' }) {
  const route = useRoute();
  const [available, setAvailable] = useState<Record<ConnectService, boolean> | null>(null);
  const [conns, setConns] = useState<MusicConnection[]>([]);
  const [imports, setImports] = useState<MusicImport[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [c, i] = await Promise.all([
      rpc<MusicConnection[]>('my_music_connections'),
      supabase.from('music_imports').select('*').eq('user_id', userId),
    ]);
    setConns(c ?? []);
    setImports((i.data ?? []) as MusicImport[]);
  }, [userId]);

  useEffect(() => {
    call<{ available: Record<ConnectService, boolean> }>({ action: 'status' })
      .then((r) => setAvailable(r.available)).catch(() => setAvailable({ spotify: false, tidal: false }));
    load().catch(() => null);
  }, [load]);

  // Coming back from Spotify / Tidal.
  useEffect(() => {
    if (route[0] === returnTo && route[1] === 'music' && route[2] && route[3]) {
      const name = NAMES[route[2] as ConnectService] ?? 'The service';
      setNote((OUTCOMES[route[3]] ?? OUTCOMES.failed)(name));
      navigate(`/${returnTo}`);
      load().catch(() => null);
    }
  }, [route, load, returnTo]);

  const connect = async (s: ConnectService) => {
    setBusy(s); setNote(null);
    try { window.location.href = (await call<{ url: string }>({ action: 'start', service: s, ...(returnTo === 'setup' ? { return_to: 'setup' } : {}) })).url; }
    catch (e) { setNote((e as Error).message); setBusy(null); }
  };
  const resync = async (s: ConnectService) => {
    setBusy(s); setNote(null);
    try { await call({ action: 'sync', service: s }); setNote(`${NAMES[s]} favourites updated.`); }
    catch (e) { setNote((e as Error).message); }
    finally { await load(); setBusy(null); }
  };
  const disconnect = async (s: ConnectService) => {
    if (!window.confirm(`Disconnect ${NAMES[s]}? What was imported from it will be removed.`)) return;
    setBusy(s); setNote(null);
    try { await rpc('disconnect_music', { p_service: s }); setNote(`${NAMES[s]} disconnected.`); }
    catch (e) { setNote((e as Error).message); }
    finally { await load(); setBusy(null); }
  };

  const services = (Object.keys(NAMES) as ConnectService[]).filter((s) => available?.[s] || conns.some((c) => c.service === s));
  if (!available || services.length === 0) return null;

  return (
    <div className="sailing-music-accounts stack-s">
      <h3 className="m0">Connected accounts</h3>
      <p className="muted small m0">Import your top artists and songs instead of typing them. We only read; nothing is posted to your account.</p>
      {services.map((s) => {
        const c = conns.find((x) => x.service === s);
        const imp = imports.find((x) => x.service === s);
        return (
          <div key={s} className={`card-inset stack-s${c ? ' sailing-music-connected' : ''}`}>
            <div className="row between wrap">
              <span>
                <strong>{NAMES[s]}</strong>
                {c ? <span className="muted small"> · {c.display_name ?? 'connected'}{c.last_synced_at ? ` · updated ${fmtDay(c.last_synced_at)}` : ''}</span> : null}
              </span>
              {c ? (
                <span className="row wrap">
                  <Button variant="ghost" disabled={busy !== null} onClick={() => resync(s)}>{busy === s ? 'Working…' : 'Update now'}</Button>
                  <Button variant="ghost" disabled={busy !== null} onClick={() => disconnect(s)}>Disconnect</Button>
                </span>
              ) : (
                <Button variant="secondary" disabled={busy !== null || !available[s]} onClick={() => connect(s)}>
                  {busy === s ? 'Opening…' : `Connect ${NAMES[s]}`}
                </Button>
              )}
            </div>
            {!c && s === 'spotify' && <p className="muted small m0">Spotify only lets a few people use small apps like this one, so ask Tom to add your Spotify email first.</p>}
            {c?.last_error && <p className="small m0 warn">{c.last_error}</p>}
            {imp && (imp.artists.length + imp.songs.length > 0) && (
              <p className="muted small m0">
                Imported {imp.artists.length} artists and {imp.songs.length} songs
                {imp.artists.length > 0 && <>: {imp.artists.slice(0, 5).join(', ')}{imp.artists.length > 5 ? '…' : ''}</>}
              </p>
            )}
          </div>
        );
      })}
      {note && <p className="small m0" role="status">{note}</p>}
    </div>
  );
}
