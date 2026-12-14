import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { loginSchema, type LoginInput } from '@rr/shared';
import { homePathFor, useAuth } from '@/lib/auth';
import { useConfig } from '@/lib/config';
import { Button, Card, ErrorAlert, Field, Input, Loading } from '@/components/ui';
import { useState } from 'react';
import { IconCalendar, IconFloor, IconSparkles, IconUtensils } from '@/components/icons';

const DEMO = [
  { label: 'Admin', email: 'admin@saffron-table.test', password: 'Admin@12345' },
  { label: 'Waiter', email: 'waiter1@saffron-table.test', password: 'Waiter@12345' },
  { label: 'Customer', email: 'ananya.rao@example.test', password: 'Customer@12345' },
];

const FEATURES = [
  { icon: IconCalendar, text: 'Book, change or cancel a table in a few taps' },
  { icon: IconFloor, text: 'Live floor plan for staff, by area and status' },
  { icon: IconSparkles, text: "Next week's load forecast with staffing advice" },
];

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen bg-canvas lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-brand-900 p-12 text-white lg:flex lg:flex-col">
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-brand-600/40 blur-3xl" aria-hidden />
        <div className="absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-accent-500/25 blur-3xl" aria-hidden />
        <div className="relative flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
            <IconUtensils className="h-5 w-5" />
          </span>
          <span className="text-lg font-semibold tracking-tight">Saffron Table</span>
        </div>
        <div className="relative mt-auto max-w-md">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-300">Restaurant dashboard</p>
          <h2 className="mt-3 text-4xl font-semibold leading-tight tracking-tight">Every table, booking and bill in one calm place.</h2>
          <ul className="mt-8 space-y-4">
            {FEATURES.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-white/85">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10">
                  <Icon className="h-4 w-4" />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative mt-12 text-xs text-white/50">Demo build with fictional data. Times are shown in IST.</p>
      </aside>
      <main className="flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md">
          <div className="mb-6">
            <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-brand-600 text-white lg:hidden">
              <IconUtensils className="h-5 w-5" />
            </span>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
            <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
          </div>
          <Card className="p-6">{children}</Card>
        </div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<unknown>(null);
  const form = useForm<LoginInput>({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '' } });

  const config = useConfig();
  if (loading || config.isLoading) return <Loading />;
  if (user) return <Navigate to={homePathFor(user.role)} replace />;
  // A brand-new installation has no admin yet: send the owner to first-run setup.
  if (config.data?.setupRequired) return <Navigate to="/setup" replace />;

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const u = await login(values.email, values.password);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== '/login' ? from : homePathFor(u.role), { replace: true });
    } catch (e) {
      setError(e);
    }
  });

  return (
    <AuthShell title="Welcome back" subtitle="Sign in to book a table or manage the restaurant.">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <ErrorAlert error={error} />
        <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" {...form.register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={form.formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" {...form.register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
          Sign in
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-slate-600">
        New customer?{' '}
        <Link className="font-medium text-brand-700 hover:underline" to="/register">
          Create an account
        </Link>
      </p>
      {config.data?.demoAccounts && (
        <div className="mt-6 border-t border-slate-100 pt-4">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Demo accounts (fictional data)</p>
          <div className="grid grid-cols-3 gap-2">
            {DEMO.map((d) => (
              <Button
                key={d.label}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  form.setValue('email', d.email);
                  form.setValue('password', d.password);
                }}
              >
                {d.label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </AuthShell>
  );
}
