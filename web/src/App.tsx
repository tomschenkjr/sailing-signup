import { configured } from './lib/supabase';
import { useSession } from './lib/session';
import { useRoute } from './lib/router';
import { AppFrame } from './ui/AppFrame';
import { lazy, Suspense } from 'react';

const FoundationGallery = import.meta.env.DEV ? lazy(() => import('./ui/FoundationGallery')) : null;
import Login from './pages/Login';
import Pending from './pages/Pending';
import SailList from './pages/SailList';
import SailDetail from './pages/SailDetail';
import SailForm from './pages/SailForm';
import News from './pages/News';
import ProfilePage from './pages/Profile';
import Captains from './pages/Captains';
import UserManagement from './pages/UserManagement';
import Faq from './pages/Faq';

export default function App() {
  const { session, profile, loading, isCaptain } = useSession();
  const route = useRoute();

  if (FoundationGallery && route[0] === '_ui') {
    return <Suspense fallback={null}><FoundationGallery /></Suspense>;
  }

  if (!configured) {
    return <main className="center"><div className="card"><h2>Almost there</h2>
      <p>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (see README).</p></div></main>;
  }
  if (loading) return <main className="center"><p className="muted">Loading…</p></main>;
  if (!session) return <Login />;
  if (!profile || profile.status !== 'approved') return <Pending />;

  let page;
  const [a, b, c] = route;
  if (!a) page = <SailList />;
  else if (a === 'sails') page = <SailList view={b === 'calendar' ? 'calendar' : 'list'} month={b === 'calendar' ? c : undefined} />;
  else if (a === 'sail' && b && c === 'edit' && isCaptain) page = <SailForm sailId={b} />;
  else if (a === 'sail' && b) page = <SailDetail sailId={b} />;
  else if (a === 'new' && isCaptain) page = <SailForm />;
  else if (a === 'news') page = <News />;
  else if (a === 'profile') page = <ProfilePage />;
  else if (a === 'faq') page = <Faq topic={b} anchor={c} />;
  else if (a === 'captains' && b === 'users' && isCaptain) page = <UserManagement />;
  else if ((a === 'captains' || a === 'admin') && isCaptain) page = <Captains />;
  else page = <SailList />;

  const activePath = !a || ['sail', 'sails', 'new'].includes(a) ? '/' : a === 'admin' ? '/captains' : `/${a}`;
  return <AppFrame activePath={activePath} isCaptain={isCaptain}>{page}</AppFrame>;
}
