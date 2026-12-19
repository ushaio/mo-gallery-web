import type { EditorType } from './types'

interface EditorContentSource {
  editorType: EditorType
  tiptapContent?: string | null
  milkContent?: string | null
  /** mo-editor 的原生文档模型 JSON；需要可读文本时由宿主用 markdown 转换工具处理。 */
  moContent?: string | null
}

/** Select one format explicitly; an empty selected body never restores another format. */
export function getEditorContent(source: EditorContentSource): string {
  if (source.editorType === 'milkdown') return source.milkContent ?? ''
  if (source.editorType === 'mo-editor') return source.moContent ?? ''
  return source.tiptapContent ?? ''
}

export function hasEditorContent(
  source: { contentEditorTypes: readonly EditorType[] },
  editorType: EditorType,
): boolean {
  return source.contentEditorTypes.includes(editorType)
}