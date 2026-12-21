import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { PurpleThickCheck } from '@/components/icons/icons';
import { useBilling } from '@/hooks/use-billing';
import { PricingSwitch } from './pricing-switch';

import { useQueryState } from 'nuqs';
import { useState } from 'react';

import { Badge } from './badge';
import { toast } from 'sonner';

export function PricingDialog() {
  const { upgrade } = useBilling();
  const [isLoading, setIsLoading] = useState(false);
  const [isAnnual, setIsAnnual] = useState(false);
  const [open, setOpen] = useQueryState('pricingDialog');
  const monthlyPrice = 20;
  const annualPrice = monthlyPrice * 0.5; // 50% off for annual billing

  const handleUpgrade = async () => {
    setIsLoading(true);
    toast.promise(upgrade(`${window.location.origin}/mail/inbox?success=true`), {
      success: 'Redirecting to payment...',
      error: 'Failed to process upgrade. Please try again later.',
      finally: () => setIsLoading(false),
    });
  };

  return (
    <Dialog open={!!open} onOpenChange={(open) => setOpen(open ? 'true' : null)}>
      <DialogTrigger asChild>
        <div className="hidden" />
      </DialogTrigger>
      <DialogContent
        className="flex w-auto items-center justify-center rounded-2xl border-none p-1"
        showOverlay
      >
        <DialogTitle className="text-center text-2xl"></DialogTitle>

        <div className="border-muted-foreground bg-foreground/50 outline-muted-foreground dark:border-hairline dark:outline-hairline relative inline-flex h-[535px] w-96 flex-col items-center justify-center overflow-hidden rounded-2xl border p-5 outline outline-2 outline-offset-4">
          <div className="absolute inset-0 z-0 h-full w-full overflow-hidden">
            <img
              src="/pricing-gradient.png"
              alt="pricing-gradient"
              className="absolute -right-0 -top-52 h-auto w-full"
              height={535}
              width={535}
            />
          </div>

          <div className="relative right-5 top-[-70px] h-56 w-[720px]">
            <div className="bg-surface/10 absolute left-[-157px] top-[-68.43px] h-36 w-[1034px] rounded-full mix-blend-overlay blur-[100px]" />

            <img
              className="absolute left-0 top-0 h-56 w-[719.25px] mix-blend-screen"
              src="/small-pixel.png"
              height={56}
              width={719}
              alt="small-pixel"
            />
          </div>
          <div className="relative bottom-[50px] z-10 flex flex-col items-start justify-start gap-5 self-stretch md:bottom-[55px] lg:bottom-[37px]">
            <div className="flex flex-col items-start justify-start gap-4 self-stretch">
              <div className="flex w-full items-center justify-between">
                <div className="bg-ai inline-flex items-center justify-center gap-2.5 overflow-hidden rounded-lg p-2">
                  <div className="relative h-6 w-6">
                    <img height={24} width={24} src="/zap.svg" alt="hi" />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <PricingSwitch onCheckedChange={(checked) => setIsAnnual(checked)} />
                  <p className="text-muted-foreground text-sm">Billed Annually</p>
                  <Badge className="border-muted-foreground bg-foreground text-background border">
                    Save 50%
                  </Badge>
                </div>
              </div>

              <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                <div className="inline-flex items-end justify-start gap-1 self-stretch">
                  <div className="text-foreground justify-center text-4xl font-semibold leading-10">
                    ${isAnnual ? annualPrice : monthlyPrice}
                    {isAnnual && (
                      <span className="text-muted-foreground ml-2 text-base font-normal line-through">
                        ${monthlyPrice}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-center gap-2.5 pb-0.5">
                    <div className="text-muted-foreground justify-center text-sm font-medium leading-tight">
                      / MONTH
                    </div>
                  </div>
                </div>
                <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                  <div className="text-foreground justify-center self-stretch text-sm font-normal leading-normal opacity-70 lg:text-base">
                    For professionals and power users who want to supercharge their inbox
                    efficiency.
                  </div>
                </div>
              </div>
            </div>
            <div className="outline-hairline/10 h-0 self-stretch outline outline-1 outline-offset-[-0.50px]"></div>
            <div className="flex flex-col items-start justify-start gap-2.5 self-stretch">
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  Unlimited email connections
                </div>
              </div>
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  AI-powered chat with your inbox
                </div>
              </div>
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  Auto labeling
                </div>
              </div>
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  One-click AI email writing & replies
                </div>
              </div>
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  Instant thread AI-generated summaries
                </div>
              </div>
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  Priority customer support
                </div>
              </div>
              <div className="inline-flex items-center justify-start gap-2.5">
                <div className="bg-foreground dark:bg-foreground/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
                  <PurpleThickCheck className="relative left-px top-px" />
                </div>
                <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
                  Access to private Discord community
                </div>
              </div>
            </div>
          </div>
          <button
            className="bg-surface outline-muted-foreground dark:outline-hairline z-50 inline-flex h-24 cursor-pointer items-center justify-center gap-2.5 self-stretch overflow-hidden rounded-lg p-3 outline outline-1 -outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={handleUpgrade}
            disabled={isLoading}
          >
            <div className="flex items-center justify-center gap-2.5 px-1">
              <div className="text-foreground justify-start text-center font-semibold leading-none">
                {isLoading ? 'Processing...' : 'Start 7 day free trial'}
              </div>
            </div>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
