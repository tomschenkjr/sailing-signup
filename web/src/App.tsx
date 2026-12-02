import { configured } from './lib/supabase';
import { useSession } from './lib/session';
import { navigate, useRoute } from './lib/router';
import Login from './pages/Login';
import Pending from './pages/Pending';
import SailList from './pages/SailList';
import SailDetail from './pages/SailDetail';
import SailForm from './pages/SailForm';
import News from './pages/News';
import ProfilePage from './pages/Profile';
import Admin from './pages/Admin';

export default function App() {
  const { session, profile, loading, isSailor } = useSession();
  const route = useRoute();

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
  else if (a === 'sail' && b && c === 'edit' && isSailor) page = <SailForm sailId={b} />;
  else if (a === 'sail' && b) page = <SailDetail sailId={b} />;
  else if (a === 'new' && isSailor) page = <SailForm />;
  else if (a === 'news') page = <News />;
  else if (a === 'profile') page = <ProfilePage />;
  else if (a === 'admin' && isSailor) page = <Admin />;
  else page = <SailList />;

  const tab = (path: string, label: string, icon: string, active: boolean) => (
    <a href={`#${path}`} className={active ? 'active' : ''} onClick={(e) => { e.preventDefault(); navigate(path); }}>
      <span aria-hidden>{icon}</span>{label}
    </a>
  );

  return (
    <div className="shell">
      <header className="topbar">
        <a href="#/" className="brand">⛵ Sailing Signup</a>
      </header>
      <main className="content">{page}</main>
      <nav className="tabs">
        {tab('/', 'Sails', '🗓️', !a || a === 'sail' || a === 'new')}
        {tab('/news', 'News', '📣', a === 'news')}
        {isSailor && tab('/admin', 'Admin', '⚓', a === 'admin')}
        {tab('/profile', 'Profile', '👤', a === 'profile')}
      </nav>
    </div>
  );
}
