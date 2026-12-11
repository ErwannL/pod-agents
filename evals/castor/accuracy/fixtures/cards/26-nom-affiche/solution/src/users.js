export function initials(name) {
  return String(name)
    .split(" ")
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();
}

/** « Prénom N. », « Prénom », « Nom » ou « Anonyme ». */
export function displayName({ firstName, lastName } = {}) {
  if (firstName && lastName) return `${firstName} ${lastName[0]}.`;
  return firstName || lastName || "Anonyme";
}
