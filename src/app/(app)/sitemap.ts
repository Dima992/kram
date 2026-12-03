import { getServerSideURL } from '@/utilities/getURL'
import configPromise from '@payload-config'
import type { MetadataRoute } from 'next'
import { getPayload } from 'payload'

export const revalidate = 3600

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const payload = await getPayload({ config: configPromise })
  const [pages, products] = await Promise.all([
    payload.find({
      collection: 'pages',
      draft: false,
      limit: 1000,
      overrideAccess: false,
      pagination: false,
      select: { slug: true, updatedAt: true },
      // Скрытые от покупателя страницы в карту сайта не попадают
      where: {
        and: [{ _status: { equals: 'published' } }, { hideFromShop: { not_equals: true } }],
      },
    }),
    payload.find({
      collection: 'products',
      draft: false,
      limit: 1000,
      overrideAccess: false,
      pagination: false,
      select: { slug: true, updatedAt: true },
      // Скрытые от покупателя товары в карту сайта не попадают
      where: {
        and: [{ _status: { equals: 'published' } }, { hideFromShop: { not_equals: true } }],
      },
    }),
  ])

  const baseUrl = getServerSideURL().replace(/\/+$/, '')
  const entries: MetadataRoute.Sitemap = [
    { url: `${baseUrl}/` },
    { url: `${baseUrl}/ru` },
    { url: `${baseUrl}/shop` },
    { url: `${baseUrl}/ru/shop` },
  ]

  for (const page of pages.docs) {
    if (!page.slug || page.slug === 'home') continue

    const lastModified = page.updatedAt ? new Date(page.updatedAt) : undefined
    entries.push(
      { url: `${baseUrl}/${page.slug}`, lastModified },
      { url: `${baseUrl}/ru/${page.slug}`, lastModified },
    )
  }

  for (const product of products.docs) {
    if (!product.slug) continue

    const lastModified = product.updatedAt ? new Date(product.updatedAt) : undefined
    entries.push(
      { url: `${baseUrl}/products/${product.slug}`, lastModified },
      { url: `${baseUrl}/ru/products/${product.slug}`, lastModified },
    )
  }

  return entries
}