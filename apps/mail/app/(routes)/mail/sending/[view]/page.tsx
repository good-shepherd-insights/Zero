import { SendingFolder } from '@/components/outreach/sending-folder';
import { authProxy } from '@/lib/auth-proxy';
import { useLoaderData } from 'react-router';
import type { Route } from './+types/page';

export async function clientLoader({ params, request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) return Response.redirect(`${import.meta.env.VITE_PUBLIC_APP_URL}/login`);
  return { view: params.view === 'scheduled' ? ('scheduled' as const) : ('waiting' as const) };
}

export default function SendingFolderPage() {
  const { view } = useLoaderData<typeof clientLoader>();
  return (
    <div className="bg-panelLight dark:bg-panelDark m-1.5 h-[calc(100dvh-12px)] overflow-hidden rounded-2xl border md:ml-0">
      <SendingFolder view={view} />
    </div>
  );
}
