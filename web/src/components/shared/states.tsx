import { CircleAlertIcon, InboxIcon, RotateCcwIcon, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export function LoadingState({
  label = 'Chargement…',
  rows = 3,
  className,
}: {
  label?: string;
  rows?: number;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-3', className)} role="status" aria-live="polite">
      <span className="text-sm text-muted-foreground">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon: Icon = InboxIcon,
  action,
  className,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-xl bg-muted/40 p-8 text-center',
        className,
      )}
    >
      <span className="flex size-11 items-center justify-center rounded-full bg-background text-muted-foreground shadow-xs">
        <Icon className="size-5" />
      </span>
      <p className="mt-1 font-medium">{title}</p>
      {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({
  title = 'Une erreur est survenue',
  error,
  onRetry,
  className,
}: {
  title?: string;
  error?: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : null;
  return (
    <div
      role="alert"
      className={cn(
        'flex items-start gap-3 rounded-xl border border-unreliable/20 bg-unreliable/5 p-4',
        className,
      )}
    >
      <CircleAlertIcon className="mt-0.5 size-5 shrink-0 text-unreliable" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">
          {message ?? 'Le serveur n’a pas répondu. Réessayez dans un instant.'}
        </p>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" className="shrink-0" onClick={onRetry}>
          <RotateCcwIcon />
          Réessayer
        </Button>
      )}
    </div>
  );
}
