# 55 PARTY 2027

Chipta sotuv sayti: statik sahifa (`index.html`) + Vercel Serverless funksiya (`api/rpc.js`) + Upstash Redis bazasi.

## Fayl tuzilmasi (Vercel uchun to'g'ri joylashuv)
```
index.html        <- bosh sahifa (REPO ILDIZIDA turishi shart)
api/rpc.js        <- server (aynan "api" papkasi ichida)
package.json
vercel.json
test/             <- lokal sinovlar (ixtiyoriy, `npm test`)
```

## Environment Variables (Vercel > Settings > Environment Variables)
| Nomi | Majburiymi | Izoh |
|---|---|---|
| `KV_REST_API_URL` | **Ha** | Upstash Redis REST URL (Storage ulanganda avtomatik qo'shiladi) |
| `KV_REST_API_TOKEN` | **Ha** | Upstash Redis REST token (avtomatik) |
| `ADMIN_USER` | Yo'q | Bo'sh qoldirilsa admin logini `akow` |
| `ADMIN_PASSWORD` | Yo'q | Qo'yilsa, koddagi parol o'rniga shu parol ishlaydi |
| `AUTH_SECRET` | Yo'q | Admin tokenlarini imzolash uchun uzun tasodifiy matn (tavsiya) |

`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` nomlari ham qabul qilinadi.
Environment Variables o'zgargandan keyin **qayta deploy** qilish shart.

## Lokal sinov
`npm test` — sinov Redis bilan 40 ta API testini ishga tushiradi.
