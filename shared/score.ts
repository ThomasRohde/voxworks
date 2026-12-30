export function score(ref: string, actual: string, locale: string) {
  const tokenize = (s: string) =>
    s
      .normalize('NFC')
      .toLocaleLowerCase(locale)
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  const a = tokenize(ref),
    b = tokenize(actual)
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  a.forEach((v, i) => {
    const next = [i + 1]
    b.forEach((w, j) => next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(v !== w))))
    row = next
  })
  return { errors: row[b.length], words: a.length }
}
