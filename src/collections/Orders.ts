import type { Order } from '@/payload-types'
import { sendServerConversion } from '@/utilities/serverAnalytics'
import type { CollectionConfig } from 'payload'

type DeliveryData = {
  deliveryCarrier?: string | null
  addressDelivery?: boolean | null
}

// Блок доставки нужен для Новой почты и Укрпочты
const isPostCarrier = (data: DeliveryData) =>
  data.deliveryCarrier === 'nova_poshta' || data.deliveryCarrier === 'ukrposhta'

// Индекс и отчество нужны только для Укрпочты
const isUkrposhta = (data: DeliveryData) => data.deliveryCarrier === 'ukrposhta'

// Адресная доставка: отделение не нужно, есть адрес строкой и страна
const isAddressDelivery = (data: DeliveryData) => Boolean(data.addressDelivery)

// Отделение показываем только если это не адресная доставка
const showWarehouse = (data: DeliveryData) => isPostCarrier(data) && !isAddressDelivery(data)

export const Orders: CollectionConfig = {
  slug: 'orders',
  admin: {
    useAsTitle: 'id',
    defaultColumns: ['id', 'customerName', 'phone', 'totalAmount', 'status', 'createdAt'],
  },
  fields: [
    // Боковая колонка: то, что меняют при обработке заказа
    {
      name: 'status',
      type: 'select',
      interfaceName: 'OrderStatus',
      defaultValue: 'new',
      required: true,
      options: [
        { label: 'Новий', value: 'new' },
        { label: 'В обробці', value: 'in_processing' },
        { label: 'Оплачено', value: 'paid' },
        { label: 'Обробляється', value: 'processing' },
        { label: 'Виконано', value: 'completed' },
        { label: 'Скасовано', value: 'cancelled' },
        { label: 'Повернено', value: 'refunded' },
      ],
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'orderType',
      type: 'select',
      defaultValue: 'full',
      options: [
        { label: 'Повне замовлення', value: 'full' },
        { label: 'Швидке (1-клік)', value: 'quick' },
      ],
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'paymentMethod',
      type: 'select',
      label: 'Спосіб оплати',
      options: [
        { label: 'LiqPay (Онлайн)', value: 'liqpay' },
        { label: 'IBAN (Розрахунковий рахунок)', value: 'iban' },
        { label: 'Накладений платіж (200 грн предоплата)', value: 'cod' },
      ],
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'totalAmount',
      type: 'number',
      label: 'Загальна сума (грн)',
      admin: {
        position: 'sidebar',
      },
    },

    // Контакты клиента
    {
      name: 'surname',
      type: 'text',
      label: 'Прізвище',
    },
    {
      name: 'customerName',
      type: 'text',
      label: "Ім'я клієнта",
    },
    {
      name: 'patronymic',
      type: 'text',
      label: 'По батькові',
      admin: {
        description: 'Для Укрпошти. Може бути порожнім.',
        condition: (data) => isUkrposhta(data) || Boolean(data.patronymic),
      },
    },
    {
      name: 'phone',
      type: 'text',
      label: 'Телефон',
      admin: {
        components: {
          afterInput: ['@/components/admin/OrderPhoneLinks#OrderPhoneLinks'],
        },
      },
    },

    // Доставка
    {
      name: 'deliveryCarrier',
      type: 'select',
      label: 'Спосіб доставки',
      options: [
        { label: 'Нова Пошта', value: 'nova_poshta' },
        { label: 'Укрпошта', value: 'ukrposhta' },
        { label: 'Адресна доставка (старі заказы)', value: 'address' },
      ],
    },
    {
      name: 'addressDelivery',
      type: 'checkbox',
      label: 'Адресна доставка',
      admin: {
        condition: (data) => isPostCarrier(data),
      },
    },
    // Страна: только при адресной доставке, по умолчанию Україна
    {
      name: 'country',
      type: 'text',
      label: 'Країна',
      defaultValue: 'Україна',
      admin: {
        condition: (data) => isPostCarrier(data) && isAddressDelivery(data),
      },
    },
    {
      name: 'deliveryDetails',
      type: 'group',
      admin: {
        condition: (data) => isPostCarrier(data),
      },
      fields: [
        { name: 'city', type: 'text', label: 'Місто' },
        {
          name: 'warehouse',
          type: 'text',
          label: 'Відділення / Поштомат',
          admin: {
            condition: (data) => showWarehouse(data),
          },
        },
        // Индекс: для Укрпошты, при отделении подтягивается из API, при адресной вводится вручную
        {
          name: 'postcode',
          type: 'text',
          label: 'Індекс (для Укрпошти)',
          admin: {
            condition: (data) => isUkrposhta(data),
          },
        },
        // Адрес строкой: только при адресной доставке
        {
          name: 'address',
          type: 'text',
          label: 'Адреса (свободний текст)',
          admin: {
            condition: (data) => isAddressDelivery(data),
          },
        },
      ],
    },

    // Комментарий клиента
    {
      name: 'comment',
      type: 'textarea',
      label: 'Коментар до замовлення',
      admin: {
        description: 'Побажання клієнта. Може бути порожнім.',
      },
    },

    // Данные для аналитики: заполняются автоматически, только для просмотра
    {
      name: 'tracking',
      type: 'group',
      label: 'Дані для аналітики',
      admin: {
        description:
          'Заповнюється автоматично, якщо покупець погодився на cookie. Не редагувати вручну.',
      },
      fields: [
        { name: 'consent', type: 'checkbox', label: 'Згода на cookie', admin: { readOnly: true } },
        { name: 'ip', type: 'text', label: 'IP покупця', admin: { readOnly: true } },
        { name: 'userAgent', type: 'text', label: 'Браузер покупця', admin: { readOnly: true } },
        { name: 'pageURL', type: 'text', label: 'Сторінка оформлення', admin: { readOnly: true } },
        { name: 'fbp', type: 'text', label: 'Facebook _fbp', admin: { readOnly: true } },
        { name: 'fbc', type: 'text', label: 'Facebook _fbc', admin: { readOnly: true } },
        { name: 'ttp', type: 'text', label: 'TikTok _ttp', admin: { readOnly: true } },
        { name: 'ttclid', type: 'text', label: 'TikTok ttclid', admin: { readOnly: true } },
      ],
    },
  ],

     // ХУК: срабатывает ПОСЛЕ изменения заказа. Ошибки аналитики не должны откатывать заказ.
  hooks: {
    afterChange: [
      async ({ doc, previousDoc, req }) => {
        // Статус изменился с «Новий» на «В обробці» или «Оплачено» (в том числе после оплаты LiqPay)
        const isConfirmedNow =
          previousDoc?.status === 'new' &&
          (doc?.status === 'in_processing' || doc?.status === 'paid')

        if (isConfirmedNow) {
          try {
            const rawItems = (doc.items ?? []) as NonNullable<Order['items']>

            // Товары заказа. Если выбран вариант, id = товар_вариант (как в корзине)
            const items = rawItems.flatMap((item) => {
              const productID =
                typeof item.product === 'object' && item.product ? item.product.id : item.product
              if (typeof productID !== 'string') return []

              const variantID =
                typeof item.variant === 'object' && item.variant ? item.variant.id : item.variant
              const contentID =
                typeof variantID === 'string' && variantID
                  ? `${productID}_${variantID}`
                  : productID

              return [
                {
                  id: contentID,
                  quantity: item.quantity,
                  price: typeof item.unitPrice === 'number' ? item.unitPrice : undefined,
                  title: item.productTitle ?? undefined,
                },
              ]
            })

            // Сумма по позициям: цена × количество. Если цены нет у какой-то позиции,
            // берём общую сумму заказа
            const allPriced =
              rawItems.length > 0 && rawItems.every((item) => typeof item.unitPrice === 'number')
            const value = allPriced
              ? rawItems.reduce((sum, item) => sum + (item.unitPrice as number) * item.quantity, 0)
              : (doc.totalAmount ?? 0)

            // Данные покупателя из заказа. Они есть только если он дал согласие на cookie
            const tracking = doc.tracking?.consent
              ? {
                  ip: doc.tracking.ip ?? undefined,
                  userAgent: doc.tracking.userAgent ?? undefined,
                  pageURL: doc.tracking.pageURL ?? undefined,
                  fbp: doc.tracking.fbp ?? undefined,
                  fbc: doc.tracking.fbc ?? undefined,
                  ttp: doc.tracking.ttp ?? undefined,
                  ttclid: doc.tracking.ttclid ?? undefined,
                }
              : undefined

            await sendServerConversion(req.payload, {
              eventId: `purchase_${doc.id}`,
              name: 'Purchase',
              orderId: String(doc.id),
              value,
              currency: 'UAH',
              email: doc.customerEmail || undefined,
              phone: doc.phone || doc.shippingAddress?.phone || undefined,
              items,
              tracking,
            })
            // Заголовки запроса менеджера не передаём. Используем только данные покупателя из заказа
          } catch (error) {
            // Заказ уже подтверждён. Аналитику просто логируем, без отката.
            req.payload.logger.error(
              { err: error, orderID: doc.id },
              'Отправка Purchase в аналитику не удалась, заказ сохранён',
            )
          }
        }

        return doc
      },
    ],
  },
}            