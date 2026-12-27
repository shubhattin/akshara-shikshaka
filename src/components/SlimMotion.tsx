import { domAnimation, LazyMotion } from 'framer-motion';
import type { ReactNode } from 'react';

/**
 * Animates the `m.*` elements inside it (`import * as m from 'framer-motion/m'`). They are
 * `motion.*` without the code for layout animations and dragging: use them on public pages, and
 * `motion.*` only where `layout`, `layoutId` or `drag` is needed.
 */
export const SlimMotion = ({ children }: { children: ReactNode }) => (
  <LazyMotion features={domAnimation}>{children}</LazyMotion>
);
