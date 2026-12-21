import { Plus, PurpleThickCheck, ThickCheck } from '../icons/icons';
import { useSession, signIn } from '@/lib/auth-client';
import { useBilling } from '@/hooks/use-billing';
import { useNavigate } from 'react-router';
import { m } from '@/paraglide/messages';
import { toast } from 'sonner';

export default function Comparision() {
  const { upgrade } = useBilling();
  const { data: session } = useSession();
  const navigate = useNavigate();

  const handleUpgrade = async () => {
    if (!session) {
      toast.promise(
        signIn.social({
          provider: 'google',
          callbackURL: `${window.location.origin}/pricing`,
        }),
        {
          success: 'Redirecting to login...',
          error: 'Login redirect failed',
        },
      );
      return;
    }

    toast.promise(upgrade(`${window.location.origin}/mail/inbox?success=true`), {
      success: 'Redirecting to payment...',
      error: 'Failed to process upgrade. Please try again later.',
    });
  };
  return (
    <div className="relative mx-auto mt-20 hidden max-w-[1200px] flex-col items-center justify-center md:flex">
      <Plus className="fill-foreground absolute left-[-5px] top-[-6px] mb-4 h-3 w-3" />
      <Plus className="fill-foreground absolute bottom-[-21px] left-[-5px] mb-4 h-3 w-3" />
      <Plus className="fill-foreground absolute right-[-5px] top-[-6px] mb-4 h-3 w-3" />
      <Plus className="fill-foreground absolute bottom-[-21px] right-[-5px] mb-4 h-3 w-3" />
      <div className="border-hairline/5 inline-flex items-start justify-start self-stretch border">
        <div className="inline-flex flex-1 flex-col items-start justify-start">
          <div className="border-hairline/5 flex h-52 flex-col items-start justify-start gap-2 self-stretch border-b p-8">
            <div className="flex flex-col items-start justify-start gap-2">
              <div className="text-foreground justify-center text-lg font-semibold leading-7">
                Compare Features
              </div>
            </div>
            <p className="text-foreground/70 text-sm">{m['pages.pricing.compareIntro']()}</p>
          </div>
          <div className="flex flex-col items-start justify-start self-stretch pb-6">
            <div className="inline-flex h-16 items-center justify-start gap-[5px] self-stretch px-8">
              <div className="text-foreground justify-center text-lg leading-normal">Feature</div>
              <div className="relative top-[5px] h-5 w-5">
                <p className="bg-surface/50 text-foreground relative flex h-3 w-3 items-center justify-center rounded-full text-[11px] font-medium">
                  ?
                </p>
              </div>
            </div>
            <div className="flex flex-col items-start justify-start self-stretch">
              <div className="flex flex-col items-start justify-center gap-1 self-stretch px-8 py-[15.5px]">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    Email Connections{' '}
                  </div>
                </div>
              </div>
              <div className="flex flex-col items-start justify-center gap-1 self-stretch px-8 py-[15.5px]">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    AI-powered Chat with Inbox{' '}
                  </div>
                </div>
              </div>
              <div className="flex flex-col items-start justify-center gap-1 self-stretch px-8 py-[15.5px]">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    Labeling{' '}
                  </div>
                </div>
              </div>
              <div className="flex flex-col items-start justify-center gap-1 self-stretch px-8 py-[15.5px]">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    AI Email Writing{' '}
                  </div>
                </div>
              </div>
              <div className="flex h-14 flex-col items-start justify-center gap-1 self-stretch px-8">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    AI-generated Summaries{' '}
                  </div>
                </div>
              </div>
              <div className="flex h-14 flex-col items-start justify-center gap-1 self-stretch px-8">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    Customer Support{' '}
                  </div>
                </div>
              </div>
              <div className="flex h-14 flex-col items-start justify-center gap-1 self-stretch px-8">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    Private Discord Community Access{' '}
                  </div>
                </div>
              </div>
              <div className="flex h-14 flex-col items-start justify-center gap-1 self-stretch px-8">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    Price
                  </div>
                </div>
              </div>
              <div className="flex h-14 flex-col items-start justify-center gap-1 self-stretch px-8">
                <div className="inline-flex h-6 items-center justify-start self-stretch">
                  <div className="text-foreground/70 justify-center text-sm leading-tight">
                    Best For{' '}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="inline-flex flex-1 flex-col items-center justify-start">
          <div className="border-hairline bg-surface flex flex-col items-start justify-start gap-14 self-stretch border-b border-l border-r px-8 py-[23.5px]">
            <div className="flex flex-col items-start justify-start gap-5 self-stretch">
              <div className="flex flex-col items-start justify-center gap-3 self-stretch">
                <div className="bg-warning inline-flex items-center justify-center gap-2.5 overflow-hidden rounded-lg p-2">
                  <div className="relative h-6 w-6 overflow-hidden">
                    <img
                      src="/lock.svg"
                      alt="lock"
                      className="h-full w-full"
                      height={24}
                      width={24}
                    />
                  </div>
                </div>
                <div className="text-foreground justify-center text-2xl font-semibold leading-loose">
                  Free Plan
                </div>
              </div>
              <button
                onClick={() => {
                  if (session) {
                    // User is logged in, redirect to inbox
                    navigate('/mail/inbox');
                  } else {
                    // User is not logged in, show sign-in dialog
                    toast.promise(
                      signIn.social({
                        provider: 'google',
                        callbackURL: `${window.location.origin}/mail`,
                      }),
                      {
                        error: 'Login redirect failed',
                      },
                    );
                  }
                }}
                className="bg-linear-to-l from-surface/0 to-surface/10 outline-hairline/10 inline-flex h-[40px] items-center justify-center gap-2.5 self-stretch overflow-hidden rounded-lg p-[3.5px] outline outline-1 -outline-offset-1"
              >
                <div className="flex items-center justify-center">
                  <div className="text-foreground/80 justify-start text-center text-base font-semibold leading-none">
                    Get Started For Free
                  </div>
                </div>
              </button>
            </div>
          </div>
          <div className="flex flex-col items-start justify-start self-stretch pb-6">
            <div className="inline-flex h-16 items-center justify-start gap-[5px] self-stretch px-4" />
            <div className="flex flex-col items-start justify-start self-stretch">
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-foreground/10 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <ThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-foreground justify-center text-base font-normal leading-normal">
                    One email connection
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-foreground/10 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <ThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-foreground justify-center text-base font-normal leading-normal">
                    Available (basic features)
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-foreground/10 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <ThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-foreground justify-center text-base font-normal leading-normal">
                    Basic labeling
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-foreground/10 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <ThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-foreground justify-center text-base font-normal leading-normal">
                    Limited writing capability
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="relative h-6 w-6">
                  <div className="outline-hairline/50 absolute left-[4.80px] top-[12px] h-3.5 w-0 origin-top-left -rotate-90 outline outline-2 -outline-offset-1" />
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="relative h-6 w-6">
                  <div className="outline-hairline/50 absolute left-[4.80px] top-[12px] h-3.5 w-0 origin-top-left -rotate-90 outline outline-2 -outline-offset-1" />
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="relative h-6 w-6">
                  <div className="outline-hairline/50 absolute left-[4.80px] top-[12px] h-3.5 w-0 origin-top-left -rotate-90 outline outline-2 -outline-offset-1" />
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-foreground/10 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <ThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-foreground justify-center text-base font-normal leading-normal">
                    Free
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-foreground/10 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <ThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-foreground justify-center text-base font-normal leading-normal">
                    Individuals, light use
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="inline-flex flex-1 flex-col items-center justify-start">
          <div className="border-hairline bg-surface flex flex-col items-start justify-start gap-14 self-stretch border-b px-8 py-[23.5px]">
            <div className="flex flex-col items-start justify-start gap-5 self-stretch">
              <div className="flex flex-col items-start justify-center gap-3 self-stretch">
                <div className="bg-ai inline-flex items-center justify-center gap-2.5 overflow-hidden rounded-lg p-2">
                  <div className="relative h-6 w-6 overflow-hidden">
                    <img
                      src="purple-zap.svg"
                      alt="purple-zap"
                      className="h-full w-full"
                      height={24}
                      width={24}
                    />
                  </div>
                </div>
                <div className="text-foreground justify-center text-2xl font-semibold leading-loose">
                  Zero Pro
                </div>
              </div>
              <button
                onClick={handleUpgrade}
                className="bg-linear-to-l from-surface/0 to-surface/10 outline-hairline/10 inline-flex h-[40px] items-center justify-center gap-2.5 self-stretch overflow-hidden rounded-lg p-[3.5px] outline outline-1 -outline-offset-1"
              >
                <div className="flex items-center justify-center">
                  <div className="text-foreground/80 justify-start text-center text-base font-semibold leading-none">
                    Start 7 day free trial
                  </div>
                </div>
              </button>
            </div>
          </div>
          <div className="flex flex-col items-start justify-start self-stretch pb-6">
            <div className="inline-flex h-16 items-center justify-start gap-[5px] self-stretch px-4" />
            <div className="flex flex-col items-start justify-start self-stretch">
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Unlimited connections
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Available (full, advanced features)
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Auto labeling
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    One-click writing & replies
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Instant thread summaries
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Priority support
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Access included
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    $20 per month
                  </div>
                </div>
              </div>
              <div className="inline-flex h-14 items-center justify-start gap-2 self-stretch px-8">
                <div className="flex items-center justify-start gap-3">
                  <div className="bg-ai/20 flex h-6 w-6 items-start justify-start gap-4 rounded-full p-1.5">
                    <PurpleThickCheck className="h-3 w-3" />
                  </div>
                  <div className="text-ai justify-center text-base font-normal leading-normal">
                    Professionals, heavy email users
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
