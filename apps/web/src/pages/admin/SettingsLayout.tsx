import { NavLink, Outlet } from 'react-router';
import { cn } from '@/components/ui';

const TABS = [
  { to: '/admin/settings', label: 'General', end: true },
  { to: '/admin/settings/automations', label: 'Automations' },
  { to: '/admin/settings/webhooks', label: 'Webhooks' },
  { to: '/admin/settings/email', label: 'Email outbox' },
];

/**
 * Settings: day-to-day options under "General"; the technical tools (automations, webhooks,
 * email delivery log) live under "Advanced" so the main menu stays simple.
 */
export function SettingsLayout() {
  return (
    <div>
      <nav className="mb-6 flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3" aria-label="Settings sections">
        {TABS.map((t, i) => (
          <span key={t.to} className="flex items-center gap-2">
            {i === 1 && <span className="ml-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Advanced</span>}
            <NavLink
              to={t.to}
              end={t.end}
              className={({ isActive }) =>
                cn(
                  'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                  isActive ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )
              }
            >
              {t.label}
            </NavLink>
          </span>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
