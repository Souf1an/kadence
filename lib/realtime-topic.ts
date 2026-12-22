// The kitchen board's channel name, shared by the browser and the server. The database trigger
// (notify_orders_changed) and the policy on realtime.messages build the same string.
export const kitchenTopic = (restaurantId: string) => `kitchen:${restaurantId}:orders`;
