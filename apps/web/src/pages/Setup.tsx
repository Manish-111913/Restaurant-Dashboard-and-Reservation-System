import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Navigate, useNavigate } from 'react-router';
import { setupSchema, type SetupInput } from '@rr/shared';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/lib/config';
import { Alert, Button, ErrorAlert, Field, Input, Loading } from '@/components/ui';
import { AuthShell } from './Login';

/** First-run setup: create the restaurant's first admin account. Only reachable while no admin exists. */
export function SetupPage() {
  const config = useConfig();
  const { user, setup } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const form = useForm<SetupInput>({
    resolver: zodResolver(setupSchema),
    defaultValues: { setupCode: '', fullName: '', email: '', password: '' },
  });

  if (config.isLoading) return <Loading />;
  if (config.data && !config.data.setupRequired) return <Navigate to={user ? '/' : '/login'} replace />;

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await setup(values);
      navigate('/admin', { replace: true });
    } catch (e) {
      setError(e);
    }
  });

  return (
    <AuthShell
      title="Set up your restaurant"
      subtitle="Create the first administrator account. You'll add waiters, tables and settings next."
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Alert tone="blue" title="Where is the setup code?">
          The server prints it once in its log, on a line starting with <strong>FIRST-RUN SETUP</strong>. With Docker:{' '}
          <code className="rounded bg-white px-1 text-xs">docker compose logs app</code>. The code stops anyone else from claiming your
          restaurant first.
        </Alert>
        <ErrorAlert error={error} />
        <Field label="Setup code" htmlFor="setupCode" error={form.formState.errors.setupCode?.message}>
          <Input id="setupCode" autoComplete="off" placeholder="XXXX-XXXX-XXXX" {...form.register('setupCode')} />
        </Field>
        <Field label="Your full name" htmlFor="fullName" error={form.formState.errors.fullName?.message}>
          <Input id="fullName" autoComplete="name" {...form.register('fullName')} />
        </Field>
        <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" {...form.register('email')} />
        </Field>
        <Field label="Password (min. 8 characters)" htmlFor="password" error={form.formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="new-password" {...form.register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
          Create admin account
        </Button>
      </form>
    </AuthShell>
  );
}
