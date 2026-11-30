// dict.js
// Loads the word list and answers two questions:
//   has(word)        is this a real word?
//   examples(frag)   which real words contain this string?

export async function loadDictionary(sources) {
  const texts = await Promise.all(sources.map(fetchFirst));
  const words = new Set();
  for (const text of texts) {
    const list = text.trim().startsWith('[') ? JSON.parse(text) : text.split(/\s+/);
    for (const w of list) {
      // lowercase letters only: skips proper nouns, contractions, hyphens
      if (typeof w === 'string' && /^[a-z]+$/.test(w)) words.add(w);
    }
  }
  if (words.size < 1000) throw new Error('The word list looks empty or broken.');
  const list = [...words];
  return {
    size: words.size,
    has: (w) => words.has(String(w).toLowerCase()),
    examples(frag, n = 5, skip = '') {
      const f = frag.toLowerCase(), s = skip.toLowerCase();
      const hits = list.filter((w) => w.length >= 4 && w.length > f.length && w !== s && w.includes(f));
      hits.sort((a, b) => (a.length - b.length) || (a < b ? -1 : 1));
      return hits.slice(0, n).map((w) => w.toUpperCase());
    },
  };
}

// Each source is one address or a list of backup addresses for the same file.
async function fetchFirst(source) {
  const mirrors = Array.isArray(source) ? source : [source];
  let lastError;
  for (const url of mirrors) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } catch (e) { lastError = e; }
  }
  throw new Error('Could not load ' + mirrors[0] + ' (' + (lastError && lastError.message) + ')');
}
