export interface OutcomeActions {
  park: boolean;
  kill: boolean;
  revive: boolean;
}

export function outcomeActions(status: string): OutcomeActions;
