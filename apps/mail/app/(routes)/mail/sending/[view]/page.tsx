import { SendingFolder } from '@/components/outreach/sending-folder';
import { Scheduled } from '@/components/mail/scheduled';
import { redirect, useLoaderData } from 'react-router';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';

export async function clientLoader({ params, request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  return { view: params.view === 'scheduled' ? ('scheduled' as const) : ('waiting' as const) };
}

export default function SendingFolderPage() {
  const { view } = useLoaderData<typeof clientLoader>();
  return (
    <div className="bg-panelLight dark:bg-panelDark m-1.5 h-[calc(100dvh-12px)] overflow-hidden rounded-2xl border md:ml-0">
      {view === 'scheduled' ? <Scheduled /> : <SendingFolder />}
    </div>
  );
}
