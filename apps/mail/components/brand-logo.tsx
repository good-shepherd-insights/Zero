import { brand } from '@zero/server/brand';
import { cn } from '@/lib/utils';

/**
 * The brand's logo from brand config. By default it follows the theme; `on` pins the
 * version made for a dark or light background (for screens that are always one colour).
 */
export function BrandLogo({
  size,
  className,
  alt = brand.name,
  on,
}: {
  size?: number;
  className?: string;
  alt?: string;
  on?: 'dark' | 'light';
}) {
  const logo = (src: string, extra?: string) => (
    <img src={src} alt={alt} width={size} height={size} className={cn(className, extra)} />
  );
  if (on) return logo(brand.logo[on]);
  return (
    <>
      {logo(brand.logo.light, 'dark:hidden')}
      {logo(brand.logo.dark, 'hidden dark:block')}
    </>
  );
}
