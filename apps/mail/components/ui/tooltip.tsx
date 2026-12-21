import { cva, type VariantProps } from 'class-variance-authority';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import * as React from 'react';

import { cn } from '@/lib/utils';

const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

const TooltipTrigger = TooltipPrimitive.Trigger;

const tooltipVariants = cva(
  'z-50 overflow-visible rounded-lg text-sm shadow-md animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
  {
    variants: {
      variant: {
        default: 'bg-popover text-popover-foreground border px-3 py-1.5',
        destructive:
          'bg-destructive/10 text-destructive dark:bg-destructive/20 border-destructive [border-width:0.5px]',
        outline: 'border-border',
        important:
          'bg-warning-subtle/90 text-warning dark:bg-warning-subtle/20 border-warning [border-width:0.5px]',
        promotions:
          'bg-destructive-subtle/90 text-destructive dark:bg-destructive-subtle/20 border-destructive [border-width:0.5px]',
        personal:
          'bg-success-subtle/90 text-success dark:bg-success-subtle/20 border-success [border-width:0.5px]',
        updates: 'bg-ai-subtle/90 text-ai dark:bg-ai-subtle/20 border-ai [border-width:0.5px]',
        forums:
          'bg-selected/90 text-primary dark:bg-selected/20 border-primary [border-width:0.5px]',
        sidebar: 'backdrop-blur-xl bg-surface/80 dark:bg-strong p-2.5 flex flex-col gap-2',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

interface TooltipContentProps
  extends React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>,
    VariantProps<typeof tooltipVariants> {}

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  TooltipContentProps
>(({ className, sideOffset = 4, variant, ...props }, ref) => (
  <TooltipPrimitive.Content
    ref={ref}
    sideOffset={sideOffset}
    className={cn(tooltipVariants({ variant }), className)}
    {...props}
  >
    {variant === 'sidebar' && (
      <svg
        width="6"
        height="10"
        viewBox="0 0 6 10"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="absolute left-[-6px] top-1/2 -translate-y-1/2"
      >
        <path d="M6 0L0 5L6 10V0Z" className="fill-surface/80 dark:fill-strong" />
      </svg>
    )}
    {props.children}
  </TooltipPrimitive.Content>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
