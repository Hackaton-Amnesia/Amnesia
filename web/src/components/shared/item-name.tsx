import { deptName, itemName } from '@/lib/item-names';
import { cn } from '@/lib/utils';

/** A product as people say it, with the M5 id as a quiet mono tag. */
export function ItemName({
  id,
  showId = true,
  className,
}: {
  id: string;
  showId?: boolean;
  className?: string;
}) {
  const name = itemName(id);
  return (
    <span className={cn('inline-flex flex-wrap items-baseline gap-x-1.5', className)} title={id}>
      <span>{name}</span>
      {showId && name !== id && (
        <span className="font-mono text-[0.8em] text-muted-foreground">{id}</span>
      )}
    </span>
  );
}

/** A rayon by name, id as a quiet tag. */
export function DeptName({
  id,
  showId = true,
  className,
}: {
  id: string;
  showId?: boolean;
  className?: string;
}) {
  const name = deptName(id);
  return (
    <span className={cn('inline-flex items-baseline gap-1.5', className)} title={id}>
      <span>{name}</span>
      {showId && name !== id && (
        <span className="font-mono text-[0.8em] text-muted-foreground">{id}</span>
      )}
    </span>
  );
}
