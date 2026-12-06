import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import type { Profile } from './types';
import { resetSetupSession } from './setup';

interface Ctx {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  isCaptain: boolean;
  reloadProfile: () => Promise<void>;
}

const SessionContext = createContext<Ctx>({
  session: null, profile: null, loading: true, isCaptain: false, reloadProfile: async () => {},
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) { setProfile(null); return; }
    const { data } = await supabase.from('profiles').select('*').eq('id', s.user.id).maybeSingle();
    setProfile(data as Profile | null);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session);
      await loadProfile(data.session);
      setLoading(false);
      // Clean ?code=... from the URL after a magic-link / Google redirect.
      if (window.location.search.includes('code=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => {
      if (e === 'SIGNED_OUT') resetSetupSession();   // #63: the setup flow comes back on the next sign-in
      setSession(s);
      setTimeout(() => loadProfile(s), 0);
    });
    return () => sub.subscription.unsubscribe();
  }, [loadProfile]);

  const value: Ctx = {
    session, profile, loading,
    isCaptain: profile?.status === 'approved' && profile.role === 'captain',
    reloadProfile: () => loadProfile(session),
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
