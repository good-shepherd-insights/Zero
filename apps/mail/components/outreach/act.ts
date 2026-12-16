import { errorText } from '@/lib/outreach/rules';
import { toast } from 'sonner';

/** Runs a change and toasts how it went. */
export const act = (work: Promise<unknown>, done: string) =>
  work.then(() => toast.success(done)).catch((error) => toast.error(errorText(error)));
