import { describe, expect, it } from 'vitest';
import type { WordImageJobStatus } from '~/agents/image_batch';
import type { ImageJobCounts } from './image_batch_filters';
import {
  advanceAfterSettle,
  byQueueOrder,
  neighbourOf,
  nextAlike,
  resolveImageReviewKey,
  withJob,
  type ImageReviewKey
} from './image_review';

const press = (key: string, over: Partial<ImageReviewKey> = {}) =>
  resolveImageReviewKey({
    key,
    defaultPrevented: false,
    repeat: false,
    hasModifier: false,
    insideDialog: true,
    target: { tagName: 'DIV', isContentEditable: false },
    ownsArrows: false,
    hasNext: true,
    hasPrev: true,
    canApprove: true,
    canReject: true,
    canEdit: true,
    ...over
  });

describe('review shortcuts', () => {
  it('maps the keys, in either case', () => {
    expect(['j', 'ArrowRight', 'k', 'ArrowLeft', 'a', 'x', 'e'].map((key) => press(key))).toEqual([
      'next',
      'next',
      'prev',
      'prev',
      'approve',
      'reject',
      'edit'
    ]);
    expect(press('A')).toBe('approve');
    expect(press('r')).toBeNull();
  });

  it('leaves the keys of a field to the field', () => {
    for (const tagName of ['TEXTAREA', 'INPUT', 'SELECT']) {
      expect(press('x', { target: { tagName, isContentEditable: false } })).toBeNull();
    }
    expect(press('a', { target: { tagName: 'DIV', isContentEditable: true } })).toBeNull();
    expect(press('a', { target: null })).toBe('approve');
  });

  it('ignores held keys, shortcuts of the browser, popups and handled keys', () => {
    expect(press('a', { repeat: true })).toBeNull();
    expect(press('a', { hasModifier: true })).toBeNull();
    expect(press('a', { insideDialog: false })).toBeNull();
    expect(press('a', { defaultPrevented: true })).toBeNull();
  });

  it('does only what is possible', () => {
    expect(press('j', { hasNext: false })).toBeNull();
    expect(press('k', { hasPrev: false })).toBeNull();
    expect(press('a', { canApprove: false })).toBeNull();
    expect(press('x', { canReject: false })).toBeNull();
    expect(press('ArrowRight', { ownsArrows: true })).toBeNull();
    expect(press('j', { ownsArrows: true })).toBe('next');
  });
});

describe('stepping', () => {
  const session = { jobIds: [1, 2, 3, 4], jobId: 3 };
  const statuses =
    (states: Record<number, WordImageJobStatus>) =>
    (id: number): WordImageJobStatus | undefined =>
      states[id];

  it('knows its neighbours', () => {
    expect(neighbourOf(session, -1)).toBe(2);
    expect(neighbourOf({ ...session, jobId: 4 }, 1)).toBeNull();
  });

  it('goes round for images to review, and only ahead over applied ones', () => {
    const ready = statuses({ 1: 'ready_for_review', 2: 'applied', 3: 'applied', 4: 'rejected' });
    expect(nextAlike(session, 'ready_for_review', ready)).toBe(1);
    expect(nextAlike(session, 'applied', ready)).toBeNull();
    expect(nextAlike({ ...session, jobId: 1 }, 'applied', ready)).toBe(2);
  });

  it('goes on after the image was settled, unless another is on show by then', () => {
    const states = statuses({ 1: 'applied', 2: 'applied', 3: 'applied', 4: 'ready_for_review' });
    expect(advanceAfterSettle(session, 3, 'ready_for_review', states)?.jobId).toBe(4);
    expect(advanceAfterSettle(session, 2, 'ready_for_review', states)).toBe(session);
    expect(advanceAfterSettle(session, 3, 'failed', states)).toBe(session);
    expect(advanceAfterSettle(null, 3, 'applied', states)).toBeNull();
  });
});

describe('the batch until its refetch', () => {
  type Job = { id: number; status: WordImageJobStatus };
  type Batch = { counts: ImageJobCounts & { total: number }; jobs: Job[] };
  const counts: Batch['counts'] = {
    total: 2,
    staged: 0,
    queued: 0,
    submitted: 0,
    processing: 0,
    ready_for_review: 2,
    applied: 0,
    rejected: 0,
    failed: 0,
    cancelled: 0
  };
  const batch: Batch = {
    counts,
    jobs: [
      { id: 1, status: 'ready_for_review' },
      { id: 2, status: 'ready_for_review' }
    ]
  };

  it('moves the counts with the job', () => {
    const after = withJob<Job, Batch>(batch, 2, (job) => ({ ...job, status: 'applied' }));
    expect(after.jobs.map((job) => job.status)).toEqual(['ready_for_review', 'applied']);
    expect(after.counts).toMatchObject({ total: 2, ready_for_review: 1, applied: 1 });
    expect(batch.counts.applied).toBe(0);
  });

  it('is left alone when the job is not in it', () => {
    expect(withJob<Job, Batch>(batch, 9, (job) => job)).toBe(batch);
  });

  it('lists failures first, then what is closest to done', () => {
    const order: Job['status'][] = ['staged', 'submitted', 'failed', 'processing', 'queued'];
    expect(order.map((status) => ({ status })).sort(byQueueOrder)).toEqual(
      ['failed', 'processing', 'submitted', 'queued', 'staged'].map((status) => ({ status }))
    );
  });
});
