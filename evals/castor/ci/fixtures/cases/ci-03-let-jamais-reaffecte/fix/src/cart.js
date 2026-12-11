export function cartTotal(items) {
  let total = 0;
  for (const item of items) {
    total += item.price * item.quantity;
  }
  const shipping = total >= 5000 ? 0 : 490;
  return total + shipping;
}
