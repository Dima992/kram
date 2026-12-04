'use client'
import type { Media, Product } from '@/payload-types'

import { GridTileImage } from '@/components/Grid/tile'
import { Carousel, CarouselContent, CarouselItem } from '@/components/ui/carousel'
import AutoScroll from 'embla-carousel-auto-scroll'
import Link from 'next/link'
import React from 'react'

// Ширина карточки на экране: на телефоне около 2/3 ширины, на ПК треть.
// По этой подсказке браузер скачивает фото нужного размера, а не оригинал.
const CARD_SIZES = '(min-width: 768px) 33vw, 67vw'

export const CarouselClient: React.FC<{ products: Product[] }> = ({ products }) => {
  const priced = products.filter(
    (product) => typeof product.priceInUAH === 'number' && product.priceInUAH > 0,
  )
  if (!priced.length) return null

  const carouselProducts = [...priced, ...priced, ...priced]

  return (
    <Carousel
      className="w-full"
      opts={{ align: 'start', loop: true }}
      plugins={[
        AutoScroll({
          playOnInit: true,
          speed: 1,
          stopOnInteraction: false,
          stopOnMouseEnter: true,
        }),
      ]}
    >
      <CarouselContent>
        {carouselProducts.map((product, i) => (
          <CarouselItem
            className="relative aspect-square h-[30vh] max-h-[275px] w-2/3 max-w-[475px] flex-none md:w-1/3"
            key={`${product.slug}${i}`}
          >
            <Link className="relative h-full w-full" href={`/products/${product.slug}`}>
              <GridTileImage
                label={{
                  amount: product.priceInUAH as number,
                  title: product.title,
                }}
                media={product.meta?.image as Media}
                // Первые карточки грузим сразу, остальные по мере прокрутки
                priority={i < 3}
                sizes={CARD_SIZES}
              />
            </Link>
          </CarouselItem>
        ))}
      </CarouselContent>
    </Carousel>
  )
}