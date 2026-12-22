import type { Calibrator } from "@latent/core";

/**
 * The owner-scoped store surface `StoreCalibrator` writes to. Kept structural
 * so the class can be tested with a small fake as well as the real store.
 */
export interface CalibrationRecordStore {
  appendCalibrationRecord(
    prediction: { id: string; confidence: number },
    outcome: { id: string; value: boolean },
    ownerId: string,
    at?: Date,
  ): void;
}

/**
 * `#710`: the `Calibrator` port backed by the store's append-only
 * `calibration_records` table. Construct one per owner; every write passes that
 * owner explicitly, so a missing owner fails at the store boundary instead of
 * landing in a shared default.
 */
export class StoreCalibrator implements Calibrator {
  readonly #store: CalibrationRecordStore;
  readonly #ownerId: string;
  readonly #now: () => Date;

  constructor(
    store: CalibrationRecordStore,
    ownerId: string,
    now: () => Date = () => new Date(),
  ) {
    this.#store = store;
    this.#ownerId = ownerId;
    this.#now = now;
  }

  /**
   * Append the pair synchronously. A caller already holding a store transaction
   * calls this so a failed append throws inside the transaction and rolls the
   * whole pair back; `record()` is the promise-returning port for other callers.
   */
  append(
    prediction: { id: string; confidence: number },
    outcome: { id: string; value: boolean },
  ): void {
    this.#store.appendCalibrationRecord(
      prediction,
      outcome,
      this.#ownerId,
      this.#now(),
    );
  }

  async record(
    prediction: { id: string; confidence: number },
    outcome: { id: string; value: boolean },
  ): Promise<void> {
    this.append(prediction, outcome);
  }
}
