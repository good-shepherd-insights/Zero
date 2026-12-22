import { atom, useAtom } from 'jotai';

type Config = {
  value: string;
  highlight: string;
  folder: string;
  isLoading?: boolean;
  isAISearching?: boolean;
};

const configAtom = atom<Config>({
  value: '',
  highlight: '',
  folder: '',
  isLoading: false,
  isAISearching: false,
});

/**
 * The search a folder's list uses. One tied to another folder (the inbox's category filter,
 * folder 'inbox') doesn't apply; a person's own search (folder '') applies everywhere.
 */
export const listQuery = (search: Config, folder?: string) =>
  !search.folder || search.folder === folder ? search.value : '';

export function useSearchValue() {
  return useAtom(configAtom);
}
