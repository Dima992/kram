import { RenderBlocks } from '@/blocks/RenderBlocks'
import { GridTileImage } from '@/components/Grid/tile'
import { Gallery } from '@/components/product/Gallery'
import { ProductCharacteristics, type CharacteristicView } from '@/components/product/ProductCharacteristics'
import { ProductDescription } from '@/components/product/ProductDescription'
import { SizeChart } from '@/components/product/SizeChart'
import { StickyBuyBar } from '@/components/product/StickyBuyBar'
import { Button } from '@/components/ui/button'
import type { Media, Product, VariantOption } from '@/payload-types'
import configPromise from '@payload-config'
import { ChevronLeftIcon } from 'lucide-react'
import { Metadata } from 'next'
import { unstable_cache } from 'next/cache'
import { draftMode, headers as getHeaders } from 'next/headers'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import React, { Suspense } from 'react'

export const revalidate = 3600

type Locale = 'uk' | 'ru'

type Args = {
  params: Promise<{
    slug: string
  }>
  searchParams?: Promise<{ v?: string | string[]; color?: string | string[] }>
}

// Язык берём из метки, которую ставит proxy
const getLocale = async (): Promise<Locale> => {
  const headers = await getHeaders()
  return headers.get('x-locale') === 'ru' ? 'ru' : 'uk'
}

// Достаёт id из связи: бывает либо сам id, либо объект с id
const idOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'object') {
    const id = (value as { id?: unknown }).id
    return id === undefined || id === null ? null : String(id)
  }
  return String(value)
}

const toList = (value: string | string[] | undefined): string[] =>
  Array.isArray(value) ? value : value ? [value] : []

// Цена, которую можно отдать в разметку: число больше нуля
const isPrice = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

// Описание из редактора превращаем в обычный текст (для разметки Google нужна строка)
function richTextToPlainText(value: unknown): string {
  if (!value || typeof value !== 'object') return ''

  const texts: string[] = []
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return

    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }

    const record = node as Record<string, unknown>
    if (typeof record.text === 'string') texts.push(record.text)
    if (record.root) visit(record.root)
    if (record.children) visit(record.children)
  }

  visit(value)
  return texts.join(' ').replace(/\s+/g, ' ').trim()
}

// Разметка цены для Google: одна цена — Offer, разные цены — AggregateOffer с минимумом и максимумом.
// Цены берём так же, как фид: у варианта своя цена, иначе цена товара.
const buildOffers = (product: Product, hasStock: boolean) => {
  const availability = hasStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock'

  const variants = ((product.variants?.docs ?? []) as unknown[]).filter(
    (variant): variant is { priceInUAH?: number | null } =>
      typeof variant === 'object' && variant !== null,
  )

  const offerPrices = (
    variants.length > 0
      ? variants.map((variant) =>
          isPrice(variant.priceInUAH) ? variant.priceInUAH : product.priceInUAH,
        )
      : [product.priceInUAH]
  ).filter(isPrice)

  // Нет ни одной цены больше нуля: блок offers не отдаём
  if (offerPrices.length === 0) return undefined

  const uniquePrices = [...new Set(offerPrices)].sort((a, b) => a - b)

  if (uniquePrices.length === 1) {
    return {
      '@type': 'Offer',
      availability,
      price: uniquePrices[0],
      priceCurrency: 'UAH',
    }
  }

  return {
    '@type': 'AggregateOffer',
    availability,
    lowPrice: uniquePrices[0],
    highPrice: uniquePrices[uniquePrices.length - 1],
    offerCount: offerPrices.length,
    priceCurrency: 'UAH',
  }
}

// Оставляем и фото, и видео YouTube (у видео нет фото, поэтому раньше их отбрасывало)
const getGallery = (product: Product) =>
  product.gallery
    ?.filter(
      (item) =>
        typeof item.image === 'object' || (item.mediaType === 'youtube' && item.youtubeUrl),
    )
    .map((item) => ({
      ...item,
      image: typeof item.image === 'object' ? (item.image as Media) : undefined,
    })) || []

// Переводит значения характеристик (из адреса) в id вариантов товара: в опции код вида v-<id значения>
const valueIdsToOptionIds = (product: Product, valueIds: string[]): string[] => {
  const codeToOption = new Map<string, string>()
  for (const type of product.variantTypes ?? []) {
    if (!type || typeof type !== 'object') continue
    for (const option of type.options?.docs ?? []) {
      if (!option || typeof option !== 'object') continue
      const code = (option as { value?: unknown }).value
      const id = idOf(option)
      if (typeof code === 'string' && id) codeToOption.set(code, id)
    }
  }
  return valueIds
    .map((valueId) => codeToOption.get(`v-${valueId}`))
    .filter((id): id is string => Boolean(id))
}

// Первый выбранный вариант, у которого есть своё фото в галерее
const pickPreferredOption = (product: Product, optionIds: string[]): string | null =>
  optionIds.find((optionId) =>
    (product.gallery ?? []).some(
      (item) =>
        idOf(item.variantOption) === optionId && item.image && typeof item.image === 'object',
    ),
  ) ?? null

// Фото выбранного варианта ставим первым, остальные идут за ним
const orderGallery = <T extends { variantOption?: unknown }>(gallery: T[], optionId: string | null) => {
  if (!optionId) return gallery
  const first = gallery.filter((item) => idOf(item.variantOption) === optionId)
  const rest = gallery.filter((item) => idOf(item.variantOption) !== optionId)
  return [...first, ...rest]
}

// Характеристики, которые выбраны у товара: только выбранные значения, пустые скрываем
const buildCharacteristics = async (
  product: Product,
  locale: Locale,
): Promise<CharacteristicView[]> => {
  const raw = (product as Product & { attributes?: unknown }).attributes
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []

  const selectedMap = raw as Record<string, unknown>
  const ids = Object.keys(selectedMap).filter((id) => {
    const value = selectedMap[id]
    return Array.isArray(value) && value.length > 0
  })
  if (ids.length === 0) return []

  const payload = await getPayload({ config: configPromise })
  const result = await payload.find({
    collection: 'characteristics',
    depth: 0,
    limit: 200,
    pagination: false,
    sort: 'order',
    where: {
      id: { in: ids },
    },
  })

  const items: CharacteristicView[] = []

  for (const ch of result.docs) {
    const chId = String(ch.id)
    const selected = ((selectedMap[chId] as unknown[] | undefined) ?? []).map(String)

    const values = (ch.values ?? [])
      .filter((v) => v.id)
      .map((v) => ({
        id: String(v.id),
        label:
          locale === 'ru'
            ? v.label_ru || v.label_uk || ''
            : v.label_uk || v.label_ru || '',
        selected: selected.includes(String(v.id)),
      }))

    // Если ни одно значение не выбрано — характеристику не показываем
    if (!values.some((v) => v.selected)) continue

    items.push({
      id: chId,
      name: locale === 'ru' ? ch.name_ru || ch.name_uk : ch.name_uk,
      values,
    })
  }

  return items
}

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { slug } = await params
  const locale = await getLocale()
  const product = await queryProductBySlug({ slug, locale })

  if (!product) return notFound()

  const gallery = getGallery(product).filter((item) => item.image)

  const metaImage = typeof product.meta?.image === 'object' ? product.meta?.image : undefined
  const canIndex = product._status === 'published'

  const seoImage = metaImage || (gallery.length ? (gallery[0]?.image as Media) : undefined)

  return {
    description: product.meta?.description || '',
    openGraph: seoImage?.url
      ? {
          images: [
            {
              alt: seoImage?.alt ?? undefined,
              height: seoImage.height!,
              url: seoImage?.url,
              width: seoImage.width!,
            },
          ],
        }
      : null,
    robots: {
      follow: canIndex,
      googleBot: {
        follow: canIndex,
        index: canIndex,
      },
      index: canIndex,
    },
    title: product.meta?.title || product.title,
  }
}

export default async function ProductPage({ params, searchParams }: Args) {
  const { slug } = await params
  const query = (await searchParams) ?? {}
  // Все выбранные значения из адреса (?v=…); старый ?color=… тоже поддерживаем
  const valueIds = [...toList(query.v), ...toList(query.color)]
  const locale = await getLocale()
  const product = await queryProductBySlug({ slug, locale })

  if (!product) return notFound()

  // Первым идёт фото первого выбранного значения, у которого есть фото
  const preferredOptionId = pickPreferredOption(product, valueIdsToOptionIds(product, valueIds))
  const gallery = orderGallery(getGallery(product), preferredOptionId)
  const characteristics = await buildCharacteristics(product, locale)

  // Таблица размеров: выбирается в товаре (поле sizeChart)
  const sizeChart = (product as Product & { sizeChart?: any }).sizeChart

  const metaImage = typeof product.meta?.image === 'object' ? product.meta?.image : undefined
  const hasStock = product.enableVariants
    ? product?.variants?.docs?.some((variant) => {
        if (typeof variant !== 'object') return false
        return variant.inventory && variant?.inventory > 0
      })
    : product.inventory! > 0

  // Описание отдаём обычным текстом, без служебной структуры редактора
  const plainDescription = richTextToPlainText(product.description)

  const productJsonLd = {
    name: product.title,
    '@context': 'https://schema.org',
    '@type': 'Product',
    description: plainDescription || undefined,
    image: metaImage?.url,
    offers: buildOffers(product, Boolean(hasStock)),
  }

  const relatedProducts =
    product.relatedProducts?.filter((relatedProduct) => typeof relatedProduct === 'object') ?? []

  return (
    <React.Fragment>
      <script
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(productJsonLd),
        }}
        type="application/ld+json"
      />
      <div className="container pt-8 pb-8">
        <Button asChild variant="ghost" className="mb-4">
          <Link href="/shop">
            <ChevronLeftIcon />
            {locale === 'ru' ? 'Все товары' : 'Усі товари'}
          </Link>
        </Button>
        <div className="flex flex-col gap-12 rounded-lg border p-8 md:py-12 lg:flex-row lg:gap-8 bg-primary-foreground">
          <div className="order-2 h-full w-full basis-full lg:order-none lg:basis-1/2">
            <Suspense
              fallback={
                <div className="relative aspect-square h-full max-h-137.5 w-full overflow-hidden" />
              }
            >
              {Boolean(gallery?.length) && <Gallery gallery={gallery} />}
            </Suspense>
          </div>

          <div className="contents lg:flex lg:basis-1/2 lg:flex-col lg:gap-6">
            <ProductDescription product={product} />
            <SizeChart title={sizeChart?.title} table={sizeChart?.table} locale={locale} />
          </div>
        </div>
      </div>

      {/* Характеристики: под фото, описанием и видео, перед кнопкой покупки */}
      <div className="container">
        <ProductCharacteristics title="Характеристики" items={characteristics} />
      </div>

      <StickyBuyBar product={product} />
      {product.layout?.length ? <RenderBlocks blocks={product.layout} /> : <></>}

      {relatedProducts.length ? (
        <div className="container">
          <RelatedProducts products={relatedProducts as Product[]} locale={locale} />
        </div>
      ) : (
        <></>
      )}
    </React.Fragment>
  )
}

function RelatedProducts({ products, locale }: { products: Product[]; locale: Locale }) {
  if (!products.length) return null

  return (
    <div className="py-8">
      <h2 className="mb-4 text-2xl font-bold">
        {locale === 'ru' ? 'Похожие товары' : 'Схожі товари'}
      </h2>
      <ul className="flex w-full gap-4 overflow-x-auto pt-1">
        {products.map((product) => (
          <li
            className="aspect-square w-full flex-none min-[475px]:w-1/2 sm:w-1/3 md:w-1/4 lg:w-1/5"
            key={product.id}
          >
            <Link className="relative h-full w-full" href={`/products/${product.slug}`}>
              <GridTileImage
                label={{
                  amount: product.priceInUAH!,
                  title: product.title,
                }}
                media={product.meta?.image as Media}
                sizes="(min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw"
              />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

const queryProductBySlug = async ({ slug, locale }: { slug: string; locale: Locale }) => {
  const { isEnabled: draft } = await draftMode()

  if (!draft) {
    return getPublishedProductBySlug(slug, locale)
  }

  return findProductBySlug(slug, true, locale)
}

const findProductBySlug = async (slug: string, draft: boolean, locale: Locale) => {
  const payload = await getPayload({ config: configPromise })

  const result = await payload.find({
    collection: 'products',
    depth: 3,
    joins: { variants: { limit: 500 } },
    draft,
    limit: 1,
    locale,
    overrideAccess: draft,
    pagination: false,
    where: {
      and: [
        {
          slug: {
            equals: slug,
          },
        },
        ...(draft ? [] : [{ _status: { equals: 'published' } }]),
      ],
    },
    // Поля варианта, которые нужны для цены и скидки. Без них скидка варианта не видна на сайте
    populate: {
      variants: {
        title: true,
        basePrice: true,
        baseCurrency: true,
        priceInUAH: true,
        regularPriceUAH: true,
        salePriceUAH: true,
        saleStartsAt: true,
        saleEndsAt: true,
        inventory: true,
        options: true,
      },
    },
  })

  const product = result.docs?.[0] as Product | undefined
  if (!product) return null

  // Все значения характеристик товара одним запросом. Payload по умолчанию отдаёт
  // только первые 10 значений каждого типа, поэтому часть цветов терялась
  const typeIDs = (product.variantTypes ?? [])
    .map((t) => (t && typeof t === 'object' ? String(t.id) : String(t ?? '')))
    .filter(Boolean)

  if (typeIDs.length === 0) return product

  // Порядок значений задаётся в самой характеристике (массив values, как введено в админке).
  // Берём характеристики, чтобы выстроить варианты в том же порядке.
  const charIDs = typeIDs
    .map((typeID) => {
      const type = (product.variantTypes ?? []).find(
        (t) => t && typeof t === 'object' && String(t.id) === typeID,
      )
      const name = type && typeof type === 'object' ? String(type.name ?? '') : ''
      return name.startsWith('char-') ? name.slice(5) : ''
    })
    .filter(Boolean)

  const charOrder = new Map<string, Map<string, number>>()
  if (charIDs.length > 0) {
    const chars = await payload.find({
      collection: 'characteristics',
      where: { id: { in: charIDs } },
      limit: 100,
      depth: 0,
      pagination: false,
    })
    for (const ch of chars.docs) {
      const order = new Map<string, number>()
      ;(ch.values ?? []).forEach((v, index) => {
        if (v.id) order.set(`v-${v.id}`, index)
      })
      charOrder.set(String(ch.id), order)
    }
  }

  const optionsResult = await payload.find({
    collection: 'variantOptions',
    where: { variantType: { in: typeIDs } },
    limit: 1000,
    pagination: false,
    depth: 0,
    locale,
  })

  // Группируем значения по типу
  const byType = new Map<string, VariantOption[]>()
  for (const option of optionsResult.docs) {
    const rawType = option.variantType
    const typeID =
      rawType && typeof rawType === 'object' ? String(rawType.id) : String(rawType ?? '')
    byType.set(typeID, [...(byType.get(typeID) ?? []), option])
  }

  // Подставляем список значений в каждый тип товара, в порядке из характеристики
  const variantTypes = (product.variantTypes ?? []).map((t) => {
    if (!t || typeof t !== 'object') return t
    const docs = [...(byType.get(String(t.id)) ?? [])]

    const charID = typeof t.name === 'string' && t.name.startsWith('char-') ? t.name.slice(5) : ''
    const order = charOrder.get(charID)
    if (order) {
      docs.sort((a, b) => {
        const oa = order.get(String(a.value ?? '')) ?? Number.MAX_SAFE_INTEGER
        const ob = order.get(String(b.value ?? '')) ?? Number.MAX_SAFE_INTEGER
        return oa - ob
      })
    }

    return {
      ...t,
      options: {
        docs,
        hasNextPage: false,
        totalDocs: docs.length,
        limit: docs.length,
        page: 1,
        totalPages: 1,
      },
    }
  })

  return { ...product, variantTypes } as unknown as Product
}

// Кэш отдельно для каждого языка: slug и locale попадают в ключ кэша
const getPublishedProductBySlug = unstable_cache(
  async (slug: string, locale: Locale) => findProductBySlug(slug, false, locale),
  ['published-product'],
  { revalidate: 3600, tags: ['products'] },
)