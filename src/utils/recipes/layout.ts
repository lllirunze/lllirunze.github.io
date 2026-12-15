import type { RecipeData } from './schema'

// Approximate wrapped lines in a typical two-column recipe. ASCII generally
// takes half a Chinese character. Only compare sections, never set CSS heights.
function lines(text: string, columns: number) {
  const width = Array.from(text).reduce(
    (sum, char) => sum + (char.charCodeAt(0) < 128 ? 0.5 : 1),
    0,
  )
  return Math.ceil(width / columns)
}

export function recipeLayout(
  data: RecipeData,
  aspect: number,
): {
  layout: 'classic' | 'balanced' | 'editorial' | 'duet'
  split: boolean
} {
  const { ingredients, steps, presentation, recipe } = data
  const groups = new Set(ingredients.map(item => item.group).filter(Boolean))
  // Estimated rem, including headings, row padding and group separators.
  const list =
    4 +
    groups.size * 3 +
    ingredients.reduce((sum, item) => {
      const amount = item.note || `${item.amount} ${item.unit}`
      return sum + 1.25 + 1.5 * Math.max(lines(item.name, 9), lines(amount, 7))
    }, 0)
  const method =
    4 +
    steps.reduce(
      (sum, step) =>
        sum +
        1.6 +
        1.8 * lines(step.text, 24) +
        2 * lines(step.title || '', 24) +
        1.5 * lines(step.tip || '', 29),
      0,
    )
  const header =
    6 + 3 * lines(recipe.title, 8) + 1.75 * lines(recipe.subtitle || '', 16)
  // A 4:5 cover in a 48rem container occupies about 34rem vertically.
  const split = Math.min(list, method) >= 0.7 * Math.max(list, method)
  if ('detail' in presentation && presentation.detail) {
    return { layout: 'duet', split }
  }
  if (
    presentation.template !== 'editorial' &&
    (presentation.template === 'portrait' || aspect < 1.15)
  ) {
    if (header + list + method <= 40) return { layout: 'classic', split: false }
    if (header + list <= 42) return { layout: 'balanced', split: false }
  }
  return { layout: 'editorial', split }
}
