import { brand } from '@zero/server/brand';

/** The brand's mark from brand config: one full-colour mark on every theme. */
export function BrandLogo({
  size,
  className,
  alt = brand.name,
}: {
  size?: number;
  className?: string;
  alt?: string;
}) {
  return <img src={brand.logo} alt={alt} width={size} height={size} className={className} />;
}
