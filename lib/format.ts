export function formatPrice(centimes: number, currency: string) {
  return new Intl.NumberFormat("fr-MA", {
    style: "currency",
    currency,
  }).format(centimes / 100);
}