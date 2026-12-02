// Align using the runner's rules, then compare the original characters for display.
const normalized = line => line.trim().replace(/[ \t]+/g, ' ');
const splitLines = text => text.replaceAll('\r', '').split('\n').filter(line => normalized(line));
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('es', { granularity: 'grapheme' }) : null;
const characters = text => segmenter ? Array.from(segmenter.segment(text), item => item.segment) : Array.from(text);

function alignment(left, right, key = value => value, limit = 64_000) {
  if (!left.length || !right.length || left.length * right.length > limit) return [];
  const a = left.map(key), b = right.map(key), stride = b.length + 1;
  const lengths = new Uint16Array((a.length + 1) * stride);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    const k = i * stride + j;
    lengths[k] = a[i] === b[j] ? 1 + lengths[k + stride + 1] : Math.max(lengths[k + stride], lengths[k + 1]);
  }
  const matches = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) matches.push([i++, j++]);
    else if (lengths[(i + 1) * stride + j] >= lengths[i * stride + j + 1]) i++;
    else j++;
  }
  return matches;
}

export function changedCharacters(expected, actual) {
  const a = characters(expected), b = characters(actual);
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  while (suffix < Math.min(a.length, b.length) - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
  const middleA = a.slice(prefix, a.length - suffix), middleB = b.slice(prefix, b.length - suffix);
  const matches = middleA.length + middleB.length <= 600 ? alignment(middleA, middleB) : [];
  const chunks = (all, keep) => {
    const parts = [];
    for (const [index, character] of all.entries()) {
      const changed = index >= prefix && index < all.length - suffix && !keep.has(index - prefix);
      if (parts.at(-1)?.changed === changed) parts.at(-1).text += character;
      else parts.push({ text: character, changed });
    }
    return parts;
  };
  return [chunks(a, new Set(matches.map(pair => pair[0]))), chunks(b, new Set(matches.map(pair => pair[1])))];
}

export function comparisonRows(expected, actual, match) {
  const left = splitLines(expected), right = splitLines(actual);
  // Long transcripts retain their full plain-text view without producing thousands of marks.
  if (left.length * right.length > 64_000 || left.length + right.length > 450) return null;
  let pairs;
  if (match === 'lines') {
    const ordered = [];
    let i = 0;
    for (const [j, line] of right.entries()) {
      if (i < left.length && normalized(left[i]) === normalized(line)) ordered.push([i++, j]);
    }
    pairs = i === left.length ? ordered : alignment(left, right, normalized);
  } else pairs = alignment(left, right, normalized);
  const rows = [];
  let i = 0, j = 0;
  for (const [nextI, nextJ] of [...pairs, [left.length, right.length]]) {
    while (i < nextI || j < nextJ) {
      const a = i < nextI ? left[i++] : null, b = j < nextJ ? right[j++] : null;
      rows.push({ expected: a, actual: b, optional: match === 'lines' && a === null });
    }
    if (i < left.length && j < right.length) rows.push({ expected: left[i++], actual: right[j++], optional: false });
  }
  return rows;
}
