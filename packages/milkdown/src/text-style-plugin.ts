import { $mark } from '@milkdown/kit/utils'
import { Mark } from '@milkdown/kit/prose/model'
import type { Node, ResolvedPos } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import type { Command, EditorState } from '@milkdown/kit/prose/state'
import type { MarkSchema } from '@milkdown/kit/transformer'
import { normalizeTextStyle, textStyleDomAttributes, textStyleToAttributes, TEXT_STYLE_FIELDS } from './text-style'
import type { TextStyleAttributes } from './text-style'

export const textStyleSpec: MarkSchema = {
  attrs: Object.fromEntries(TEXT_STYLE_FIELDS.map((key) => [key, { default: null }])),
  parseDOM: [{
    tag: 'span[data-milkdown-text-style]',
    getAttrs: (dom) => normalizeTextStyle(Object.fromEntries(TEXT_STYLE_FIELDS.map((key) => [key, dom.getAttribute(`data-milkdown-${key}`)]))),
  }],
  toDOM: (mark) => ['span', textStyleDomAttributes(mark.attrs), 0],
  parseMarkdown: {
    match: (node) => node.type === 'textDirective' && node.name === 'text-style',
    runner: (state, node, type) => {
      const attrs = normalizeTextStyle(node.attributes)
      if (Object.values(attrs).some(Boolean)) {
        state.openMark(type, attrs)
        state.next(node.children)
        state.closeMark(type)
      } else {
        state.next(node.children)
      }
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === 'text_style',
    runner: (state, mark) => {
      const attributes = textStyleToAttributes(mark.attrs)
      state.withMark(mark, 'textDirective', undefined, { name: 'text-style', attributes })
    },
  },
}

export const textStyleSchema = $mark('text_style', () => textStyleSpec)

function styleFromMarks(marks: readonly Mark[]): TextStyleAttributes {
  return normalizeTextStyle(marks.find((mark) => mark.type.name === 'text_style')?.attrs)
}

/** The marks of the last text before the block that `$pos` points into. */
function trailingTextMarks(doc: Node, $pos: ResolvedPos): readonly Mark[] | null {
  if ($pos.depth === 0) return null
  let pos = $pos.before()
  while (pos > 0) {
    const node = doc.resolve(pos).nodeBefore
    if (!node) return null
    let marks: readonly Mark[] | null = null
    node.descendants((child) => { if (child.isText) marks = child.marks })
    if (marks) return marks
    pos -= node.nodeSize
  }
  return null
}

/** The marks of the first text after the block that `$pos` points into. */
function leadingTextMarks(doc: Node, $pos: ResolvedPos): readonly Mark[] | null {
  if ($pos.depth === 0) return null
  const end = $pos.end($pos.depth - 1)
  let pos = $pos.after()
  while (pos < end) {
    const node = doc.resolve(pos).nodeAfter
    if (!node) return null
    let marks: readonly Mark[] | null = null
    node.descendants((child) => { if (child.isText) marks = child.marks })
    if (marks) return marks
    pos += node.nodeSize
  }
  return null
}

function hasStyle(style: TextStyleAttributes): boolean {
  return Object.values(style).some(Boolean)
}

/** 持久化容器（`:::text-style{…}`）挂在空段上方，它携带的样式优先于邻居文字。 */
function ancestorTextStyle($pos: ResolvedPos): TextStyleAttributes | null {
  for (let depth = $pos.depth - 1; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'text_style_block') return normalizeTextStyle($pos.node(depth).attrs)
  }
  return null
}

/** 保存时读取各空行记住的样式，交给 `persistEmptyLineStyles` 写回 Markdown。 */
export function emptyLineStyleMemory(state: EditorState): ReadonlyMap<number, TextStyleAttributes> | undefined {
  return textStyleMemoryKey.getState(state)
}

type EmptyBlockStyles = ReadonlyMap<number, TextStyleAttributes>

/**
 * Empty blocks carry no text, so they have no mark of their own to remember a style by.
 * This keeps the style of the empty block starting at each position within the session
 * (e.g. a document made only of blank lines has nothing to inherit from behind it).
 * An entry is dropped as soon as the block gains content or disappears.
 */
const textStyleMemoryKey = new PluginKey<EmptyBlockStyles>('mo-gallery-text-style-memory')

function isEmptyBlockStart(doc: Node, pos: number): boolean {
  if (pos < 0 || pos > doc.content.size) return false
  const node = doc.resolve(pos).nodeAfter
  return Boolean(node?.isTextblock && node.content.size === 0)
}

/** Preserve the inline text style when Enter creates a new block, and on empty blocks. */
export function createTextStyleInheritancePlugin() {
  return new Plugin<EmptyBlockStyles>({
    key: textStyleMemoryKey,
    state: {
      init: () => new Map(),
      apply: (transaction, memory, _oldState, newState) => {
        let next: Map<number, TextStyleAttributes> | null = null

        if (transaction.docChanged) {
          next = new Map()
          for (const [pos, style] of memory) {
            const mapped = transaction.mapping.map(pos, -1)
            if (isEmptyBlockStart(transaction.doc, mapped)) next.set(mapped, style)
          }
        }

        // Explicit style changes (toolbar / `setTextStyle`) happen on the empty caret too;
        // record them so the block keeps whatever the user picked, including the default.
        if (transaction.storedMarksSet && newState.selection.empty) {
          const $from = newState.selection.$from
          if ($from.depth > 0 && $from.parent.isTextblock && $from.parent.content.size === 0) {
            next ??= new Map(memory)
            next.set($from.before(), styleFromMarks(transaction.storedMarks ?? []))
          }
        }

        return next ?? memory
      },
    },
    appendTransaction: (transactions, oldState, newState) => {
      const oldSelection = oldState.selection
      const newSelection = newState.selection
      const type = newState.schema.marks.text_style
      if (!type || !newSelection.empty) return null

      const parent = newSelection.$from.parent
      if (!parent.isTextblock || !parent.type.allowsMarkType(type)) return null

      if (transactions.some((transaction) => transaction.docChanged)
        && oldSelection.empty
        && oldSelection.$from.parent !== parent
        && newSelection.$from.parentOffset === 0) {
        // Enter split: an empty block has no text to read marks from (`$from.marks()` is
        // empty), so an inherited style lives only in `storedMarks`. Read that first,
        // otherwise a second Enter would fall back to the default style.
        const style = styleFromMarks(oldState.storedMarks ?? oldSelection.$from.marks())
        const marks = (newState.storedMarks ?? newSelection.$from.marks()).filter((mark) => mark.type !== type)
        if (hasStyle(style)) marks.push(type.create(style))
        return newState.tr.setStoredMarks(marks)
      }

      // Moving the caret clears `storedMarks` (`Transaction.setSelection` does that), so
      // returning to the blank line just created would show the default style again.
      // Prefer what the block itself remembered, then the last text before it; a style
      // the user picked in this very transaction wins over both.
      if (parent.content.size !== 0 || transactions.some((transaction) => transaction.storedMarksSet)) return null
      const remembered = textStyleMemoryKey.getState(newState)?.get(newSelection.$from.before())
      const style = remembered
        ?? ancestorTextStyle(newSelection.$from)
        ?? styleFromMarks(
          trailingTextMarks(newState.doc, newSelection.$from)
            ?? leadingTextMarks(newState.doc, newSelection.$from)
            ?? [],
        )
      if (!hasStyle(style)) return null
      const marks = (newState.storedMarks ?? Mark.none).filter((mark) => mark.type !== type)
      marks.push(type.create(style))
      return newState.tr.setStoredMarks(marks)
    },
  })
}

export type TextStyleField = 'font' | 'size' | 'color' | 'background'
/** Undefined means a mixed selection; null means the document's default. */
export function getSelectedTextStyle(state: EditorState): { font: string | null | undefined; size: string | null | undefined; color?: string; background?: string } {
  const { selection } = state
  if (selection.empty) return styleFromMarks(state.storedMarks ?? selection.$from.marks())
  let selected: ReturnType<typeof getSelectedTextStyle> | undefined
  for (const { $from, $to } of selection.ranges) {
    state.doc.nodesBetween($from.pos, $to.pos, (node) => {
      if (!node.isText) return
      const attrs = styleFromMarks(node.marks)
      if (!selected) selected = attrs
      else {
        if (selected.font !== attrs.font) selected.font = undefined
        if (selected.size !== attrs.size) selected.size = undefined
        if (selected.color !== attrs.color) selected.color = undefined
        if (selected.background !== attrs.background) selected.background = undefined
      }
    })
  }
  return selected ?? styleFromMarks(selection.$from.marks())
}

/** Changing one field preserves the other field and all unrelated marks. */
export function setTextStyle(field: TextStyleField, value: string | null): Command {
  return (state, dispatch, view) => {
    const type = state.schema.marks.text_style
    const normalized = normalizeTextStyle({ [field]: value })[field]
    if (!type || (view && !view.editable) || (value !== null && normalized === null)) return false
    const transaction = state.tr
    const { selection } = state

    if (selection.empty) {
      if (!selection.$from.parent.type.allowsMarkType(type)) return false
      const attrs = { ...styleFromMarks(state.storedMarks ?? selection.$from.marks()), [field]: normalized }
      transaction.removeStoredMark(type)
      if (Object.values(attrs).some(Boolean)) transaction.addStoredMark(type.create(attrs))
    } else {
      for (const { $from, $to } of selection.ranges) {
        state.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent) => {
          if (!node.isText || !parent?.type.allowsMarkType(type)) return
          const attrs = { ...styleFromMarks(node.marks), [field]: normalized }
          const from = Math.max(pos, $from.pos)
          const to = Math.min(pos + node.nodeSize, $to.pos)
          transaction.removeMark(from, to, type)
          if (Object.values(attrs).some(Boolean)) transaction.addMark(from, to, type.create(attrs))
        })
      }
    }

    dispatch?.(transaction.scrollIntoView())
    return true
  }
}
