import { requireLandingPage } from '@/lib/landing';
import HomeContent from '@/components/home/HomeContent';

export default function HomeRoute() {
  return <HomeContent />;
}

export function clientLoader() {
  requireLandingPage();
  return null;
}
