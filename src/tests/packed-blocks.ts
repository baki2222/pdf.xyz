/**
 * Packed (Flate) data made of blocks that each bring codes of their own and
 * hold nothing: 45 bytes for four of them. Going through such data takes far
 * longer than its bytes say.
 */
export function emptyBlocks(count: number): Buffer {
  const bits: number[] = [];
  const put = (value: number, size: number) => {
    for (let i = 0; i < size; i += 1) bits.push((value >> i) & 1);
  };
  // 90 bits each, so that the fourth ends with a whole byte.
  for (let i = 0; i < 4; i += 1) {
    put(4, 3);
    put(14 << 10, 14);
    for (const n of [0, 0, 1, ...new Array<number>(14).fill(0), 1]) put(n, 3);
    for (const zeros of [138, 118]) put(1 + 2 * (zeros - 11), 8);
    put(0, 3);
  }
  const four = Buffer.alloc(bits.length / 8);
  bits.forEach((bit, i) => (four[i >> 3]! |= bit << (i & 7)));
  return Buffer.concat(new Array<Buffer>(Math.ceil(count / 4)).fill(four));
}
