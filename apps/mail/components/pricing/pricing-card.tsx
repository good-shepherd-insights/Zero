import { PurpleThickCheck, ThickCheck } from '../icons/icons';
import { useSession, signIn } from '@/lib/auth-client';
import { PricingSwitch } from '../ui/pricing-switch';
import { useBilling } from '@/hooks/use-billing';
import { brand } from '@zero/server/brand';
import { useNavigate } from 'react-router';
import { Badge } from '../ui/badge';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

const PRICING_CONSTANTS = {
  FREE_FEATURES: [
    'One email connection',
    'AI-powered chat with your inbox',
    'Basic labeling',
    'Limited AI email writing',
  ],
  PRO_FEATURES: [
    'Unlimited email connections',
    'AI-powered chat with your inbox',
    'Auto labeling',
    'One-click AI email writing & replies',
    'Instant thread AI-generated summaries',
  ],
  ENTERPRISE_FEATURES: [
    'Unlimited email connections',
    'AI-powered chat with your inbox',
    'Auto labeling',
    'One-click AI email writing & replies',
    'Instant thread AI-generated summaries',
    'Dedicated Slack channel',
    'Priority customer support',
  ],
  CARD_STYLES: {
    base: 'relative flex-1 min-w-[280px] max-w-[384px] min-h-[630px] flex flex-col items-start justify-between overflow-hidden rounded-2xl border border-foreground bg-foreground/50 p-5',
    header: 'inline-flex items-center justify-start gap-2.5 rounded-lg p-2',
    headerFree: 'bg-warning',
    headerPro: 'bg-ai',
    pro: 'outline outline-2 outline-offset-[3.5px] outline-foreground',
    divider: 'h-0 self-stretch outline outline-1 outline-offset-[-0.50px] outline-hairline/10',
  },
  MONTHLY_PRICE: 20,
  ANNUAL_DISCOUNT: 0.5,
} as const;

const handleGoogleSignIn = (
  callbackURL: string,
  options?: { loading?: string; success?: string },
) => {
  return toast.promise(
    signIn.social({
      provider: 'google',
      callbackURL,
    }),
    {
      success: options?.success || 'Redirecting to login...',
      error: 'Login redirect failed',
    },
  );
};

interface FeatureItemProps {
  text: string;
  isPro?: boolean;
}

const FeatureItem = ({ text, isPro }: FeatureItemProps) => (
  <div className="inline-flex items-center justify-start gap-2.5">
    <div className="bg-surface/10 flex h-5 w-5 items-start justify-start gap-3 rounded-[125px] p-[5px]">
      {isPro ? (
        <PurpleThickCheck className="relative left-px top-px" />
      ) : (
        <ThickCheck className="relative left-px top-px" />
      )}
    </div>
    <div className="text-foreground justify-center text-sm font-normal leading-normal lg:text-base">
      {text}
    </div>
  </div>
);

export default function PricingCard() {
  const [isAnnual, setIsAnnual] = useState(false);
  const monthlyPrice = PRICING_CONSTANTS.MONTHLY_PRICE;
  const annualPrice = monthlyPrice * PRICING_CONSTANTS.ANNUAL_DISCOUNT;
  const { upgrade } = useBilling();
  const { data: session } = useSession();
  const navigate = useNavigate();

  const handleUpgrade = async () => {
    if (!session) {
      handleGoogleSignIn(`${window.location.origin}/pricing`);
      return;
    }

    toast.promise(upgrade(`${window.location.origin}/mail/inbox?success=true`), {
      success: 'Redirecting to payment...',
      error: 'Failed to process upgrade. Please try again later.',
    });
  };
  return (
    <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8">
      <div className="relative z-20 mb-8 flex items-center justify-center gap-2">
        <PricingSwitch onCheckedChange={(checked) => setIsAnnual(checked)} />
        <p className="text-foreground/70 text-sm">Billed Annually</p>
        <Badge className="border-muted-foreground bg-foreground text-background border">
          Save 50%
        </Badge>
      </div>
      <div className="flex flex-col items-center justify-center gap-5 lg:flex-row lg:items-stretch">
        <div className={PRICING_CONSTANTS.CARD_STYLES.base}>
          <div className="absolute inset-0 z-0 h-full w-full overflow-hidden"></div>

          <div className="relative z-10 flex flex-col items-start justify-start gap-5 self-stretch">
            <div className="flex flex-col items-start justify-start gap-4 self-stretch">
              <div
                className={cn(
                  PRICING_CONSTANTS.CARD_STYLES.header,
                  PRICING_CONSTANTS.CARD_STYLES.headerFree,
                )}
              >
                <div className="relative h-6 w-6">
                  <img
                    src="lock.svg"
                    alt="lock"
                    height={24}
                    width={24}
                    className="relative left-0 h-6 w-6"
                  />
                </div>
              </div>

              <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                <div className="inline-flex items-end justify-start gap-1 self-stretch">
                  <div className="text-foreground justify-center text-4xl font-semibold leading-10">
                    Free
                  </div>
                </div>
                <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                  <div className="text-foreground justify-center self-stretch text-sm font-normal leading-normal opacity-70 lg:text-base">
                    Start with the essentials — ideal for personal use and light email
                    workflows.{' '}
                  </div>
                </div>
              </div>
            </div>
            <div className={PRICING_CONSTANTS.CARD_STYLES.divider}></div>
            <div className="flex flex-col items-start justify-start gap-2.5 self-stretch">
              {PRICING_CONSTANTS.FREE_FEATURES.map((feature) => (
                <FeatureItem key={feature} text={feature} />
              ))}
            </div>
          </div>
          <button
            onClick={() => {
              if (session) {
                navigate('/mail/inbox');
              } else {
                handleGoogleSignIn(`${window.location.origin}/mail`, {
                  loading: undefined,
                  success: undefined,
                });
              }
            }}
            className="bg-foreground shadow-scrim/30 outline-muted-foreground z-30 mt-auto inline-flex h-10 items-center justify-center gap-2.5 self-stretch overflow-hidden rounded-lg p-3 shadow outline outline-1 -outline-offset-1"
          >
            <div className="flex items-center justify-center gap-2.5 px-1">
              <div className="text-background justify-start text-center font-semibold leading-none">
                Get started
              </div>
            </div>
          </button>
        </div>

        <div className={cn(PRICING_CONSTANTS.CARD_STYLES.base, PRICING_CONSTANTS.CARD_STYLES.pro)}>
          <div className="absolute inset-0 z-0 h-full w-full overflow-hidden">
            <img
              src="/pricing-gradient.png"
              alt=""
              className="absolute -right-0 -top-52 h-auto w-full"
              height={535}
              width={535}
              loading="eager"
            />
          </div>

          <div className="absolute inset-x-0 -top-14 h-56 overflow-hidden">
            <div className="bg-surface/10 absolute inset-0 mix-blend-overlay blur-[100px]" />
            <img
              className="absolute inset-0 h-full w-full object-cover mix-blend-screen"
              src="/small-pixel.png"
              alt="background effect"
            />
          </div>
          <div className="relative z-10 flex flex-col items-start justify-start gap-5 self-stretch">
            <div className="flex flex-col items-start justify-start gap-4 self-stretch">
              <div
                className={cn(
                  PRICING_CONSTANTS.CARD_STYLES.header,
                  PRICING_CONSTANTS.CARD_STYLES.headerPro,
                )}
              >
                <div className="relative h-6 w-6">
                  <img height={24} width={24} src="zap.svg" alt="hi" />
                </div>
              </div>

              <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                <div className="inline-flex items-end justify-start gap-1 self-stretch">
                  <div className="text-foreground justify-center text-4xl font-semibold leading-10">
                    ${isAnnual ? annualPrice : monthlyPrice}
                  </div>
                  <div className="flex items-center justify-center gap-2.5 pb-0.5">
                    <div className="text-muted-foreground justify-center text-sm font-medium leading-tight">
                      {isAnnual ? '/MONTH (billed annually)' : '/MONTH'}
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
            <div className={PRICING_CONSTANTS.CARD_STYLES.divider}></div>
            <div className="flex flex-col items-start justify-start gap-2.5 self-stretch">
              {PRICING_CONSTANTS.PRO_FEATURES.map((feature) => (
                <FeatureItem key={feature} text={feature} isPro />
              ))}
            </div>
          </div>
          <button
            className="bg-surface z-30 mt-auto inline-flex h-10 cursor-pointer items-center justify-center gap-2.5 self-stretch overflow-hidden rounded-lg p-3 outline outline-1 -outline-offset-1"
            onClick={handleUpgrade}
          >
            <div className="flex items-center justify-center gap-2.5 px-1">
              <div className="text-foreground justify-start text-center font-semibold leading-none">
                Start 7 day free trial
              </div>
            </div>
          </button>
        </div>

        <div className={PRICING_CONSTANTS.CARD_STYLES.base}>
          <div className="absolute inset-0 z-0 h-full w-full overflow-hidden"></div>
          <div className="relative z-10 flex flex-col items-start justify-start gap-5 self-stretch">
            <div className="flex flex-col items-start justify-start gap-4 self-stretch">
              <div
                className={cn(
                  PRICING_CONSTANTS.CARD_STYLES.header,
                  PRICING_CONSTANTS.CARD_STYLES.headerFree,
                  'bg-ai/60',
                )}
              >
                <div className="relative h-6 w-6">
                  <img height={40} width={40} src="mail-pixel.svg" alt="enterprise" />
                </div>
              </div>

              <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                <div className="inline-flex items-end justify-start gap-1 self-stretch">
                  <div className="text-foreground justify-center text-4xl font-semibold leading-10">
                    Enterprise
                  </div>
                </div>
                <div className="flex flex-col items-start justify-start gap-2 self-stretch">
                  <div className="text-foreground justify-center self-stretch text-sm font-normal leading-normal opacity-70 lg:text-base">
                    For teams and organizations that need advanced features and support.
                  </div>
                </div>
              </div>
            </div>
            <div className={PRICING_CONSTANTS.CARD_STYLES.divider}></div>
            <div className="flex flex-col items-start justify-start gap-2.5 self-stretch">
              {PRICING_CONSTANTS.ENTERPRISE_FEATURES.map((feature) => (
                <FeatureItem key={feature} text={feature} isPro />
              ))}
            </div>
          </div>
          {brand.supportUrl && (
            <button
              className="bg-foreground shadow-scrim/30 outline-muted-foreground z-30 mt-auto inline-flex h-10 items-center justify-center gap-2.5 self-stretch overflow-hidden rounded-lg p-3 shadow outline outline-1 -outline-offset-1"
              onClick={() => window.open(brand.supportUrl, '_blank', 'noopener')}
            >
              <div className="flex items-center justify-center gap-2.5 px-1">
                <div className="text-background justify-start text-center font-semibold leading-none">
                  Contact us
                </div>
              </div>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
