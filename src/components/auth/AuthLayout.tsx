import type { ReactNode } from 'react';
import { useBranding } from '@/contexts/AuthContext';
import { AppLogo } from '@/components/atoms/AppBrand';
import { LanguageSwitcher } from '@/components/atoms/LanguageSwitcher';

interface AuthLayoutProps {
  title: string;
  description?: ReactNode;
  /** Show the admin's login message (login and registration pages). */
  showLoginMessage?: boolean;
  /** Links below the card (e.g. "Register" / "Back to login"). */
  footer?: ReactNode;
  children: ReactNode;
}

/** Centered single-card layout of the pages outside the account area, with logo, app name and language switch. */
export function AuthLayout({ title, description, showLoginMessage = false, footer, children }: AuthLayoutProps) {
  const { appName, loginMessage } = useBranding();
  const message = showLoginMessage ? loginMessage.trim() : '';
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <div className="flex justify-end px-4 pt-4 sm:px-6">
        <LanguageSwitcher variant="header" />
      </div>
      <main className="flex flex-1 justify-center px-4 pb-12 pt-6 sm:items-center sm:px-6 sm:pt-0">
        <div className="w-full max-w-md">
          <div className="mb-6 flex flex-col items-center gap-2 text-center">
            <AppLogo className="h-12 w-12" />
            <p className="text-lg font-semibold">{appName}</p>
          </div>
          <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm sm:p-8">
            <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
            {description && <div className="mt-2 text-sm text-muted-foreground">{description}</div>}
            {message && (
              <p className="mt-4 whitespace-pre-line rounded-md border bg-muted/40 p-3 text-sm">{message}</p>
            )}
            <div className="mt-6">{children}</div>
          </div>
          {footer && <div className="mt-6 space-y-2 text-center text-sm text-muted-foreground">{footer}</div>}
        </div>
      </main>
    </div>
  );
}
