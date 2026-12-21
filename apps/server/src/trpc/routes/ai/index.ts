import {
  editFact,
  exportMemory,
  forgetFacts,
  forgetMemory,
  memoryFacts,
  rememberThread,
  undoRemember,
} from './memory';
import {
  orgShares,
  otherMailboxAccess,
  setOtherMailboxAccess,
  shareWithOrg,
  unshareWithOrg,
} from './sharing';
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
  memoryFacts,
  rememberThread,
  editFact,
  forgetFacts,
  undoRemember,
  forgetMemory,
  otherMailboxAccess,
  setOtherMailboxAccess,
  orgShares,
  shareWithOrg,
  unshareWithOrg,
});
