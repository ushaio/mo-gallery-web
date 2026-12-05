import { $node, $remark } from '@milkdown/kit/utils'
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model'
import { walkMarkdown } from './media'
import type { MarkdownTree } from './media'
import { normalizeTextStyle, textStyleToAttributes, TEXT_STYLE_FIELDS } from './text-style'
import type { TextStyleAttributes } from './text-style'

/**
 * 空行样式的载体。
 *
 * 空段落里没有任何文字，mark 无处附着，所以字体/字号/颜色只能存到节点属性上，
 * 而节点属性要落进 Markdown 就得有个容器：
 *
 * ```
 * :::text-style{font="hei" size="32"}
 *
 * <br data-mo-blank />
 *
 * <br data-mo-blank />
 *
 * :::
 * ```
 *
 * 标签特意不是裸 `<br />`：preset-commonmark 的 `remarkPreserveEmptyLinePlugin` 会把
 * 任意父节点下的裸 `<br />` 直接删掉（只留一个空段落），容器里的空行会连同计数一起消失。
 * 带属性的 `<br>` 不在它的匹配清单里，能活着到达解析阶段，再由本文件的 remark 插件换回
 * 空段落——这样不论插件注册顺序如何，空行数量都不会丢。
 */
const BLANK_MARKER = '<br data-mo-blank />'

const BLANK_MARKER_PATTERN = /^<br\b/i

function markdownToBlankParagraph(node: MarkdownTree): MarkdownTree {
  const value = typeof node.value === 'string' ? node.value.trim() : ''
  if (node.type !== 'html' || !BLANK_MARKER_PATTERN.test(value)) return node
  return { type: 'paragraph', children: [] }
}

/** 把容器里的空行标记换回真正的空段落；`:::text-style` 本身不产生任何可见排版。 */
export function remarkTextStyleBlocks() {
  return (tree: MarkdownTree) => {
    walkMarkdown(tree, (node) => {
      if (node.type !== 'containerDirective' || node.name !== 'text-style') return
      const children = (node.children ?? []).map(markdownToBlankParagraph)
      node.children = children.length ? children : [{ type: 'paragraph', children: [] }]
      node.data = { ...node.data, hName: 'div', hProperties: { 'data-milkdown-text-style-block': '', className: 'milkdown-text-style-block' } }
    })
  }
}

/** 编辑器的 markdown 解析链也要这一层，否则读回文档时 `<br data-mo-blank />` 无处安放。 */
export const textStyleBlockRemark = $remark('mo-text-style-block', () => remarkTextStyleBlocks)

export const textStyleBlockSchema = $node('text_style_block', () => ({
  group: 'block',
  content: 'block+',
  defining: true,
  attrs: Object.fromEntries(TEXT_STYLE_FIELDS.map((key) => [key, { default: null }])),
  parseDOM: [{
    tag: 'div[data-milkdown-text-style-block]',
    getAttrs: (dom) => normalizeTextStyle(Object.fromEntries(TEXT_STYLE_FIELDS.map((key) => [key, dom.getAttribute(`data-milkdown-${key}`)]))),
  }],
  toDOM: (node) => [
    'div',
    {
      'data-milkdown-text-style-block': '',
      ...Object.fromEntries(TEXT_STYLE_FIELDS.filter((key) => node.attrs[key]).map((key) => [`data-milkdown-${key}`, node.attrs[key]])),
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'containerDirective' && node.name === 'text-style',
    runner: (state, node, type) => {
      state.openNode(type, normalizeTextStyle(node.attributes))
      const children = node.children ?? []
      if (children.length) {
        state.next(children)
      } else {
        // 手写或外部工具删掉空行时，至少保留一行，别让 `block+` 校验把整篇解析打断
        state.openNode(type.schema.nodes.paragraph)
        state.closeNode()
      }
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'text_style_block',
    runner: (state, node) => {
      state.openNode('containerDirective', undefined, { name: 'text-style', attributes: textStyleToAttributes(node.attrs) })
      node.forEach((child) => {
        // 空行必须自己写标记：paragraph 的序列化会跳过 doc 末尾的空段落，
        // 容器里的空行不能指望它，否则最后一行会静默丢掉。
        if (child.isTextblock && child.content.size === 0) state.addNode('html', void 0, BLANK_MARKER)
        else state.next(child)
      })
      state.closeNode()
    },
  },
}))

function styleOfAttrs(attrs: unknown): TextStyleAttributes {
  return normalizeTextStyle(attrs)
}

function hasStyle(style: TextStyleAttributes): boolean {
  return Object.values(style).some(Boolean)
}

function sameStyle(left: TextStyleAttributes, right: TextStyleAttributes): boolean {
  return TEXT_STYLE_FIELDS.every((key) => (left[key] ?? null) === (right[key] ?? null))
}

function isBlank(node: ProseMirrorNode): boolean {
  return node.isTextblock && node.content.size === 0
}

/**
 * 保存侧改写：把空段落的样式写回 Markdown。
 *
 * - 读入的 `text_style_block` 先拆平，再按每行**各自的**样式重新分组：连续同款样式
 *   合成一个块，样式不同就各占一块，所以「同一次编辑里不同空行用不同字体」能完整保住。
 * - 行内已有文字的块只输出普通段落（样式由文字的 mark 承载），避免块级属性污染正文。
 * - 没有任何样式的空行保持 `<br />`，不产生新语法。
 */
export function persistEmptyLineStyles(doc: ProseMirrorNode, memory?: ReadonlyMap<number, TextStyleAttributes>): ProseMirrorNode {
  const wrapperType = doc.type.schema.nodes.text_style_block
  if (!wrapperType) return doc

  let hasWrapper = false
  for (let index = 0; index < doc.childCount; index++) {
    if (doc.child(index).type === wrapperType) { hasWrapper = true; break }
  }
  // 没有任何空行样式时保持原文档，别为一次按键多拆一遍整篇
  if (!hasWrapper && !memory?.size) return doc

  const children: ProseMirrorNode[] = []
  let run: { style: TextStyleAttributes; blocks: ProseMirrorNode[] } | null = null
  const flush = () => {
    if (!run) return
    children.push(wrapperType.create(run.style, run.blocks))
    run = null
  }
  const push = (block: ProseMirrorNode, style: TextStyleAttributes) => {
    if (!isBlank(block) || !hasStyle(style)) {
      flush()
      children.push(block)
      return
    }
    if (run && sameStyle(run.style, style)) {
      run.blocks.push(block)
      return
    }
    flush()
    run = { style, blocks: [block] }
  }

  let pos = 0
  for (let index = 0; index < doc.childCount; index++) {
    const child = doc.child(index)
    const start = pos
    pos += child.nodeSize
    if (child.type === wrapperType) {
      child.forEach((inner, offset) => {
        // 空段落的记忆位置就是它的节点起点（与插件里的 `$from.before()` 同一口径）
        push(inner, styleOfAttrs(memory?.get(start + 1 + offset) ?? child.attrs))
      })
      continue
    }
    push(child, styleOfAttrs(memory?.get(start)))
  }
  flush()

  return doc.type.create(doc.attrs, children)
}
