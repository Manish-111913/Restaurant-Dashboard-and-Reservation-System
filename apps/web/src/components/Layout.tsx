import { useEffect, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Role } from '@rr/shared';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime, tzLabel } from '@/lib/format';
import type { Notification } from '@/lib/types';
import { Avatar, cn } from './ui';
import {
  IconBell,
  IconCalendar,
  IconDashboard,
  IconFloor,
  IconLeaf,
  IconLogout,
  IconMenu,
  IconReceipt,
  IconSettings,
  IconSparkles,
  IconTable,
  IconUsers,
  IconUtensils,
  IconX,
} from './icons';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
interface NavEntry {
  to: string;
  label: string;
  icon: Icon;
  tag?: string;
}
interface NavSection {
  title: string;
  items: NavEntry[];
}

const ACCOUNT = (role: Role): NavSection => ({
  title: 'Account',
  items: [
    { to: '/notifications', label: 'Notifications', icon: IconBell },
    ...(role === 'ADMIN' ? [{ to: '/admin/settings', label: 'Settings', icon: IconSettings }] : []),
  ],
});

const NAV: Record<Role, NavSection[]> = {
  CUSTOMER: [
    {
      title: 'Main',
      items: [
        { to: '/book', label: 'Book a table', icon: IconCalendar },
        { to: '/my-reservations', label: 'My reservations', icon: IconReceipt },
      ],
    },
    ACCOUNT('CUSTOMER'),
  ],
  WAITER: [
    {
      title: 'Main',
      items: [
        { to: '/waiter', label: "Today's service", icon: IconUtensils },
        { to: '/waiter/floor', label: 'Floor plan', icon: IconFloor },
        { to: '/waiter/reservations', label: 'Reservations', icon: IconCalendar },
        { to: '/waiter/bills', label: 'Bills', icon: IconReceipt },
        { to: '/waiter/tables', label: 'My tables', icon: IconTable },
      ],
    },
    ACCOUNT('WAITER'),
  ],
  ADMIN: [
    {
      title: 'Main',
      items: [
        { to: '/admin', label: 'Dashboard', icon: IconDashboard },
        { to: '/admin/floor', label: 'Floor plan', icon: IconFloor },
        { to: '/admin/reservations', label: 'Reservations', icon: IconCalendar },
        { to: '/admin/bills', label: 'Bills', icon: IconReceipt },
        { to: '/admin/insights', label: 'Insights', icon: IconSparkles, tag: 'AI' },
      ],
    },
    {
      title: 'Operations',
      items: [
        { to: '/admin/tables', label: 'Tables & waiters', icon: IconTable },
        { to: '/admin/staff', label: 'Staff', icon: IconUsers },
        { to: '/admin/menu', label: 'Menu', icon: IconUtensils },
      ],
    },
    ACCOUNT('ADMIN'),
  ],
};

const ROLE_LABEL: Record<Role, string> = { ADMIN: 'Administrator', WAITER: 'Waiter', CUSTOMER: 'Guest' };

function greeting(tz: string) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(new Date()));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

export function AppLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const config = useConfig();
  const [open, setOpen] = useState(false);
  const sections = user ? NAV[user.role] : [];
  const tz = config.data?.timezone ?? 'Asia/Kolkata';

  useEffect(() => setOpen(false), [location.pathname]);

  const signOut = async () => {
    await logout();
    navigate('/login');
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <Link to="/" className="flex items-center gap-2.5 px-5 py-5">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm shadow-brand-900/20">
          <IconLeaf className="h-5 w-5" />
        </span>
        <span className="leading-tight">
          <span className="block text-[15px] font-bold tracking-tight text-slate-900">Saffron Table</span>
          <span className="block text-[11px] font-medium text-slate-500">
            {user?.role === 'CUSTOMER' ? 'Modern Indian kitchen' : 'Restaurant dashboard'}
          </span>
        </span>
      </Link>
      <nav className="scroll-thin flex-1 space-y-6 overflow-y-auto px-3 pb-4" aria-label="Main">
        {sections.map((section) => (
          <div key={section.title}>
            <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{section.title}</p>
            <ul className="space-y-0.5">
              {section.items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.to === '/admin' || item.to === '/waiter'}
                    className={({ isActive }) =>
                      cn(
                        'group flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
                        isActive
                          ? 'bg-brand-600 text-white shadow-sm shadow-brand-900/20'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <item.icon
                          className={cn('h-[18px] w-[18px]', isActive ? 'text-white' : 'text-slate-400 group-hover:text-slate-600')}
                        />
                        <span className="flex-1">{item.label}</span>
                        {item.tag && (
                          <span
                            className={cn(
                              'rounded-md px-1.5 py-0.5 text-[10px] font-bold',
                              isActive ? 'bg-white/20 text-white' : 'bg-accent-100 text-accent-700',
                            )}
                          >
                            {item.tag}
                          </span>
                        )}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      {user && (
        <div className="m-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center gap-3">
            <Avatar name={user.fullName} />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-sm font-semibold text-slate-900">{user.fullName}</p>
              <p className="text-xs text-slate-500">{ROLE_LABEL[user.role]}</p>
            </div>
            <button
              onClick={signOut}
              className="rounded-lg p-2 text-slate-500 hover:bg-white hover:text-red-600"
              title="Sign out"
              aria-label="Sign out"
            >
              <IconLogout className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen lg:bg-[linear-gradient(to_right,#fff_255px,#e2e8f0_255px,#e2e8f0_256px,transparent_256px)] lg:pl-64">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 border-r border-slate-200 bg-white lg:block">{sidebar}</aside>
      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl">
            <button
              className="absolute right-3 top-5 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              onClick={() => setOpen(false)}
              aria-label="Close menu"
            >
              <IconX className="h-5 w-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 backdrop-blur">
        <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
          <button
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
          >
            <IconMenu />
          </button>
          <div className="min-w-0 flex-1">
            {user && (
              <p className="truncate text-sm font-semibold text-slate-900">
                {greeting(tz)}, {user.fullName.split(' ')[0]}
              </p>
            )}
            <p className="truncate text-xs text-slate-500">
              {new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz }).format(
                new Date(),
              )}
              {config.data && (
                <span title="All times are shown in the restaurant's timezone"> · times in {tzLabel(config.data.timezone)}</span>
              )}
            </p>
          </div>
          <NotificationBell />
          {user && <Avatar name={user.fullName} className="hidden sm:inline-flex" />}
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}

function NotificationBell() {
  const { user } = useAuth();
  const config = useConfig();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ unreadCount: number; notifications: Notification[] }>('/notifications'),
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const readAll = useMutation({
    mutationFn: () => api('/notifications/read-all', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const unread = q.data?.unreadCount ?? 0;
  const tz = config.data?.timezone ?? 'Asia/Kolkata';

  return (
    <div className="relative" ref={ref}>
      <button
        className="relative rounded-xl border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications${unread ? ` (${unread} unread)` : ''}`}
        aria-expanded={open}
      >
        <IconBell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 min-w-5 rounded-full bg-accent-500 px-1 text-center text-[11px] font-bold leading-5 text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl shadow-slate-900/10">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <p className="text-sm font-semibold">Notifications</p>
            {unread > 0 && (
              <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => readAll.mutate()}>
                Mark all read
              </button>
            )}
          </div>
          <ul className="scroll-thin max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {(q.data?.notifications ?? []).slice(0, 8).map((n) => (
              <li key={n.id} className={cn('px-4 py-3', !n.read && 'bg-brand-50/50')}>
                <div className="flex items-start gap-2">
                  {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent-500" aria-label="Unread" />}
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{n.title}</p>
                    <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-xs text-slate-500">{n.body}</p>
                    <p className="mt-1 text-[11px] text-slate-400">{formatDateTime(n.createdAt, tz)}</p>
                  </div>
                </div>
              </li>
            ))}
            {q.data && q.data.notifications.length === 0 && (
              <li className="px-4 py-8 text-center text-sm text-slate-500">You're all caught up.</li>
            )}
          </ul>
          <Link
            to="/notifications"
            onClick={() => setOpen(false)}
            className="block border-t border-slate-100 px-4 py-2.5 text-center text-sm font-medium text-brand-700 hover:bg-slate-50"
          >
            View all
          </Link>
        </div>
      )}
    </div>
  );
}
