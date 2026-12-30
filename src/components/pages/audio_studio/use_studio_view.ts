import { useEffect, useState } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { audioStudioQuery, type AudioStudioSearch } from './audio_studio_search';

/**
 * The tab, language and item shown, kept in the URL without navigating. A navigation checks the
 * session again first: with the connection gone, or while it is being renewed, that can end in a
 * redirect, and every take not saved yet would be lost with the page.
 */
export function useStudioView(search: AudioStudioSearch) {
  const [view, setView] = useState(search);
  const [seenSearch, setSeenSearch] = useState(search);
  if (search !== seenSearch) {
    // a link to another part of the page
    setSeenSearch(search);
    setView({ ...view, ...search });
  }

  const query = audioStudioQuery(view);
  useEffect(() => {
    if (window.location.search === query) return;
    // the prototype's own: the router listens on the instance's
    History.prototype.replaceState.call(
      window.history,
      window.history.state,
      '',
      `${window.location.pathname}${query}${window.location.hash}`
    );
  }, [query]);

  const changeView = (change: AudioStudioSearch) =>
    setView((current) => ({ ...current, ...change }));
  return [view, changeView] as const;
}

/** Asks before the page is left while it has recordings nothing else has. */
export function useLeaveGuard(hasUnsavedWork: boolean) {
  useEffect(() => {
    if (!hasUnsavedWork) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // what older browsers ask for
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedWork]);

  return useBlocker({
    disabled: !hasUnsavedWork,
    enableBeforeUnload: false,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname,
    withResolver: true
  });
}
