// Independent of the spec and the candidates: try every whole number and keep the nearest to sum / 255.
// 255 is odd, so sum / 255 is never exactly halfway between two whole numbers.
export default (sum) => {
  let best = 0;
  while (Math.abs((best + 1) * 255 - sum) < Math.abs(best * 255 - sum)) best++;
  return best;
};
