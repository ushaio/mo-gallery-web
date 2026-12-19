import 'server-only'
import { cache } from 'react'
import { ARTICLE_CONTENT_INCLUDE, mapArticleContent } from './article-content'
import { db } from './db'
import { resolvePhotoUrls } from './photo-urls'
import type { Prisma } from '@/generated/prisma/client'
import type { PhotoDto, BlogDto, BlogListItemDto, StoryDto, StoryCoverCropValue, PhotoPaginationMeta, FilmRollDto } from '@/lib/api/types'
import { CURATED_PAGE_KINDS, normalizeAlbumKind, type AlbumWithKind } from '@/lib/album-kind'

const PHOTO_INCLUDE = { tags: true, camera: true, lens: true } as const
const STORY_INCLUDE = {
  ...ARTICLE_CONTENT_INCLUDE,
  // showFlag 只约束「画廊」里的公开展示，不影响叙事浏览：叙事照片即使被设为不在画廊展示，
  // 也要随叙事一起返回（列表页封面、张数与详情页素材都以这里为准）。
  photos: { include: PHOTO_INCLUDE },
} as const
const BLOG_LIST_SELECT = {
  id: true,
  title: true,
  editorType: true,
  category: true,
  tags: true,
  isPublished: true,
  createdAt: true,
  updatedAt: true,
  contents: { select: { editorType: true, tiptapContent: true, milkContent: true } },
} as const satisfies Prisma.BlogSelect
type BlogWithContent = Prisma.BlogGetPayload<{ include: typeof ARTICLE_CONTENT_INCLUDE }>
type BlogListRecord = Prisma.BlogGetPayload<{ select: typeof BLOG_LIST_SELECT }>
type StoryWithContent = Prisma.StoryGetPayload<{ include: typeof STORY_INCLUDE }>

const PHOTO_ORDER = [
  { takenAt: { sort: 'desc' as const, nulls: 'last' as const } },
  { createdAt: 'desc' as const },
]

// ---------------------------------------------------------------------------
// Shared DTO mappers
// ---------------------------------------------------------------------------

function serializeDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return ''
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mapPhotoToDto(p: any): Promise<PhotoDto> {
  const { url, thumbnailUrl } = await resolvePhotoUrls(p)
  return {
    ...p,
    url,
    thumbnailUrl,
    tags: p.tags?.map((c: { name: string }) => c.name).join(',') ?? '',
    dominantColors: p.dominantColors ? JSON.parse(p.dominantColors) : null,
    createdAt: serializeDate(p.createdAt),
    takenAt: p.takenAt ? serializeDate(p.takenAt) : undefined,
    updatedAt: undefined,
  }
}

function mapBlogToDto(b: BlogWithContent): BlogDto {
  return {
    ...mapArticleContent(b),
    createdAt: serializeDate(b.createdAt),
    updatedAt: serializeDate(b.updatedAt),
  }
}

const BLOG_PREVIEW_LENGTH = 160

function mapBlogToListItemDto(b: BlogListRecord): BlogListItemDto {
  const selectedContent = b.contents.find((row) => row.editorType === b.editorType)
  const raw = b.editorType === 'milkdown'
    ? selectedContent?.milkContent ?? ''
    : selectedContent?.tiptapContent ?? ''
  const previewText = raw.replace(/[#*`\[\]]/g, '').substring(0, BLOG_PREVIEW_LENGTH)
  return {
    id: b.id,
    title: b.title,
    editorType: b.editorType,
    category: b.category,
    tags: b.tags,
    isPublished: b.isPublished,
    createdAt: serializeDate(b.createdAt),
    updatedAt: serializeDate(b.updatedAt),
    previewText,
  }
}

async function mapStoryToDto(s: StoryWithContent): Promise<StoryDto> {
  return {
    ...mapArticleContent(s),
    coverPhotoId: s.coverPhotoId ?? undefined,
    coverCrop: s.coverCrop as StoryCoverCropValue | null,
    createdAt: serializeDate(s.createdAt),
    updatedAt: serializeDate(s.updatedAt),
    storyDate: serializeDate(s.storyDate ?? s.createdAt),
    photos: s.photos?.length ? await Promise.all(s.photos.map(mapPhotoToDto)) : [],
  }
}

// ---------------------------------------------------------------------------
// Photo queries
// ---------------------------------------------------------------------------

export async function queryFeaturedPhotos(): Promise<PhotoDto[]> {
  const photos = await db.photo.findMany({
    where: { isFeatured: true, showFlag: true },
    include: PHOTO_INCLUDE,
    take: 6,
    orderBy: PHOTO_ORDER,
  })
  return Promise.all(photos.map(mapPhotoToDto))
}

export async function queryPhotosWithMeta(params?: {
  tag?: string
  page?: number
  pageSize?: number
}): Promise<{ data: PhotoDto[]; meta: PhotoPaginationMeta }> {
  const page = params?.page ?? 1
  const pageSize = params?.pageSize ?? 20
  const skip = (page - 1) * pageSize

  const where =
    params?.tag && params.tag !== '全部'
      ? { tags: { some: { name: params.tag } }, showFlag: true }
      : { showFlag: true }

  const [total, photos] = await Promise.all([
    db.photo.count({ where }),
    db.photo.findMany({
      where,
      include: PHOTO_INCLUDE,
      skip,
      take: pageSize,
      orderBy: PHOTO_ORDER,
    }),
  ])

  return {
    data: await Promise.all(photos.map(mapPhotoToDto)),
    meta: {
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      hasMore: page * pageSize < total,
    },
  }
}

export async function queryTags(): Promise<string[]> {
  const tags = await db.tag.findMany({ select: { name: true } })
  return tags.map((tag) => tag.name)
}

export const queryAlbumMetadata = cache(async (id: string) => {
  return db.album.findFirst({
    where: { id, isPublished: true },
    select: {
      name: true,
      description: true,
      coverUrl: true,
    },
  })
})

// 策展页数据源：只取「不区分」与「策展」两类，普通相册留在画廊里。
// 一张照片可同时属于多个相册（隐式多对多），这里只按相册类型筛选，不影响照片归属。
export async function queryPublishedAlbums(): Promise<AlbumWithKind[]> {
  const albumsList = await db.album.findMany({
    where: { isPublished: true, type: { in: [...CURATED_PAGE_KINDS] } },
    include: {
      photos: {
        where: { showFlag: true },
        include: PHOTO_INCLUDE,
      },
      _count: {
        select: { photos: { where: { showFlag: true } } },
      },
    },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
  })

  return Promise.all(
    albumsList.map(async (album) => ({
      id: album.id,
      name: album.name,
      description: album.description ?? undefined,
      coverUrl: album.coverUrl ?? undefined,
      location: album.location ?? undefined,
      isPublished: album.isPublished,
      type: normalizeAlbumKind(album.type),
      sortOrder: album.sortOrder,
      photoCount: album._count.photos,
      createdAt: serializeDate(album.createdAt),
      updatedAt: serializeDate(album.updatedAt),
      photos: await Promise.all(album.photos.map(mapPhotoToDto)),
    }))
  )
}

export async function querySitemapContent() {
  const select = { id: true, updatedAt: true } as const
  const [albums, blogs, stories] = await Promise.all([
    db.album.findMany({ where: { isPublished: true }, select }),
    db.blog.findMany({ where: { isPublished: true }, select }),
    db.story.findMany({ where: { isPublished: true }, select }),
  ])
  return { albums, blogs, stories }
}

// ---------------------------------------------------------------------------
// Blog queries
// ---------------------------------------------------------------------------

export async function queryBlogs(): Promise<BlogListItemDto[]> {
  const blogs = await db.blog.findMany({
    where: { isPublished: true },
    orderBy: { createdAt: 'desc' },
    select: BLOG_LIST_SELECT,
  })
  return blogs.map(mapBlogToListItemDto)
}

export const queryBlog = cache(async (id: string): Promise<BlogDto | null> => {
  const blog = await db.blog.findFirst({
    where: { id, isPublished: true },
    include: ARTICLE_CONTENT_INCLUDE,
  })
  return blog ? mapBlogToDto(blog) : null
})

export async function queryBlogCategories(): Promise<string[]> {
  const blogs = await db.blog.findMany({
    where: { isPublished: true },
    distinct: ['category'],
    select: { category: true },
  })
  return blogs.map((b) => b.category).filter(Boolean)
}

// ---------------------------------------------------------------------------
// Story queries
// ---------------------------------------------------------------------------

export async function queryStories(): Promise<StoryDto[]> {
  const stories = await db.story.findMany({
    where: { isPublished: true },
    include: STORY_INCLUDE,
    orderBy: { createdAt: 'desc' },
  })
  return Promise.all(stories.map(mapStoryToDto))
}

export const queryStory = cache(async (id: string): Promise<StoryDto | null> => {
  const story = await db.story.findFirst({
    where: { id, isPublished: true },
    include: STORY_INCLUDE,
  })
  return story ? await mapStoryToDto(story) : null
})

// ---------------------------------------------------------------------------
// Film roll queries
// ---------------------------------------------------------------------------

export async function queryFilmRollsWithPhotos(): Promise<FilmRollDto[]> {
  const rolls = await db.filmRoll.findMany({
    orderBy: [{ shootDate: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    include: {
      filmPhotos: {
        where: { photo: { showFlag: true } },
        orderBy: { frameNumber: 'asc' },
        include: {
          photo: { include: PHOTO_INCLUDE },
        },
      },
    },
  })

  return Promise.all(rolls.map(async (r) => ({
    id: r.id,
    name: r.name,
    brand: r.brand,
    iso: r.iso,
    frameCount: r.frameCount,
    notes: r.notes,
    shootDate: r.shootDate ? serializeDate(r.shootDate) : null,
    endDate: r.endDate ? serializeDate(r.endDate) : null,
    createdAt: serializeDate(r.createdAt),
    updatedAt: serializeDate(r.updatedAt),
    photoCount: r.filmPhotos.length,
    filmPhotos: await Promise.all(r.filmPhotos.map(async (fp) => ({
      id: fp.id,
      filmRollId: fp.filmRollId,
      photoId: fp.photoId,
      frameNumber: fp.frameNumber,
      createdAt: serializeDate(fp.createdAt),
      photo: await mapPhotoToDto(fp.photo),
    }))),
  })))
}
