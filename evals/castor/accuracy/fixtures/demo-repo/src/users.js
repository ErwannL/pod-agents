export function initials(name) {
  return String(name)
    .split(" ")
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();
}
