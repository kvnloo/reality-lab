// Independent of the spec and the candidates: count samples taken by the time a frame is shown.
export default (frame) => {
  let index = 0;
  while ((index + 1) * 24 <= frame * 25) index++;
  return index;
};
