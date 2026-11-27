// Bidirectional text helpers. Client-safe.
//
// isolate(): wraps a value in Unicode FIRST STRONG ISOLATE (U+2068) ... POP DIRECTIONAL ISOLATE
// (U+2069), so a value of unknown or opposite direction (a Latin restaurant name in an Arabic title,
// a price with Latin digits, a date) is laid out as ONE unit and cannot pull the separator next to it
// ("·", "–", "/") or the surrounding words out of order. Invisible; screen readers ignore it.
export function isolate(value: string): string {
  return `⁨${value}⁩`;
}
