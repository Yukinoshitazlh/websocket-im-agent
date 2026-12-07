import * as React from 'react';
import { cn } from '@/lib/utils';

function Kbd({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        'inline-flex items-center justify-center rounded-[6px] border border-sh-border bg-secondary px-1.5 py-0.5 font-mono text-[12px] font-normal leading-none text-muted-foreground select-none',
        className
      )}
      {...props}
    />
  );
}

export { Kbd };
