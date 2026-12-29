import { Predicate, type Cause } from 'effect';
import { getServerUserSession$ } from '~/lib/get_auth_from_cookie';
import { getPostHogClient } from '~/lib/posthog-server';
import { currentRequest } from './request_context';
import {
  contextFromRequest,
  describeCapture,
  isExpectedFailureValue,
  reportSwallowedFailure,
  wasReported,
  type FailureDetails
} from './posthog_error';

const authenticatedUserId = async (): Promise<string | undefined> => {
  try {
    const session = await getServerUserSession$();
    const userId = session?.user?.id;
    if (!Predicate.isString(userId) || userId.length === 0) return undefined;
    return userId;
  } catch (cause: unknown) {
    console.error('[posthog] session lookup failed', cause);
    return undefined;
  }
};

export const deliverPrepared = async (
  effectCause: Cause.Cause<unknown>,
  source: string,
  error: Error,
  details?: FailureDetails
): Promise<void> => {
  const request = currentRequest();
  const requestContext = request ? contextFromRequest(request) : undefined;
  const userId = requestContext?.headerDistinctId ? undefined : await authenticatedUserId();
  const plan = describeCapture(
    effectCause,
    error,
    source,
    {
      headerDistinctId: requestContext?.headerDistinctId,
      sessionId: requestContext?.sessionId,
      userId,
      method: requestContext?.method,
      pathname: requestContext?.pathname
    },
    details
  );
  if (!plan) return;

  const client = getPostHogClient();
  if (!client) return;

  await client.captureExceptionImmediate(plan.error, plan.distinctId, plan.properties);
};

/** Process-wide throws that never reached an Effect runner. */
export const reportThrownError = async (cause: unknown): Promise<void> => {
  if (wasReported(cause) || isExpectedFailureValue(cause)) return;
  await reportSwallowedFailure(cause, 'server');
};
