export function node<K extends keyof HTMLElementTagNameMap>(tag: K, classes = '', text?: string) {
  const element = document.createElement(tag)
  element.className = classes
  if (text !== undefined) element.textContent = text
  return element
}

const paths: Record<string, string> = {
  logo: 'M2 12h4l3-7 5 14 3-7h5', media: 'M3 6h7l2 2h9v11H3z M7 12h8', inspect: 'M4 9V4h5m6 0h5v5m0 6v5h-5M4 15v5h5m3-12v8m-4-4h8',
  reveal: 'M3 12s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  science: 'M4 4v16h16 M7 15l4-6 4 4 5-7', acoustic: 'M2 12h3l2-6 4 13 4-14 2 7h5', compare: 'M3 5h7v14H3z M14 5h7v14h-7z M12 3v18',
  evidence: 'M6 3h8l4 4v14H6z M9 12h6m-6 4h6', plus: 'M12 5v14M5 12h14', down: 'M5 15v5h14v-5m-7-12v12m-4-4 4 4 4-4',
  start: 'M5 5v14m13-13-9 6 9 6z', prev: 'M5 5v14m12-12-8 5 8 5z', play: 'm8 5 11 7-11 7z',
  pause: 'M9 5v14m6-14v14', next: 'M19 5v14M7 7l8 5-8 5z', end: 'M19 5v14M6 6l9 6-9 6z',
  pan: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3',
  square: 'M5 5h14v14H5z', anchor: 'M12 3v15m-5-9h10m-13 5c0 5 4 6 8 6s8-1 8-6', close: 'm6 6 12 12M18 6 6 18',
  folder: 'M3 6h7l2 2h9v11H3z'
}

export function icon(name: string): SVGSVGElement {
  const symbol = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  symbol.setAttribute('viewBox', '0 0 24 24')
  symbol.setAttribute('fill', 'none')
  symbol.setAttribute('stroke', 'currentColor')
  symbol.setAttribute('stroke-width', '1.65')
  symbol.setAttribute('stroke-linecap', 'round')
  symbol.setAttribute('stroke-linejoin', 'round')
  symbol.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(symbol.namespaceURI, 'path')
  path.setAttribute('d', paths[name] ?? paths.square)
  symbol.append(path)
  return symbol
}

export function button(label: string, handler: (event: MouseEvent) => void, classes = '', mark?: string) {
  const element = node('button', classes, label)
  element.type = 'button'
  element.addEventListener('click', handler)
  if (mark) element.prepend(icon(mark))
  return element
}

export function iconButton(label: string, mark: string, handler: (event: MouseEvent) => void) {
  const element = button('', handler, 'icon-button', mark)
  element.setAttribute('aria-label', label)
  element.title = label
  return element
}

export const seconds = (us: number) => (us / 1_000_000).toFixed(3) + ' s'

export function timecode(us: number) {
  const ms = Math.max(0, Math.round(us / 1000))
  return [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60]
    .map(value => String(value).padStart(2, '0')).join(':') + '.' + String(ms % 1_000).padStart(3, '0')
}

export const human = (reason: string) => /^[\w-]+$/.test(reason)
  ? reason.toLowerCase().replaceAll('_', ' ').replace(/^./, value => value.toUpperCase()) : reason

export function choose<T extends string>(label: string, values: readonly (readonly [T, string])[], active: T, change: (value: T) => void) {
  const select = node('select')
  select.setAttribute('aria-label', label)
  for (const [value, text] of values) {
    const option = node('option', '', text)
    option.value = value
    option.selected = value === active
    select.append(option)
  }
  select.addEventListener('change', () => change(select.value as T))
  return select
}

export function numerical(label: string, value: number, min: number, max: number, step: number, change: (value: number) => void) {
  const input = node('input')
  input.type = 'number'
  input.min = String(min)
  input.max = String(max)
  input.step = String(step)
  input.value = String(value)
  input.setAttribute('aria-label', label)
  input.addEventListener('change', () => {
    if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) {
      input.reportValidity()
      input.value = String(value)
    } else change(input.valueAsNumber)
  })
  return input
}
