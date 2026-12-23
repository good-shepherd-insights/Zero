import { errorText } from '@/lib/error-text';
import { toast } from 'sonner';

/** Runs a change and toasts how it went; without `done`, only that it failed. */
export const act = (work: Promise<unknown>, done?: string) =>
  work.then(() => done && toast.success(done)).catch((error) => toast.error(errorText(error)));
