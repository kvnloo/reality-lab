// Independent of every candidate: simulate a 32x16 pegboard directly from its grid.
export default (grid, width = 32, height = 16) => {
  const out = new Uint8Array(width);
  for (let col = 0; col < width; col++) {
    let x = col;
    for (let y = 0; y < height; y++) {
      const dir = (grid[y * width + x] << 24) >> 24;
      x += dir;
      if (x < 0) x = 0;
      else if (x >= width) x = width - 1;
    }
    out[col] = x;
  }
  return out;
};
