/** Отпечаток модели без отметки мастера. Порядок ключей JSON на него не влияет. */
export function wizardRevision(project: object): string {
  const text = JSON.stringify(project, (key, value: unknown) => {
    if (key === 'wizardRevision') return undefined
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < text.length; i++) hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n)
  return hash.toString(16).padStart(16, '0')
}

/** У новой страницы сравниваем с заготовкой редактора, у готовой — с результатом мастера. */
export function pageHasManualChanges<T extends { wizard?: unknown; wizardRevision?: string }>(
  page: T, blank: () => T, revision: (page: T) => string
): boolean {
  return revision(page) !== (page.wizard ? page.wizardRevision : revision(blank()))
}
