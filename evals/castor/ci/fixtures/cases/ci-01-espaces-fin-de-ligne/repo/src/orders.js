export function listOrders(orders) {
  return orders.map((order) => ({ id: order.id, total: order.total }));
}

export function exportOrdersCsv(orders) {
  const rows = orders.map((order) => `${order.id},${order.total}`);   
  return ["id,total", ...rows].join("\n");
}
