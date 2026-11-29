# Number Servi Bot (Node.js + TypeScript)

منصة وبوت خدمات الأرقام الافتراضية (SMS OTP)، خدمات السوشيال ميديا (SMM)، شحن الألعاب، وإدارة المحافظ والإيداعات ولوحة تحكم الإدارة، تم ترحيلها للعمل على بيئة **Node.js + TypeScript + Express + React**.

## التشغيل (Development & Production)

```bash
npm install
npm run dev
```

- يعمل الخادم والواجهة معاً على المنفذ `3000` (`0.0.0.0:3000`).
- لبناء النسخة الإنتاجية وتشغيلها:

```bash
npm run build
npm start
```

## متغيرات البيئة (`.env.example`)

- `BOT_TOKEN`: توكن بوت تليجرام (اختياري؛ في حال إضافته يعمل البوت تلقائياً بوضع Long Polling بالتوازي مع لوحة الويب).
- `ADMIN_ID`: معرّف تليجرام للمشرف.
- `CHANNEL_ID`, `CHANNEL_USERNAME`, `CHANNEL_INVITE_LINK`: بيانات قناة الاشتراك الإجباري الافتراضية.
- `HERO_SMS_API_KEY`: مفتاح API لمزود الأرقام الافتراضية (`hero-sms.com`).
- `JAP_API_KEY`: مفتاح API لمزود السوشيال ميديا (`justanotherpanel.com`).
