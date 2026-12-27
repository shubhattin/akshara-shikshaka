import { useEffect, useState, type ComponentType, type ReactNode } from 'react';

/**
 * A component downloaded apart from its page, for dialogs and panels that start closed.
 *
 * Unlike `React.lazy`, one that is already downloaded renders at once (no frame of fallback), and a
 * failed download keeps the fallback, tried again on the next mount, instead of failing the page.
 */
export function deferredComponent<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<ComponentType<P> | undefined> | undefined;

  const preload = () => {
    loading ??= load().then(
      (component) => (loaded = component),
      (error) => {
        console.error('Could not load a part of the page:', error);
        loading = undefined;
        return undefined;
      }
    );
    return loading;
  };

  function Deferred({ fallback = null, ...props }: P & { fallback?: ReactNode }) {
    const [Component, setComponent] = useState(() => loaded);
    useEffect(() => {
      if (Component) return;
      let mounted = true;
      void preload().then((component) => {
        if (mounted && component) setComponent(() => component);
      });
      return () => {
        mounted = false;
      };
    }, [Component]);
    // SAFETY: `props` is P without the `fallback` this wrapper adds
    return Component ? <Component {...(props as P)} /> : fallback;
  }

  return Object.assign(Deferred, { preload });
}

type Preloadable = { preload: () => Promise<object | undefined> };

/** Download deferred components once the page has settled, so opening them does not wait. */
export function usePreloadWhenIdle(...components: Preloadable[]) {
  useEffect(() => {
    const preload = () => components.forEach((component) => void component.preload());
    // Safari has no requestIdleCallback
    if (!('requestIdleCallback' in window)) {
      const timer = setTimeout(preload, 1500);
      return () => clearTimeout(timer);
    }
    const id = requestIdleCallback(preload, { timeout: 4000 });
    return () => cancelIdleCallback(id);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- module constants, preloaded once
  }, []);
}
