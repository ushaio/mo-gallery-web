import type {
  AiChangeSetState,
  EditorAiMessageMetadata,
  EditorAiReasoningEffort,
} from '@mo-gallery/ai-agent'

export interface FilmRollDto {
  id: string
  name: string
  brand: string
  format?: '135' | '120'
  iso: number
  frameCount: number
  notes: string | null
  shootDate: string | null
  endDate: string | null
  createdAt: string
  updatedAt: string
  photoCount?: number
  filmPhotos?: FilmPhotoDto[]
}

export interface FilmPhotoDto {
  id: string
  filmRollId: string
  photoId: string
  frameNumber: number
  createdAt: string
  photo?: PhotoDto
}

export interface CameraDto {
  id: string
  name: string
  displayName: string
}

export interface LensDto {
  id: string
  name: string
  displayName: string
}

export interface PhotoDto {
  id: string
  title: string
  tags: string
  photoType?: 'digital' | 'film'
  filmRollId?: string | null
  filmRollName?: string | null
  url: string | null
  thumbnailUrl?: string | null
  originFlag?: 'web' | 'mobile' | 'desktop'
  width: number
  height: number
  size?: number
  isFeatured: boolean
  showFlag?: boolean
  /** 用户评分 0–5（0 = 未评分），与本地资源库对齐。 */
  rating?: number
  /** 颜色标记（'' | red | orange | yellow | green | blue | purple）。 */
  colorLabel?: string
  createdAt: string
  updatedAt?: string
  storageProvider?: string
  storageRuntime?: 'web' | 'desktop-plugin'
  storagePluginId?: string | null
  storageSourceId?: string | null
  /** Relative storage path of the original image (authoritative). */
  path?: string
  /** Relative storage path of the thumbnail (authoritative). */
  thumbPath?: string | null
  storageUrlType?: string
  storageUrlExpiresAt?: string | null
  dominantColors?: string[]
  // Equipment relations
  cameraId?: string
  lensId?: string
  camera?: CameraDto | null
  lens?: LensDto | null
  // EXIF raw data
  cameraMake?: string
  cameraModel?: string
  lensModel?: string
  focalLength?: string
  aperture?: string
  shutterSpeed?: string
  iso?: number
  takenAt?: string
  gps?: string
  orientation?: number
  software?: string
  exifRaw?: string
}

export interface AdminSettingsDto {
  site_title: string
  storage_provider: string
  cdn_domain: string
  s3_access_key_id?: string
  s3_secret_access_key?: string
  s3_bucket?: string
  s3_endpoint?: string
  s3_public_url?: string
  s3_path?: string
  github_token?: string
  github_repo?: string
  github_path?: string
  github_branch?: string
  github_access_method?: string
  github_pages_url?: string
  comment_moderation?: boolean
  blocked_keywords?: string
  comment_provider?: string
  comment_api_key?: string
  comment_api_endpoint?: string
  comment_model?: string
}

export interface StorageSourceDto {
  id: string
  name: string
  type: 'local' | 'github' | 's3'
  /**
   * Concrete storage product behind this source, e.g. 'cloudflare-r2',
   * 'qiniu-kodo', 'aliyun-oss', 'tencent-cos', 'aws-s3', 'minio', 'github',
   * 'local'. `type` only names the protocol family, so every S3-compatible
   * provider collapses to 's3'; vendor is what tells them apart and is shared
   * with the Desktop client. Free-form: unknown providers are stored as given.
   */
  vendor?: string | null
  accessKey?: string | null
  secretKey?: string | null
  bucket?: string | null
  region?: string | null
  endpoint?: string | null
  publicUrl?: string | null
  basePath?: string | null
  branch?: string | null
  accessMethod?: string | null
  createdAt: string
  updatedAt: string
}

export type StorageSourceCreateDto = Omit<StorageSourceDto, 'id' | 'createdAt' | 'updatedAt'>
export type StorageSourceUpdateDto = Partial<Omit<StorageSourceDto, 'id' | 'type' | 'createdAt' | 'updatedAt'>>

export interface CommentDto {
  id: string
  photoId: string
  author: string
  content: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: string
  ip?: string
  email?: string
  avatarUrl?: string
}

export interface PublicCommentDto {
  id: string
  author: string
  avatarUrl?: string
  content: string
  createdAt: string
  photoId?: string
}

export interface StoryCoverCropValue {
  x: number
  y: number
  width: number
  height: number
}

export type EditorType = 'tiptap' | 'milkdown' | 'mo-editor'

/** 各编辑器记录最近一次写入的时间（ISO 字符串）；用于判断哪条记录是最新版本。 */
export type ContentUpdatedAt = Partial<Record<EditorType, string>> | null

export interface ArticleContentDto {
  editorType: EditorType
  /** Editor types with a stored body row, including rows with an empty body. */
  contentEditorTypes: EditorType[]
  tiptapContent: string
  tiptapContentJson?: TiptapJsonContent | null
  milkContent?: string | null
  /** mo-editor 自己的正文记录：MoEditor 原生文档模型 JSON（与 milkContent 各存一份）。 */
  moContent?: string | null
  /** 各编辑器记录的最近更新时刻；切换编辑器时以最近更新的那条记录为唯一真源。 */
  contentUpdatedAt?: ContentUpdatedAt
}

export interface StoryDto extends ArticleContentDto {
  id: string
  title: string
  coverPhotoId?: string
  coverCrop?: StoryCoverCropValue | null
  isPublished: boolean
  storyDate: string
  createdAt: string
  updatedAt: string
  photos: PhotoDto[]
}

export type StoryAiAction =
  | 'rewrite'
  | 'expand'
  | 'shorten'
  | 'continue'
  | 'summarize'
  | 'custom'

export interface StoryAiGenerateInput {
  action?: StoryAiAction
  model?: string
  /** Optional Agent profile; omitted uses the configured default Agent. */
  agentId?: string
  reasoningEffort?: EditorAiReasoningEffort
  prompt?: string
  title?: string
  selectedText?: string
  currentParagraph?: string
  contextBefore?: string
  contextAfter?: string
  images?: string[]
  imageKeys?: string[]
  useAgentExtensions?: boolean
  selectedAgentSkillIds?: string[]
  disabledAgentSkillIds?: string[]
  useAgentMcpTools?: boolean
  enabledAgentMcpServerIds?: string[]
}

export interface AiImageUploadResult {
  url: string
  key: string
}

export interface EditorAiImageSaveResult {
  photoId: string
  url?: string
  thumbnailUrl?: string | null
  alreadySaved: boolean
}

export interface StoryAiModelOption {
  id: string
  label: string
  provider?: string
  model?: string
  capabilities?: Array<'chat' | 'image'>
  vision: boolean
  tools: boolean
  structuredOutput: boolean
  contextWindow: number
}

export interface StoryAiModelsResponse {
  defaultModel: string
  defaultImageModel?: string
  models: StoryAiModelOption[]
}

export interface EditorAiConversationDto {
  id: string
  scopeId: string
  /**
   * 工作区归属（"library" / "article"，空串或未设＝未分组）。
   *
   * scopeId 管的是「从哪个入口建的」（AI 对话页 / 设计助手 / 悬浮球），工作区管的是
   * 「这份对话归在哪份素材上」；桌面端把对话按它分组显示，也让 Agent 的工作目录跟着它走。
   */
  workspace?: string
  /**
   * 工作区里的具体落点：资源库＝相对库根的文件夹路径（空串＝资源库根目录），
   * 文章区＝文章 key（空串＝整个文章区）。
   *
   * 空了就是「整个工作区」。非空时桌面端会把 Agent 那一轮的子进程工作目录收窄到
   * 这个文件夹 / 这篇文章所在的目录，于是「这条对话绑在哪儿」不只是分类，而是
   * Agent 真正能直接读到哪些文件。
   */
  workspaceTarget?: string
  title?: string
  summary?: string
  lastModel?: string
  systemPrompt?: string
  /**
   * 这条对话用的运行时种类：moagent / dsh / mastra / claude-code / codex /
   * opencode。空串 / 未设＝未记录（引入字段之前的老对话）。
   * 只记录来源；每一轮实际用谁仍由请求里的 agentId / 默认 Agent 决定。
   */
  agentKind?: string
  createdAt: string
  updatedAt: string
}

export interface EditorAiConversationWithMessagesDto extends EditorAiConversationDto {
  messages: EditorAiMessageDto[]
}

export type EditorAiMessageRole = 'system' | 'user' | 'assistant'
export type EditorAiMessageStatus = 'pending' | 'streaming' | 'completed' | 'failed' | 'stopped'

export interface EditorAiMessageDto {
  id: string
  conversationId: string
  role: EditorAiMessageRole
  content: string
  status: EditorAiMessageStatus
  model?: string
  action?: string
  metadata?: EditorAiMessageMetadata
  error?: string
  createdAt: string
}

export interface EditorAiMessageAppendInput {
  role: EditorAiMessageRole
  content: string
  status?: EditorAiMessageStatus
  model?: string
  action?: string
  metadata?: EditorAiMessageMetadata
  error?: string
}

export type EditorAiMessageFinishInput =
  | {
    status: 'completed'
    content: string
    model?: string
    metadata?: EditorAiMessageMetadata
  }

  | {
    status: 'failed' | 'stopped'
    content?: string
    model?: string
    metadata?: EditorAiMessageMetadata
    error: string
  }

export interface EditorAiTaskStateUpdateInput {
  messageId: string
  state: AiChangeSetState
}

export interface EditorAiConversationInput {
  scopeId: string
  title?: string
  systemPrompt?: string
}

export interface EditorAiConversationCreateInput {
  scopeId: string
  title?: string
  systemPrompt?: string
  /** 创建时就记录来源种类（分支继承等）；留空则等第一轮发送时写入。 */
  agentKind?: string
}

export interface EditorAiConversationUpdateInput {
  title?: string
  systemPrompt?: string | null
  /** nil / 未传＝这次不改；空串＝清掉记录。 */
  agentKind?: string | null
}

export interface EditorAiConversationsQuery {
  scopeId: string
}

export type EditorAiGenerateInput = StoryAiGenerateInput & {
  conversationId: string
  generateImage?: boolean
  imageModel?: string
  imageSize?: string
  /** Roll the conversation back on the server before appending the new turn:
   * the referenced message and every message after it are deleted first. */
  truncateFromMessageId?: string
}

export interface EditorAiForkConversationInput {
  /** Last message of the new conversation (inclusive). */
  messageId: string
  title?: string
}

export interface EditorAiImageGenerateInput {
  conversationId: string
  prompt: string
  title?: string
  imageModel?: string
  imageSize?: string
  images?: string[]
  imageKeys?: string[]
  /** Roll the conversation back on the server before appending the new turn. */
  truncateFromMessageId?: string
}

/**
 * 编辑器内「对单张图做二次编辑」的入参。
 *
 * 与 `EditorAiImageGenerateInput` 的关键差别是**没有 conversationId**：改一张素材不是
 * 一次对话，产物直接登记成一张新 Photo，AI 对话列表里不留痕迹。
 *
 * 参考图给 `referencePhotoId`（编辑器里媒体卡只知道 Photo id，服务端负责查存储键），
 * 其次 `referenceKey`（已知存储键）或 `referenceUrl`（公网地址）；都不给就是纯文生图
 * ——同一个对话框既能改图也能凭空生一张。
 */
export interface EditorImageEditInput {
  prompt: string
  /** 参考图的 Photo id（编辑器里媒体卡拿到的就是它）。服务端查 path 再读文件。 */
  referencePhotoId?: string
  /** 参考图的站内存储键（Photo.path）。已知时可直接给，省一次查询。 */
  referenceKey?: string
  /** 公网地址。前两者都缺时用它（老卡片只有地址、或外部图）。 */
  referenceUrl?: string
  imageModel?: string
  imageSize?: string
  title?: string
}

/** 「单图二次编辑」的产物：已经落成一张 Photo，可直接插进正文。 */
export interface EditorImageEditResult {
  photoId: string
  url: string | null
  thumbnailUrl: string | null
  width: number
  height: number
}


export interface AiImageMetadata {
  type: 'image'
  localPath?: string
  uploadedUrl?: string | null
  storageKey?: string | null
  photoId?: string | null
  prompt: string
  provider?: string
  model?: string
  size?: string
  mimeType?: string
  revisedPrompt?: string
  generatedAt?: string
  source?: string
}

export interface BlogDto extends ArticleContentDto {
  id: string
  title: string
  category: string
  tags: string
  isPublished: boolean
  createdAt: string
  updatedAt: string
}

export interface TiptapJsonContent {
  type?: string
  attrs?: Record<string, unknown>
  content?: TiptapJsonContent[]
  marks?: Array<{
    type: string
    attrs?: Record<string, unknown>
  }>
  text?: string
  [key: string]: unknown
}

/** Lightweight DTO for blog lists — no full content, only preview text */
export type BlogListItemDto = Omit<BlogDto, 'tiptapContent' | 'tiptapContentJson' | 'milkContent' | 'contentEditorTypes'> & {
  previewText: string
}

export interface AlbumDto {
  id: string
  name: string
  description?: string
  coverUrl?: string
  location?: string
  isPublished: boolean
  sortOrder: number
  photoCount: number
  photos: PhotoDto[]
  createdAt: string
  updatedAt: string
}

export interface FriendLinkDto {
  id: string
  name: string
  url: string
  description?: string
  avatar?: string
  featured: boolean
  sortOrder: number
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface PublicSettingsDto {
  site_title: string
  cdn_domain: string
  linuxdo_only: boolean
  comments_storage?: string
  waline_server_url?: string
}

export interface LoginRequest {
  username: string
  password: string
  loginSlug?: string
}

export interface LoginResponse {
  token: string
  user: {
    id?: string
    username: string
    avatarUrl?: string
    isAdmin?: boolean
    oauthProvider?: string
    trustLevel?: number
  }
}

export interface LinuxDoBinding {
  username: string | null
  avatarUrl: string | null
  trustLevel: number | null
}

export interface PhotoPaginationMeta {
  total: number
  page: number
  pageSize: number
  totalPages: number
  hasMore: boolean
}

export interface PhotoDeleteError {
  error: 'PHOTO_HAS_STORIES'
  message: string
  stories: { id: string; title: string }[]
}

export interface PhotoWithStories {
  photoId: string
  photoTitle: string
  stories: { id: string; title: string }[]
}

export interface PaginationMeta {
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface AlbumDto {
  id: string
  name: string
  description?: string
  coverUrl?: string
  isPublished: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
  photos: PhotoDto[]
  photoCount: number
}

export type FileStatus =
  | 'linked'
  | 'orphan'
  | 'missing'
  | 'missing_original'
  | 'missing_thumbnail'

export interface StorageFile {
  key: string
  url: string
  size: number
  lastModified: string
  status: FileStatus
  photoId?: string
  photoTitle?: string
  missingType?: 'original' | 'thumbnail' | 'both'
  hasThumb?: boolean
}

export interface StorageScanStats {
  total: number
  linked: number
  orphan: number
  missing: number
  missingOriginal: number
  missingThumbnail: number
}

export interface StorageScanResult {
  files: StorageFile[]
  stats: StorageScanStats
}
