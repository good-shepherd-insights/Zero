import { useCallback, useEffect, useRef, useState } from 'react';

/** Whether there is something unsaved, and a save every 3 seconds while there is. */
export function useAutosave(save: () => void, initial: boolean, paused: boolean) {
  // The truth is the ref: an edit in the same moment as a save must stay unsaved, and by then the
  // state, which only shows it and runs the timer, may not have changed at all.
  const hasUnsavedChangesRef = useRef(initial);
  const [hasUnsavedChanges, setState] = useState(initial);
  const setHasUnsavedChanges = useCallback((is: boolean) => {
    hasUnsavedChangesRef.current = is;
    setState(is);
  }, []);

  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  useEffect(() => {
    if (!hasUnsavedChanges || paused) return;
    const timer = setInterval(() => saveRef.current(), 3000);
    return () => clearInterval(timer);
  }, [hasUnsavedChanges, paused]);

  return { hasUnsavedChanges, hasUnsavedChangesRef, setHasUnsavedChanges };
}
