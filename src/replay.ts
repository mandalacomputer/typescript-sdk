/** Reading a keyed create or clone whose answer was replayed as its operation. */

import { MandalaError } from './errors.js';
import * as P from './paths.js';
import type { Transport } from './transport.js';

/**
 * The computer a keyed create or clone made, when its answer was replayed as
 * `{ operation_id, operation }` rather than as the computer: the shape the
 * platform replays when the first answer was lost and the call's operation has
 * since named its computer, and when the first answer was too large to keep.
 * The computer is read afresh by the id the operation names, which also
 * brings back the desktop credentials a replayed body never carries.
 *
 * Any other answer is handed back as it came, for the caller to
 * accept or refuse. A replay whose operation names no computer is refused
 * naming the operation, which is where its outcome is read.
 */
export async function replayedComputer(
  t: Transport,
  data: unknown,
  method: string,
  path: string,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const computerId = replayedComputerId(data, method, path);
  if (computerId === undefined) return data;
  return t.json('GET', P.computer(computerId), { signal });
}

/**
 * The id of the computer a replayed `{ operation_id, operation }` answer
 * names, before anything is read: `undefined` for any other answer, and a
 * refusal naming the operation when the replay names no computer.
 */
export function replayedComputerId(
  data: unknown,
  method: string,
  path: string,
): string | undefined {
  if (!P.isRecord(data) || P.isRecord(data.computer) || data.id) return undefined;
  const operationId = data.operation_id;
  if (typeof operationId !== 'string' || !operationId || !('operation' in data)) return undefined;
  const operation = data.operation;
  const computerId = P.isRecord(operation) ? operation.computer_id : undefined;
  if (typeof computerId !== 'string' || !computerId) {
    throw new MandalaError(
      `the answer to ${method} ${path} was a replay naming operation ${operationId} and no ` +
        `computer: read operations.get('${operationId}') to learn how the call ended`,
    );
  }
  return computerId;
}
