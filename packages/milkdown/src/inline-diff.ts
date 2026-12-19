import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { diffOps } from './polish-diff'

export const inlineDiffKey = new PluginKey<DecorationSet>('MILKDOWN_INLINE_DIFF')

/**
 * 编辑器内联 diff：删除的内容在原文上划线、新增的内容以挂件插进原位置，
 * 文档本身一个字都不改。确认写入仍走原有的替换事务，所以可以整步撤销。
 */
export const inlineDiffPlugin = $prose(() => new Plugin<DecorationSet>({
  key: inlineDiffKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, value) {
      const meta = tr.getMeta(inlineDiffKey)
      if (meta !== undefined) return meta as DecorationSet
      return tr.docChanged ? DecorationSet.empty : value
    },
  },
  props: {
    decorations: state => inlineDiffKey.getState(state) ?? DecorationSet.empty,
  },
  // 对照期间锁住正文：位置一旦移动，内联标记和确认后的替换都无法再对回原文。
  filterTransaction(tr, state) {
    const set = inlineDiffKey.getState(state)
    if (!set || set.find().length === 0) return true
    if (tr.getMeta(inlineDiffKey) !== undefined) return true
    return !tr.docChanged
  },
}))

interface FlatText {
  text: string
  segments: Array<{ start: number; end: number; from: number }>
}

const BLOCK_SEPARATOR = '\n\n'

/** 把文档展平成正文本 + 每段文字在文档里的起点，与 text-edit 的定位口径一致。 */
function flatten(doc: ProseNode): FlatText {
  const parts: string[] = []
  const segments: FlatText['segments'] = []
  let length = 0
  let lastBlock: ProseNode | null = null
  doc.descendants((node, pos, parent) => {
    if (!node.isText) return true
    if (parent !== lastBlock) {
      if (length > 0) {
        parts.push(BLOCK_SEPARATOR)
        length += BLOCK_SEPARATOR.length
      }
      lastBlock = parent
    }
    const value = node.text ?? ''
    segments.push({ start: length, end: length + value.length, from: pos })
    parts.push(value)
    length += value.length
    return false
  })
  return { text: parts.join(''), segments }
}

/** 正文本里的偏移 → 文档里可以挂一个内联挂件的位置。 */
function insertionPoint(segments: FlatText['segments'], offset: number, docSize: number): { pos: number; side: -1 | 1 } {
  for (const segment of segments) {
    if (offset > segment.start && offset < segment.end) {
      return { pos: segment.from + (offset - segment.start), side: 1 }
    }
    if (offset === segment.start) return { pos: segment.from, side: -1 }
    if (offset === segment.end) return { pos: segment.from + (segment.end - segment.start), side: 1 }
  }
  const next = segments.find(segment => segment.start > offset)
  if (next) return { pos: next.from, side: -1 }
  const last = segments[segments.length - 1]
  return {
    pos: last ? last.from + (last.end - last.start) : Math.min(1, docSize),
    side: 1,
  }
}

export function buildInlineDiff(doc: ProseNode, next: ProseNode): DecorationSet {
  const before = flatten(doc)
  const after = flatten(next)
  if (before.text === after.text) return DecorationSet.empty

  const decorations: Decoration[] = []
  let offset = 0
  for (const op of diffOps(before.text, after.text)) {
    if (op.type === 'same') {
      offset += op.text.length
      continue
    }
    if (op.type === 'remove') {
      const start = offset
      const end = offset + op.text.length
      for (const segment of before.segments) {
        const from = Math.max(start, segment.start)
        const to = Math.min(end, segment.end)
        if (from >= to) continue
        decorations.push(Decoration.inline(
          segment.from + (from - segment.start),
          segment.from + (to - segment.start),
          { class: 'milkdown-diff-removed' },
        ))
      }
      offset = end
      continue
    }
    const at = insertionPoint(before.segments, offset, doc.content.size)
    decorations.push(Decoration.widget(at.pos, () => {
      const span = document.createElement('span')
      span.className = 'milkdown-diff-added'
      span.textContent = op.text
      return span
    }, { side: at.side }))
  }
  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

export function clearInlineDiff(view: EditorView): void {
  view.dispatch(view.state.tr.setMeta(inlineDiffKey, DecorationSet.empty).setMeta('addToHistory', false))
}
