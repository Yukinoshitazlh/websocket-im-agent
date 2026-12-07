import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center justify-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold leading-[1.3] whitespace-nowrap select-none tabular-nums transition-colors',
  {
    variants: {
      variant: {
        default: 'bg-secondary text-foreground/80 border border-sh-border',
        primary: 'bg-brand-subtle text-brand-subtle-ink',
        ai: 'bg-ai-subtle text-ai-subtle-ink',
        success: 'bg-success-subtle text-success-subtle-ink',
        warning: 'bg-warning-subtle text-warning-subtle-ink',
        danger: 'bg-destructive-subtle text-destructive-subtle-ink',
        count: 'min-w-5 h-5 px-1.5 py-0 bg-primary text-primary-foreground leading-none',
        countMuted: 'min-w-5 h-5 px-1.5 py-0 bg-secondary text-muted-foreground border border-sh-border leading-none',
        outline: 'bg-transparent text-foreground/80 border border-sh-border'
      }
    },
    defaultVariants: {
      variant: 'default'
    }
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
