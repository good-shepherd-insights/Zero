import { PixelatedBackground } from '@/components/home/pixelated-bg';
import { BrandLogo } from '@/components/brand-logo';
import { m } from '@/paraglide/messages';
import { ArrowLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

/** The sign-up page's shell: header with back, progress and "finish later", then one card. */
export function Shell({
  title,
  description,
  width = 440,
  current,
  total,
  onBack,
  onLater,
  laterLabel = m['signup.saveLater'](),
  children,
}: {
  title: string;
  description?: string;
  width?: number;
  current: number;
  total: number;
  onBack?: () => void;
  onLater?: () => void;
  laterLabel?: string;
  children: React.ReactNode;
}) {
  const link = 'flex items-center gap-1 text-sm text-[#B7B7B7] transition-colors hover:text-white';
  return (
    <main className="dark relative flex min-h-screen w-full flex-col overflow-y-auto bg-[#0F0F0F] text-white">
      <PixelatedBackground
        className="pointer-events-none absolute left-1/2 top-[-40px] z-0 h-auto w-screen min-w-[1920px] -translate-x-1/2 object-cover"
        style={{
          mixBlendMode: 'screen',
          maskImage: 'linear-gradient(to bottom, black, transparent)',
        }}
      />
      <header className="relative z-10 flex w-full justify-center px-4 pt-6">
        <nav className="flex w-full max-w-4xl items-center justify-between gap-3 rounded-xl border-t border-[#2A2A2A] bg-[#1E1E1E] p-3 px-6">
          <div className="flex items-center gap-4">
            <BrandLogo size={28} />
            {onBack && (
              <button type="button" className={link} onClick={onBack}>
                <ArrowLeft className="h-4 w-4" />
                {m['signup.back']()}
              </button>
            )}
          </div>
          <div
            className="hidden items-center gap-1.5 sm:flex"
            role="img"
            aria-label={m['signup.progress']({ current, total })}
          >
            {Array.from({ length: total }, (_, index) => (
              <span
                key={index}
                className={cn(
                  'h-1.5 w-3 rounded-sm',
                  index < current ? 'bg-[#006FFE]' : 'bg-muted-foreground/30',
                )}
              />
            ))}
          </div>
          {onLater ? (
            <button type="button" className={link} onClick={onLater}>
              {laterLabel}
            </button>
          ) : (
            <span />
          )}
        </nav>
      </header>
      <section className="relative z-10 flex grow items-center justify-center px-4 py-16">
        <div className="w-full" style={{ maxWidth: width }}>
          <h1 className="text-center text-4xl font-medium md:text-5xl">{title}</h1>
          {description && (
            <p className="mx-auto mt-3 max-w-xl text-center text-base font-medium text-[#B7B7B7]">
              {description}
            </p>
          )}
          <div className="mt-8 space-y-4 rounded-2xl border border-[#2A2A2A] bg-[#1E1E1E]/80 p-4 shadow-md backdrop-blur-sm sm:p-6">
            {children}
          </div>
        </div>
      </section>
    </main>
  );
}

/** The white full-width button the sign-up page uses. */
export const primaryButton =
  'h-12 w-full rounded-lg bg-white text-base font-medium text-black hover:bg-white/90';
