/**
 * BT Wave 3 Lane H6 (D-790): the maintenance ticket a room's equipment is taken down with, pure (take-down.tsx and its test):
 * titled by the asset and the room, the problem typed, a downtime from now (`takeDown`), its own request key.
 */
export function takeDownBody(asset: { assetId: string; assetName: string }, roomNumber: string, problem: string): { assetId: string; title: string; problem: string | null; priority: "high"; takeDown: true; requestKey: string } {
  const title = `${asset.assetName} · Room ${roomNumber}`.slice(0, 200);
  return { assetId: asset.assetId, title, problem: problem.trim().slice(0, 2000) || null, priority: "high", takeDown: true, requestKey: `hotel-down-${asset.assetId}-${Date.now().toString(36)}` };
}
