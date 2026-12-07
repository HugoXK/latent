/* The outcome actions an idea card may offer, kept out of `app.js` so a test can
   ask the question directly instead of matching the source text. An idea that is
   parked can only be revived; a killed idea is terminal (`packages/core/src/state.ts`
   has no outgoing edge from `killed`), so it offers nothing. */

export function outcomeActions(status) {
  const parked = status === "parked";
  const killed = status === "killed";
  return {
    park: !parked && !killed,
    kill: !parked && !killed,
    revive: parked,
  };
}
