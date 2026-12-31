// Reads towns.bin, which bin/places-dots.mjs writes and describes.

/** The spots of the towns, `[lat, long]`, in a list for each group from the smallest on. */
export function unpack(bytes) {
  const groups = [];
  let at = 0;
  const next = () => {
    let n = 0;
    let scale = 1;
    for (;;) {
      if (at >= bytes.length) throw new Error("towns.bin ends too soon");
      const byte = bytes[at++];
      n += (byte % 128) * scale;
      if (byte < 128) return n;
      scale *= 128;
    }
  };
  while (at < bytes.length) {
    let cell = 0;
    groups.push(
      Array.from({ length: next() }, () => {
        cell += next();
        return [90 - Math.floor(cell / 18_000) / 50, (cell % 18_000) / 50 - 180];
      }),
    );
  }
  return groups;
}
