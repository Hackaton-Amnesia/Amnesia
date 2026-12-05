'use client';

import { Loader2Icon, PlayIcon } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { useRunContext } from '@/components/providers/run-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCreateRun } from '@/hooks/queries';
import { cn } from '@/lib/utils';

export const AS_OF_DEFAULT = '2016-04-24';
export const AS_OF_MIN = '2012-01-01';
export const AS_OF_MAX = '2016-05-22';

/** Date "aujourd'hui" rejouée (as_of) + « Lancer une exécution » → POST /runs, then switches to it. */
export function RunLauncher({ className }: { className?: string }) {
  const { setRunId } = useRunContext();
  const createRun = useCreateRun();
  const [asOf, setAsOf] = useState(AS_OF_DEFAULT);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(asOf) && asOf >= AS_OF_MIN && asOf <= AS_OF_MAX;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    createRun.mutate(
      { as_of: asOf },
      {
        onSuccess: ({ run_id }) => {
          toast.success('Exécution lancée', { description: `Date rejouée : ${asOf} · ${run_id}` });
          setRunId(run_id);
        },
        onError: (err) =>
          toast.error('Impossible de lancer l’exécution', {
            description: err instanceof Error ? err.message : String(err),
          }),
      },
    );
  }

  return (
    <form onSubmit={submit} className={cn('flex flex-wrap items-end gap-2', className)}>
      <div className="flex flex-col gap-1">
        <Label htmlFor="as-of" className="text-xs text-muted-foreground">
          Date « aujourd’hui » rejouée
        </Label>
        <Input
          id="as-of"
          type="date"
          value={asOf}
          min={AS_OF_MIN}
          max={AS_OF_MAX}
          onChange={(e) => setAsOf(e.target.value)}
          aria-invalid={!valid}
          className="num w-40"
        />
      </div>
      <Button
        type="submit"
        disabled={!valid || createRun.isPending}
        className="bg-brand font-semibold text-brand-foreground hover:bg-brand/90"
      >
        {createRun.isPending ? <Loader2Icon className="animate-spin" /> : <PlayIcon />}
        Lancer une exécution
      </Button>
      {!valid && (
        <p className="w-full text-xs text-destructive">
          Choisissez une date entre le 01/01/2012 et le 22/05/2016.
        </p>
      )}
    </form>
  );
}
