import { useState } from 'react';

/** `value`, or while it is null the last non-null value it had (state adjusted during render). */
export const useLastNonNull = <V>(value: V | null) => {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  return value ?? last;
};
