// The Nordic model can give a weak Norwegian lead to Swedish speech.
// Apply the development rule once, after the normal startup gate. It
// never delays live text or changes a word that has already appeared.
// Use the actual Swedish score if chosen. A later strong pair of votes
// can still challenge it through Opening.
import type { Detected } from '../asr.ts'

export function openingLanguage(result: Detected): Detected {
  const { language, probability, second } = result
  if ((language !== 'nb-NO' && language !== 'nn-NO') ||
      second?.language !== 'sv-SE' || !(second.voiced >= 2 && second.voiced <= 10) ||
      !(probability > 0 && probability < 0.7 &&
        second.probability >= 0.05 && second.probability < probability &&
        second.probability >= 0.3 * probability)) return result
  return { language: second.language, probability: second.probability }
}
