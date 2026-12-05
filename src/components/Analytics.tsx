'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'

type AnalyticsProps = {
  googleTagManagerId?: string | null
}

type Consent = 'all' | 'necessary'

// Для localStorage (облачко на сайте) и для cookie (сервер читает при оформлении заказа)
const STORAGE_KEY = 'cookie-consent'
const COOKIE_NAME = 'cookie-consent'
const COOKIE_DAYS = 180

const text = {
  uk: {
    message: 'Ми використовуємо cookie, щоб сайт працював краще.',
    all: 'Прийняти все',
    decline: 'Відмовитися',
    details: 'Детальніше',
    privacyHref: '/privacy',
  },
  ru: {
    message: 'Мы используем cookie, чтобы сайт работал лучше.',
    all: 'Принять все',
    decline: 'Отказаться',
    details: 'Подробнее',
    privacyHref: '/ru/privacy',
  },
}

// Google Consent Mode v2: разрешения для Google-тегов
const deniedConsent = {
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
  analytics_storage: 'denied',
}

const grantedConsent = {
  ad_storage: 'granted',
  ad_user_data: 'granted',
  ad_personalization: 'granted',
  analytics_storage: 'granted',
}

type DataLayerWindow = { dataLayer: unknown[] }

// Google требует передавать в dataLayer именно объект arguments, а не массив.
// Параметры объявлены, чтобы TypeScript разрешал вызов с аргументами
function gtag(..._args: unknown[]) {
  ;(window as unknown as DataLayerWindow).dataLayer.push(arguments)
}

// Записываем cookie согласия. Сервер сможет её прочитать при создании заказа
const saveConsentCookie = (value: Consent) => {
  const maxAge = COOKIE_DAYS * 24 * 60 * 60
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${COOKIE_NAME}=${value}; path=/; max-age=${maxAge}; SameSite=Lax${secure}`
}

export function Analytics({ googleTagManagerId }: AnalyticsProps) {
  const pathname = usePathname()
  const locale = pathname === '/ru' || pathname.startsWith('/ru/') ? 'ru' : 'uk'

  const [consent, setConsent] = useState<Consent | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const w = window as unknown as DataLayerWindow
    w.dataLayer = w.dataLayer || []

    const saved = localStorage.getItem(STORAGE_KEY)

    // Шаг 1: по умолчанию всё запрещено. Это записывается ДО загрузки GTM
    gtag('consent', 'default', { ...deniedConsent, wait_for_update: 500 })

    // Шаг 2: если раньше нажали «Принять все», разрешаем сразу
    if (saved === 'all') {
      gtag('consent', 'update', grantedConsent)
    }

    if (saved === 'all' || saved === 'necessary') {
      setConsent(saved)
      saveConsentCookie(saved)
    }
    setReady(true)

    // Шаг 3: GTM загружаем всегда, но его теги видят статус согласия
    if (googleTagManagerId && !document.getElementById('gtm-script')) {
      w.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' })
      const script = document.createElement('script')
      script.id = 'gtm-script'
      script.async = true
      script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(googleTagManagerId)}`
      document.head.appendChild(script)
    }
  }, [googleTagManagerId])

  // Выбор запоминаем в браузере и в cookie, разрешения меняем, облачко закрываем
  const choose = (value: Consent) => {
    localStorage.setItem(STORAGE_KEY, value)
    saveConsentCookie(value)
    gtag('consent', 'update', value === 'all' ? grantedConsent : deniedConsent)
    setConsent(value)
  }

  const t = text[locale]

  return (
    <>
      {/* Облачко в правом нижнем углу: без затемнения, сайт доступен, прокрутка работает */}
      {ready && consent === null && (
        <div
          role="region"
          aria-label="Cookie"
          className="fixed right-4 bottom-4 z-[60] w-[300px] max-w-[calc(100vw-2rem)] rounded-3xl border border-white/60 bg-white/90 p-5 text-sm text-neutral-800 shadow-2xl backdrop-blur-md sm:right-6 sm:bottom-6 dark:border-neutral-700 dark:bg-neutral-900/90 dark:text-neutral-100"
        >
          <p className="mb-4 leading-relaxed">
            {t.message}{' '}
            <Link href={t.privacyHref} className="underline underline-offset-2">
              {t.details}
            </Link>
          </p>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => choose('all')}
              className="flex-1 rounded-full bg-[#0b7a78] px-4 py-2 text-xs font-medium text-white transition hover:opacity-90"
            >
              {t.all}
            </button>
            <button
              type="button"
              onClick={() => choose('necessary')}
              className="flex-1 rounded-full border border-neutral-300 px-4 py-2 text-xs transition hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
            >
              {t.decline}
            </button>
          </div>
        </div>
      )}
    </>
  )
}