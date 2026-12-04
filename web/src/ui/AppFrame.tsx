import type { ReactNode } from 'react';

const tabs = [
  { path: '/', label: 'Sails', icon: <path d="M12 3v14m0-13 7 11h-7m-1-9-5 9h5M3 19c3 2 15 2 18 0" /> },
  { path: '/news', label: 'News', icon: <path d="M4 10v4l11 5V5L4 10zm11-1a3 3 0 0 1 0 6" /> },
  { path: '/faq', label: 'FAQ', icon: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 1-1 1.6V14m0 3h.01" /></> },
  { path: '/captains', label: 'Captains', icon: <><circle cx="12" cy="5" r="2" /><path d="M12 7v14M5 12H3a9 9 0 0 0 18 0h-2M9 10h6" /></> },
  { path: '/profile', label: 'Profile', icon: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4 4-6 8-6s7 2 8 6" /></> },
];

export function AppFrame({ activePath, isCaptain, children }: {
  activePath: string;
  isCaptain: boolean;
  children: ReactNode;
}) {
  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a href="#/" className="brand">Sailing Signup</a>
          <nav className="tabs" aria-label="Main">
            {tabs.filter(({ path }) => path !== '/captains' || isCaptain).map(({ path, label, icon }) => (
              <a key={path} href={`#${path}`} aria-current={activePath === path ? 'page' : undefined}>
                <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  {icon}
                </svg>
                {label}
              </a>
            ))}
          </nav>
        </div>
      </header>
      <main className="content">{children}</main>
    </div>
  );
}
