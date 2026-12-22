import { useActiveConnection } from '@/hooks/use-connections';
import { Contacts } from '@/components/contacts/contacts';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import { redirect } from 'react-router';

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  return null;
}

export default function ContactsPage() {
  const { data: mailbox } = useActiveConnection();
  return (
    <div className="bg-panelLight dark:bg-panelDark m-1.5 h-[calc(100dvh-12px)] overflow-hidden rounded-2xl border md:ml-0">
      {mailbox && <Contacts key={mailbox.id} connectionId={mailbox.id} />}
    </div>
  );
}
