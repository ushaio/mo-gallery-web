import { dynamicTool, generateText, jsonSchema, stepCountIs, streamText } from 'ai'
import type { LanguageModel } from 'ai'

import type { EditorAiChatMessage, EditorAiEndpoint } from '../../types'
import type {
  EditorAiReasoningEffort,
  EditorAiRuntimeTool,
  EditorAiStreamEvent,
  EditorAiUsage,
} from '../../stream'
import { createAbortError, normalizeAiError } from './errors'
import { toVercelAiModelInput } from './messages'
import { createVercelAiLanguageModel } from './provider'
import { toJsonSafeValue } from './tool-output'

export interface StreamVercelAiTextOptions {
  endpoint: EditorAiEndpoint
  model: string
  messages: EditorAiChatMessage[]
  temperature: number
  reasoningEffort?: EditorAiReasoningEffort
  signal?: AbortSignal
  onChunk: (text: string) => void
  onEvent?: (event: EditorAiStreamEvent) => void
  onUsage?: (usage: EditorAiUsage) => void
  tools?: Record<string, EditorAiRuntimeTool>
  /**
   * 工具循环的步数上限（一个模型响应算一步，并行工具调用同属一步）。
   *
   * 多步任务 6 步不够：照片成文的典型走法是「读页面+技能+查照片事实 → 采访 → 成文」，
   * 中途再加一两次核对就到 6 步——上限一到循环直接掐断，模型还一字未写，界面只剩
   * 「模型未返回内容」（2026-10-25 桌面端实测）。默认 12：够走完整条链，仍兜得住失控循环。
   */
  stopAfterSteps?: number
  /** Internal injection point for tests and custom runtimes. */
  languageModel?: LanguageModel
}

function toVercelTools(tools?: Record<string, EditorAiRuntimeTool>) {
  if (!tools || Object.keys(tools).length === 0) return undefined
  return Object.fromEntries(Object.entries(tools).map(([name, definition]) => [name, dynamicTool({
    description: definition.description,
    inputSchema: jsonSchema(definition.inputSchema),
    // 返回值必须先净化为纯 JSON：SDK 会把工具结果原样放进下一轮消息，class 实例
    // （Wails 绑定返回的就是 class）、Date、数组里的 undefined 都会让下一步校验抛
    // "Invalid prompt: The messages do not match the ModelMessage[] schema."。见 tool-output.ts。
    execute: async (input, options) => toJsonSafeValue(await definition.execute(input, {
      signal: options.abortSignal,
      toolCallId: options.toolCallId,
    })),
  })]))
}

export async function streamVercelAiText(
  options: StreamVercelAiTextOptions,
): Promise<string> {
  try {
    const input = toVercelAiModelInput(options.messages)
    const result = streamText({
      model: options.languageModel
        ?? createVercelAiLanguageModel(options.endpoint, options.model),
      ...input,
      temperature: options.temperature,
      ...(options.reasoningEffort ? {
        providerOptions: {
          'mo-gallery': { reasoningEffort: options.reasoningEffort },
        },
      } : {}),
      abortSignal: options.signal,
      tools: toVercelTools(options.tools),
      stopWhen: options.tools ? stepCountIs(options.stopAfterSteps ?? 12) : undefined,
    })

    let fullText = ''
    const responseActivityId = 'response-0'
    let step = 0
    let textSegment = 0
    let continuingText = false
    let completed = false
    let responseStarted = false
    try {
      for await (const part of result.fullStream) {
        let event: EditorAiStreamEvent | null = null
        if (part.type === 'abort') throw createAbortError(options.signal?.reason)
        if (part.type === 'reasoning-delta' || part.type === 'tool-input-start' || part.type === 'tool-call' || part.type === 'tool-result' || part.type === 'tool-error') continuingText = false
        if (part.type === 'start') {
          responseStarted = true
          event = { type: 'response-start', id: responseActivityId }
        } else if (part.type === 'start-step') {
          step += 1
          fullText = ''
          continuingText = false
        } else if (part.type === 'text-delta') {
          if (!continuingText) {
            textSegment += 1
            fullText = ''
            continuingText = true
          }
          fullText += part.text
          options.onChunk(part.text)
          event = { type: 'text-delta', id: `${responseActivityId}-text-${step}-${textSegment}`, text: part.text }
        } else if (part.type === 'reasoning-delta') {
          event = { type: 'reasoning-delta', id: `${responseActivityId}-reasoning-${step}-${part.id}`, text: part.text }
        } else if (part.type === 'tool-input-start') {
          event = { type: 'tool-input-start', id: part.id, name: part.toolName }
        } else if (part.type === 'tool-input-delta') {
          event = { type: 'tool-input-delta', id: part.id, delta: part.delta }
        } else if (part.type === 'tool-call') {
          event = { type: 'tool-call', id: part.toolCallId, name: part.toolName, input: part.input }
        } else if (part.type === 'tool-result') {
          event = {
            type: 'tool-result', id: part.toolCallId, name: part.toolName,
            input: part.input, output: part.output,
          }
        } else if (part.type === 'tool-error') {
          event = {
            type: 'tool-error', id: part.toolCallId, name: part.toolName, input: part.input,
            error: part.error instanceof Error ? part.error.message : String(part.error),
          }
        } else if (part.type === 'error') {
          throw part.error
        } else if (part.type === 'finish') {
          const usage: EditorAiUsage = {
            inputTokens: part.totalUsage.inputTokens,
            outputTokens: part.totalUsage.outputTokens,
            reasoningTokens: part.totalUsage.outputTokenDetails.reasoningTokens,
            cacheReadTokens: part.totalUsage.inputTokenDetails.cacheReadTokens,
          }
          if (Object.values(usage).some(value => typeof value === 'number')) {
            options.onUsage?.(usage)
          }
          if (part.finishReason !== 'stop') throw new Error(`Agent response did not complete (${part.finishReason})`)
          options.signal?.throwIfAborted()
          completed = true
          event = { type: 'text-final', id: `${responseActivityId}-text-${step}-${textSegment}`, text: fullText }
        }
        if (event) options.onEvent?.(event)
      }
    } finally {
      if (responseStarted) options.onEvent?.({ type: 'response-end', id: responseActivityId })
    }

    options.signal?.throwIfAborted()
    if (!completed) throw new Error('Agent stream ended before completion')
    return fullText
  } catch (error) {
    if (options.signal?.aborted) throw createAbortError(options.signal.reason)
    throw normalizeAiError(error)
  }
}

export interface GenerateVercelAiTextOptions {
  endpoint: EditorAiEndpoint
  model: string
  messages: EditorAiChatMessage[]
  temperature: number
  signal?: AbortSignal
  /** Internal injection point for tests and custom runtimes. */
  languageModel?: LanguageModel
}

export async function generateVercelAiText(
  options: GenerateVercelAiTextOptions,
): Promise<string> {
  try {
    const input = toVercelAiModelInput(options.messages)
    const result = await generateText({
      model: options.languageModel
        ?? createVercelAiLanguageModel(options.endpoint, options.model),
      ...input,
      temperature: options.temperature,
      abortSignal: options.signal,
    })
    return result.text
  } catch (error) {
    if (options.signal?.aborted) throw createAbortError(options.signal.reason)
    throw normalizeAiError(error)
  }
}
