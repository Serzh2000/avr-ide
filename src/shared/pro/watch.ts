/** Автоматическое наблюдение читает переменную или её поля. */
export function safeWatch(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(value)
}
