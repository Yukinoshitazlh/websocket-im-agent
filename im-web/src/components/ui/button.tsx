import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-semibold transition-[background-color,color,border-color,transform] duration-[160ms] ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] cursor-pointer select-none disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground hover:bg-primary-hover shadow-[0_2px_8px_rgba(47,91,255,0.22)] active:scale-[0.98]',
        secondary:
          'bg-secondary text-secondary-foreground border border-sh-border hover:bg-muted active:scale-[0.98]',
        outline:
          'bg-background text-foreground border border-sh-border-strong hover:bg-secondary active:scale-[0.98]',
        ghost:
          'bg-transparent text-foreground/80 hover:bg-secondary hover:text-foreground',
        destructive:
          'bg-destructive text-destructive-foreground hover:bg-[#a50a0a] shadow-[0_2px_8px_rgba(193,23,23,0.22)] active:scale-[0.98]',
        destructiveGhost:
          'bg-transparent text-destructive-ink hover:bg-destructive-subtle hover:text-destructive-subtle-ink',
        destructiveSubtle:
          'bg-destructive-subtle text-destructive-subtle-ink border border-transparent hover:border-destructive-ink/25'
      },
      size: {
        sm: 'h-7 rounded-[10px] px-3 text-[12px] leading-none',
        default: 'h-9 rounded-[10px] px-4 text-[14px] leading-none',
        lg: 'h-11 rounded-[14px] px-6 text-[14px] leading-none',
        icon: 'size-9 rounded-[10px] p-0',
        iconSm: 'size-7 rounded-[10px] p-0'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, disabled, children, type = 'button', ...props }, ref) => {
    if (asChild) {
      return (
        <Slot
          ref={ref}
          className={cn(buttonVariants({ variant, size, className }))}
          {...props}
        >
          {children}
        </Slot>
      );
    }

    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      >
        {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
        {children}
      </button>
    );
  }
);
Button.displayName = 'Button';

export { Button, buttonVariants };
