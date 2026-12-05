import { generateLiqPayData } from '@/utilities/liqpay'
import configPromise from '@payload-config'
import { NextResponse } from 'next/server'
import { getPayload } from 'payload'

type RequestedItem = {
  productId: string
  variantId?: string | null
  quantity: number
}

type Carrier = 'nova_poshta' | 'ukrposhta'
const carriers: Carrier[] = ['nova_poshta', 'ukrposhta']

const carrierLabels: Record<Carrier, string> = {
  nova_poshta: 'Нова Пошта',
  ukrposhta: 'Укрпошта',
}

const DEFAULT_COUNTRY = 'Україна'

const orderMessages = {
  uk: {
    invalidOrder: 'Некоректні товари або спосіб оплати.',
    unavailableProducts: 'Один або декілька товарів недоступні для покупки.',
    variantRequired: 'Оберіть колір і розмір товару.',
    variantUnavailable: 'Обраного варіанта немає в наявності.',
    invalidAmount: 'Сума замовлення недійсна.',
    npRequired: 'Оберіть місто та відділення Нової пошти.',
    ukrRequired: 'Оберіть населений пункт і відділення Укрпочти.',
    cityRequired: 'Оберіть населений пункт.',
    failedCreate: 'Не вдалося створити замовлення.',
    genericError: 'Сталася помилка при створенні замовлення.',
  },
  ru: {
    invalidOrder: 'Некорректные товары или способ оплаты.',
    unavailableProducts: 'Один или несколько товаров недоступны для покупки.',
    variantRequired: 'Выберите цвет и размер товара.',
    variantUnavailable: 'Выбранного варианта нет в наличии.',
    invalidAmount: 'Сумма заказа недействительна.',
    npRequired: 'Выберите город и отделение Новой почты.',
    ukrRequired: 'Выберите населенный пункт и отделение Укрпочты.',
    cityRequired: 'Выберите населенный пункт.',
    failedCreate: 'Не удалось создать заказ.',
    genericError: 'Произошла ошибка при создании заказа.',
  },
} as const

function getOrderLocale(request: Request) {
  const headerLocale = request.headers.get('x-locale')
  if (headerLocale === 'ru') return 'ru'
  const acceptLanguage = request.headers.get('accept-language')?.toLowerCase() ?? ''
  return acceptLanguage.includes('ru') ? 'ru' : 'uk'
}

function isRequestedItem(item: unknown): item is RequestedItem {
  if (typeof item !== 'object' || item === null) return false
  const candidate = item as Record<string, unknown>
  const variantOk =
    candidate.variantId === undefined ||
    candidate.variantId === null ||
    typeof candidate.variantId === 'string'

  return (
    typeof candidate.productId === 'string' &&
    variantOk &&
    typeof candidate.quantity === 'number' &&
    Number.isInteger(candidate.quantity) &&
    candidate.quantity > 0 &&
    candidate.quantity <= 99
  )
}

function isCarrier(value: unknown): value is Carrier {
  return typeof value === 'string' && (carriers as string[]).includes(value)
}

// Экранирует символы Markdown в тексте клиента, чтобы Telegram не ломал сообщение
function escapeMarkdown(text: string) {
  return text.replace(/([_*`\[])/g, '\\$1')
}

// Достаём значение cookie по имени из заголовка Cookie
function getCookie(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined
  const found = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
  if (!found) return undefined
  try {
    return decodeURIComponent(found.slice(name.length + 1))
  } catch {
    return undefined
  }
}

// Данные для аналитики: только если покупатель нажал «Принять все» в баннере cookie
function getTrackingData(req: Request) {
  const cookieHeader = req.headers.get('cookie')
  const consentGiven = getCookie(cookieHeader, 'cookie-consent') === 'all'

  if (!consentGiven) {
    return { consent: false }
  }

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    undefined

  // Метки рекламы: ставятся пикселями Facebook и TikTok (только после согласия)
  const fbp = getCookie(cookieHeader, '_fbp')
  const fbc = getCookie(cookieHeader, '_fbc')
  const ttp = getCookie(cookieHeader, '_ttp')

  return {
    consent: true,
    ip: ip?.slice(0, 64),
    userAgent: req.headers.get('user-agent')?.slice(0, 300),
    pageURL: req.headers.get('referer')?.slice(0, 500),
    fbp: fbp?.slice(0, 200),
    fbc: fbc?.slice(0, 200),
    ttp: ttp?.slice(0, 200),
  }
}

export async function POST(req: Request) {
  const locale = getOrderLocale(req)
  const messages = orderMessages[locale]
  const fail = (error: string, status = 400) =>
    NextResponse.json({ success: false, error }, { status })

  try {
    const body = await req.json()
    if (
      !Array.isArray(body.items) ||
      body.items.length === 0 ||
      body.items.length > 50 ||
      !body.items.every(isRequestedItem) ||
      !['liqpay', 'iban', 'cod'].includes(body.paymentMethod) ||
      typeof body.phone !== 'string' ||
      !body.phone.trim()
    ) {
      return fail(messages.invalidOrder)
    }

    const orderType: 'full' | 'quick' = body.orderType === 'quick' ? 'quick' : 'full'

    // Необязательные поля клиента: обрезаем пробелы и длину
    const surname = typeof body.surname === 'string' ? body.surname.trim().slice(0, 100) : ''
    const patronymic = typeof body.patronymic === 'string' ? body.patronymic.trim().slice(0, 100) : ''
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 1000) : ''

    // Адресная доставка: отделение не нужно, адрес строкой и страна
    const addressDelivery = orderType === 'full' && body.addressDelivery === true

    // Страна сохраняется только при адресной доставке, иначе всегда Україна
    const country =
      addressDelivery && typeof body.country === 'string' && body.country.trim()
        ? body.country.trim().slice(0, 60)
        : DEFAULT_COUNTRY
    const isForeign = country !== DEFAULT_COUNTRY

    // Проверка доставки. В быстром заказе доставки нет, там только телефон.
    const carrier: Carrier | undefined = isCarrier(body.deliveryCarrier)
      ? body.deliveryCarrier
      : undefined
    const details: Record<string, unknown> =
      typeof body.deliveryDetails === 'object' && body.deliveryDetails !== null
        ? (body.deliveryDetails as Record<string, unknown>)
        : {}

    let cleanDetails: Record<string, string> | undefined
    let deliveryAddressText = ''

    if (orderType === 'full') {
      if (!carrier) return fail(messages.invalidOrder)

      const city = typeof details.city === 'string' ? details.city.trim().slice(0, 100) : ''
      const warehouse =
        typeof details.warehouse === 'string' ? details.warehouse.trim().slice(0, 200) : ''
      // Индекс: свободный текст, не блокирует заказ. Для Укрпочты при отделении подтягивается из API
      const postcode =
        typeof details.postcode === 'string' ? details.postcode.trim().slice(0, 20) : ''
      // Адрес строкой: только при адресной доставке, не обязательный
      const address =
        typeof details.address === 'string' ? details.address.trim().slice(0, 300) : ''

      const carrierError = carrier === 'nova_poshta' ? messages.npRequired : messages.ukrRequired

      // Город обязателен всегда. Отделение нужно, если это не адресная доставка
      if (!city) return fail(addressDelivery ? messages.cityRequired : carrierError)
      if (!addressDelivery && !warehouse) return fail(carrierError)

      cleanDetails = { city }
      if (!addressDelivery && warehouse) cleanDetails.warehouse = warehouse
      if (postcode) cleanDetails.postcode = postcode
      if (addressDelivery && address) cleanDetails.address = address

      deliveryAddressText = addressDelivery
        ? [city, address].filter(Boolean).join(', ')
        : [city, warehouse].filter(Boolean).join(', ')
    }

    const payload = await getPayload({ config: configPromise })
    const requestedItems = body.items as RequestedItem[]

    const productIDs = [...new Set(requestedItems.map((item) => item.productId))]
    const variantIDs = [
      ...new Set(
        requestedItems
          .map((item) => item.variantId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ]

    const { docs: products } = await payload.find({
      collection: 'products',
      depth: 0,
      pagination: false,
      overrideAccess: true,
      where: {
        and: [{ id: { in: productIDs } }, { _status: { equals: 'published' } }],
      },
    })
    const productsByID = new Map(products.map((product) => [String(product.id), product]))

    const variants =
      variantIDs.length > 0
        ? (
            await payload.find({
              collection: 'variants',
              depth: 1,
              pagination: false,
              overrideAccess: true,
              where: { id: { in: variantIDs } },
            })
          ).docs
        : []
    const variantsByID = new Map(variants.map((variant) => [String(variant.id), variant]))

    const lines: {
      productID: string
      variantID?: string
      variantSku?: string
      title: string
      options: string
      quantity: number
      price: number
    }[] = []

    for (const item of requestedItems) {
      const product = productsByID.get(item.productId)
      if (!product) return fail(messages.unavailableProducts)

      let variant
      if (item.variantId) {
        variant = variantsByID.get(item.variantId)
        const variantProductID =
          typeof variant?.product === 'object' ? variant.product.id : variant?.product

        if (!variant || String(variantProductID) !== String(product.id)) {
          return fail(messages.unavailableProducts)
        }
        if (!(typeof variant.inventory === 'number' && variant.inventory > 0)) {
          return fail(messages.variantUnavailable)
        }
      } else if (product.enableVariants) {
        return fail(messages.variantRequired)
      }

      const price =
        typeof variant?.priceInUAH === 'number' && variant.priceInUAH > 0
          ? variant.priceInUAH
          : product.priceInUAH

      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
        return fail(messages.unavailableProducts)
      }

      const options = (variant?.options || [])
        .map((option) => (typeof option === 'object' ? option.label : ''))
        .filter(Boolean)
        .join(', ')

      lines.push({
        productID: String(product.id),
        variantID: variant ? String(variant.id) : undefined,
        variantSku: variant?.sku || undefined,
        title: product.title,
        options,
        quantity: item.quantity,
        price,
      })
    }

    const totalAmount = lines.reduce((total, line) => total + line.price * line.quantity, 0)
    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      return fail(messages.invalidAmount)
    }

    const newOrder = await payload.create({
      collection: 'orders',
      data: {
        status: 'new',
        orderType,
        surname: surname || undefined,
        customerName: body.customerName,
        patronymic: patronymic || undefined,
        phone: body.phone,
        comment: comment || undefined,
        country,
        deliveryCarrier: carrier,
        addressDelivery: addressDelivery || undefined,
        deliveryDetails: cleanDetails,
        paymentMethod: body.paymentMethod,
        items: lines.map((line) => ({
          product: line.productID,
          ...(line.variantID ? { variant: line.variantID } : {}),
          quantity: line.quantity,
          // Данные на момент покупки: остаются в заказе, даже если товар или вариант потом изменят
          productTitle: line.title,
          variantOptions: line.options || undefined,
          variantSku: line.variantSku,
          unitPrice: line.price,
        })),
        totalAmount,
        amount: totalAmount,
        // Данные для аналитики: сохраняются только при согласии покупателя
        tracking: getTrackingData(req),
      },
    })

    let siteSettings
    try {
      siteSettings = await payload.findGlobal({
        slug: 'site-settings',
        overrideAccess: true,
      })
    } catch (error) {
      payload.logger.error({ err: error }, 'Could not load Site Settings for order integrations')
    }

    const botToken = siteSettings?.telegramBotToken
    const chatIds = siteSettings?.telegramChatId
      ?.split(',')
      .map((chatId) => chatId.trim())
      .filter(Boolean)

    if (!botToken || !chatIds?.length) {
      payload.logger.warn(
        'Telegram order notification skipped: bot token or chat ID is not configured',
      )
    } else {
      const itemsText = lines
        .map(
          (line) =>
            `• ${escapeMarkdown(line.title)}${line.options ? ` (${escapeMarkdown(line.options)})` : ''} × ${line.quantity} — ${line.price * line.quantity} ₴`,
        )
        .join('\n')

      const fullName = escapeMarkdown([surname, body.customerName].filter(Boolean).join(' '))
      const carrierText = carrier ? carrierLabels[carrier] : 'Швидке замовлення'

      const msg =
        `🔔 *НОВЕ ЗАМОВЛЕННЯ #${newOrder.id}*\n\n` +
        `👤 Клієнт: ${fullName}\n` +
        (patronymic ? `👤 По батькові: ${escapeMarkdown(patronymic)}\n` : '') +
        `📞 Тел: ${body.phone}\n` +
        (isForeign ? `🌍 Країна: ${escapeMarkdown(country)}\n` : '') +
        `🚚 Доставка: ${carrierText}${addressDelivery ? ' (адресна)' : ''}\n` +
        (deliveryAddressText ? `📍 ${escapeMarkdown(deliveryAddressText)}\n` : '') +
        (comment ? `💬 Коментар: ${escapeMarkdown(comment)}\n` : '') +
        `🛍 Товари:\n${itemsText}\n` +
        `💰 Сума: ${totalAmount} ₴`

      const results = await Promise.allSettled(
        chatIds.map(async (chatId) => {
          const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: msg,
              parse_mode: 'Markdown',
            }),
          })

          if (!response.ok) {
            throw new Error(`Telegram returned HTTP ${response.status}`)
          }
        }),
      )

      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          payload.logger.error(
            { err: result.reason, chatId: chatIds[index] },
            'Telegram order notification failed',
          )
        }
      })
    }

    let liqpayPayment
    if (body.paymentMethod === 'liqpay') {
      if (
        !siteSettings?.liqpayPublicKey ||
        !siteSettings.liqpayPrivateKey ||
        !siteSettings.siteURL
      ) {
        payload.logger.warn(
          { orderID: newOrder.id },
          'LiqPay payment skipped: keys or public site URL are not configured',
        )
      } else {
        try {
          const siteURL = new URL(siteSettings.siteURL)
          const isLocalHttp =
            siteURL.protocol === 'http:' &&
            (siteURL.hostname === 'localhost' || siteURL.hostname === '127.0.0.1')
          if (siteURL.protocol !== 'https:' && !isLocalHttp) {
            throw new Error('Public site URL must use HTTPS')
          }

          const origin = siteURL.origin
          liqpayPayment = generateLiqPayData({
            amount: totalAmount,
            description: `Замовлення #${newOrder.id}`,
            orderId: String(newOrder.id),
            publicKey: siteSettings.liqpayPublicKey,
            privateKey: siteSettings.liqpayPrivateKey,
            serverUrl: `${origin}/api/payments/liqpay/callback`,
            resultUrl: `${origin}/checkout?orderId=${encodeURIComponent(String(newOrder.id))}`,
          })
        } catch (error) {
          payload.logger.warn(
            { err: error, orderID: newOrder.id },
            'LiqPay payment skipped: public site URL is invalid',
          )
        }
      }
    }

    return NextResponse.json({ success: true, orderId: newOrder.id, liqpayPayment })
  } catch (error) {
    console.error(locale === 'ru' ? 'Ошибка создания заказа:' : 'Помилка створення замовлення:', error)
    return fail(messages.failedCreate, 500)
  }
}