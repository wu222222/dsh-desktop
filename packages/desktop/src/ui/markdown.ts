import { marked } from 'marked'
import DOMPurify from 'dompurify'

marked.setOptions({ gfm: true, breaks: true })

/**
 * Render assistant markdown to sanitized HTML. The model's output is
 * semi-trusted but can contain raw HTML, so every byte passes through
 * DOMPurify before touching the DOM (CSP-friendly, no inline handlers).
 */
export function renderMarkdown(text: string): string {
  if (text === '') return ''
  const raw = marked.parse(text, { async: false }) as string
  return DOMPurify.sanitize(raw)
}
