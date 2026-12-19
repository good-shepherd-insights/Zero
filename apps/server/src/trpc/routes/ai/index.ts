import { compose, generateEmailSubject } from './compose';
import { generateSearchQuery } from './search';
import { webSearch } from './webSearch';
import { exportMemory, forgetMemory, rememberThread } from './memory';
import { router } from '../../trpc';

export const aiRouter = router({
  generateSearchQuery,
  compose,
  generateEmailSubject,
  webSearch,
  exportMemory,
  rememberThread,
  forgetMemory,
});
