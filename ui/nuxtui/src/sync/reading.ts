// Counts the reads a click or key press started and that still wait for an
// answer, so the window can say it is working. What the app refreshes by
// itself does not count, and saves show progress on their own button.
import { BehaviorSubject } from 'rxjs';
import type { DirectMethodId } from './rpc-contract';

const READS = /\.(get|list|open|page|search|stats|summary)$/;

const count = new BehaviorSubject(0);

export const reading$ = count.asObservable();

export function countRead<T>(method: DirectMethodId, answer: Promise<T>): Promise<T> {
  if (!READS.test(method) || !globalThis.navigator?.userActivation?.isActive) return answer;
  count.next(count.value + 1);
  return answer.finally(() => count.next(count.value - 1));
}
