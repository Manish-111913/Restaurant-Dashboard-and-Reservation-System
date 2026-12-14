import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, Navigate, useNavigate } from 'react-router';
import { z } from 'zod';
import { registerSchema } from '@rr/shared';
import { homePathFor, useAuth } from '@/lib/auth';
import { Button, ErrorAlert, Field, Input, Loading } from '@/components/ui';
import { AuthShell } from './Login';

// Form-level schema: empty phone means "not provided".
const formSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your name').max(100),
  email: z.string().trim().email('Enter a valid email address'),
  phone: z.string().trim().max(20).optional(),
  password: z.string().min(8, 'At least 8 characters').max(128),
});
type FormValues = z.infer<typeof formSchema>;

export function RegisterPage() {
  const { user, loading, register: signUp } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { fullName: '', email: '', phone: '', password: '' },
  });

  if (loading) return <Loading />;
  if (user) return <Navigate to={homePathFor(user.role)} replace />;

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    const parsed = registerSchema.safeParse({ ...v, phone: v.phone ? v.phone : undefined });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) form.setError(issue.path[0] as keyof FormValues, { message: issue.message });
      return;
    }
    try {
      await signUp({ ...v, phone: v.phone || undefined });
      navigate('/book', { replace: true });
    } catch (e) {
      setError(e);
    }
  });

  const err = form.formState.errors;
  return (
    <AuthShell title="Create your account" subtitle="Customers can book, change and cancel reservations online">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <ErrorAlert error={error} />
        <Field label="Full name" htmlFor="fullName" error={err.fullName?.message}>
          <Input id="fullName" autoComplete="name" {...form.register('fullName')} />
        </Field>
        <Field label="Email" htmlFor="email" error={err.email?.message}>
          <Input id="email" type="email" autoComplete="email" {...form.register('email')} />
        </Field>
        <Field label="Phone (optional)" htmlFor="phone" error={err.phone?.message}>
          <Input id="phone" type="tel" autoComplete="tel" {...form.register('phone')} />
        </Field>
        <Field label="Password" htmlFor="password" error={err.password?.message}>
          <Input id="password" type="password" autoComplete="new-password" {...form.register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
          Create account
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-slate-600">
        Already registered?{' '}
        <Link className="font-medium text-brand-700 hover:underline" to="/login">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
