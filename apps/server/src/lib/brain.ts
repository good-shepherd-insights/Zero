import { getSubscriptionFactory } from './factories/subscription-factory.registry';
import { EProviders } from '../types';
import { findMailProvider } from './mail-providers';

/**
 * Provisions the provider push channel (Gmail: Pub/Sub topic, push subscription and
 * watch) that mailbox sync uses for real-time updates. Only Gmail has one; other
 * providers rely on polling. Failures are logged and retried by the scheduled renewal.
 */
export const provisionMailboxPush = async (connection: { id: string; providerId: string }) => {
  if (!findMailProvider(connection.providerId)?.capabilities.pushSubscription) return;
  try {
    await getSubscriptionFactory(connection.providerId as EProviders).subscribe({
      body: { connectionId: connection.id },
    });
  } catch (error) {
    console.error('[mailbox-push] provisioning failed', {
      connectionId: connection.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
