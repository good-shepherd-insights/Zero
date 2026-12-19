import {
  orgShares,
  otherMailboxAccess,
  setOtherMailboxAccess,
  shareWithOrg,
  unshareWithOrg,
} from './sharing';
import { exportMemory, forgetMemory, rememberThread } from './memory';
import { compose, generateEmailSubject } from './compose';
import { generateSearchQuery } from './search';
import { webSearch } from './webSearch';
import { router } from '../../trpc';

export const aiRouter = router({
  generateSearchQuery,
  compose,
  generateEmailSubject,
  webSearch,
  exportMemory,
  rememberThread,
  forgetMemory,
  otherMailboxAccess,
  setOtherMailboxAccess,
  orgShares,
  shareWithOrg,
  unshareWithOrg,
});
