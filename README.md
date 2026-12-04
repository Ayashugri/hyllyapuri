# Hyllyapuri: shelf assistant for grocery store staff

**A mobile web app for store staff: scan a barcode, see the till price instantly, report wrong shelf labels, and build a shared order list.**

I built it for the grocery store where I work, and the staff use it every day on their own phones with about 19,000 barcodes. This repository is a public copy with invented demo products. The store's real prices and data are not in it.

**▶ Live demo: https://hyllyapuri-demo.netlify.app** (PIN `1234`, open it on your phone. The demo data resets every day.)

<p>
  <img src="docs/screenshots/02-hintakortti.jpg" width="200" alt="Price card after scanning a barcode">
  <img src="docs/screenshots/04-haku.jpg" width="200" alt="Search that understands Finnish inflections">
  <img src="docs/screenshots/06-hintaerot.jpg" width="200" alt="Price discrepancy reports">
  <img src="docs/screenshots/05-tilauslista.jpg" width="200" alt="Shared order list">
</p>

> 🇫🇮 **Suomeksi:** Hyllyapuri on kaupan henkilökunnan puhelinsovellus. Sillä luetaan viivakoodi ja nähdään kassan hinta heti, ilmoitetaan väärästä hyllyhinnasta, haetaan tuotteita nimellä tai puhumalla ja kootaan yhteinen tilauslista. Tein sovelluksen työpaikkani ruokakauppaan, jossa se on päivittäisessä käytössä. Tämä repo on julkinen kopio keksityillä tuotteilla. Kokeile demoa: https://hyllyapuri-demo.netlify.app (PIN 1234).

## The problem

The till system was the only reliable source for prices, but it was stuck behind the counter. On the shop floor, staff had no quick way to:

- check a product's price,
- notice that a shelf label was wrong,
- or write down what needed ordering.

This led to wrong shelf prices, unhappy customers and handwritten order notes.

## What it does

| | Feature | Who |
|---|---|---|
| 📷 | **Barcode scanning** with the phone camera: EAN-13/8, UPC, Code 128 and GS1 DataMatrix. It beeps and vibrates on a hit. | Everyone |
| 💶 | **Instant price card** with the product photo, from Open Food Facts or taken by staff. | Everyone |
| 🔎 | **Search by name**, with several words, with or without Finnish letters (`ruisleipa` finds `Ruisleipä`), and with inflected words (`maitoa` finds `Maito`). | Everyone |
| 🎤 | **Voice search** in Finnish, using the phone's built-in speech recognition. | Everyone |
| 🏷️ | **Price discrepancy reports.** "Shelf price is different": the manager either fixes the label, or confirms that the till price changed and updates the app with one tap. | Everyone / manager |
| 📝 | **Shared order list**, synced between all phones and exported as CSV or email. | Everyone |
| 📅 | **Expiry date tracking** for products close to their date. | Manager |
| ⬆️ | **Price upload.** The manager uploads the till system's CSV export, and new prices are live for everyone within a minute. One-click rollback. | Manager |
| 👥 | **Personal PINs** for each employee, so reports and orders show who made them. | Manager |

## Tech stack

- **Frontend:** React 19, TypeScript and Vite, as a mobile-first PWA with no UI framework (hand-written CSS).
- **Backend:** one Netlify Function written in TypeScript. The same request handler also runs inside the Vite dev server, so local development and production behave the same.
- **Storage:** Netlify Blobs, a key-value store, with strong consistency.
- **Barcode reading:** the browser's native `BarcodeDetector`, with a fallback to [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (WebAssembly) on iPhones and other browsers that lack it.
- **Tests:** Node's built-in test runner.

```
 Phone (PWA)                              Netlify
┌─────────────────────────┐   HTTPS   ┌──────────────────────────────────┐
│ React UI                │ ───────►  │ /api/*  one serverless function  │
│ • camera + barcode read │           │ • auth (HMAC sessions, lockout)  │
│ • price card, search    │ ◄───────  │ • price lookup + search index    │
│ • voice search          │   JSON    │ • reports, order list, users     │
└─────────────────────────┘           │ • image proxy (Open Food Facts)  │
                                      └──────────────┬───────────────────┘
                                                     │
                                              Netlify Blobs
                                   (prices, reports, orders, images)
```

## Engineering highlights

- **Messy real-world CSV import** (`scripts/csv-loader.mjs`). The till export has inconsistent column names, `;` or `,` delimiters, and several barcodes per product.
  - The loader detects the encoding: UTF-8 is validated by hand, with a Windows-1252 fallback.
  - It repairs Finnish letters that came through a DOS code page (`Ž` back to `Ä`, `™` back to `Ö`).
  - It refuses to publish a broken price list instead of showing wrong prices.
- **GS1 DataMatrix parsing** (`src/gs1.ts`). It reads GTINs and expiry dates from the 2D codes printed on fresh products.
- **Never show a wrong price.**
  - A new price upload is checked first. If the new file has clearly fewer products than the current list (a wrong or cut-off export), the manager must confirm it.
  - The previous list is kept for rollback.
  - Manual price changes are tracked, so the next upload can report any mismatch.
- **Security without user accounts.**
  - Sessions are signed HMAC tokens that expire after 12 hours.
  - Personal PINs are stored only as HMAC hashes.
  - Logins are locked for 5 minutes after 5 wrong PINs from one IP.
  - A strict Content Security Policy is in place, and product images are proxied so the phone never talks to third parties.
- **Finnish-aware search.**
  - Accents and case are ignored.
  - When nothing matches exactly, the search strips Finnish inflection endings (`-a`, `-n`, `-ssa`, `-sta`, …), then falls back to word prefixes. This makes voice search work with natural speech.
- **Fast on a shop floor.**
  - The product image starts loading at the moment of the beep, in parallel with the price.
  - Prices are cached on the phone for 2 minutes.
  - The server checks for a new price list at most every 30 seconds, using ETags.

## Run locally

```bash
npm install
npm run dev        # http://localhost:8002, PIN 1234 (demo products from demo/tuotteet.csv)
npm test
```

To use your own products, put your till system's CSV export at `backend/tuotteet.csv`, which is git-ignored. Columns are detected automatically. If needed, you can force them with `COL_BARCODE`, `COL_NAME` and `COL_PRICE`.

## Deploy your own

1. Fork this repository and create a Netlify site from it.
2. In `netlify.toml`, remove the demo settings `PRODUCTS_CSV`, `DEMO_MODE` and `VITE_DEMO`.
3. Set `STAFF_PIN` in Netlify's environment variables. This is the manager's PIN.
4. Log in as manager and upload your price CSV from the ⬆️ button.

## About the demo

The demo runs the same code with `DEMO_MODE=1`. In that mode:

- the products are invented (except a few well-known brands, used so that product images can be shown);
- the PIN is public;
- visitor data goes into stores that reset every day;
- uploading your own photos is disabled.

---

Built by [Ayashugri](https://github.com/Ayashugri). Product images come from [Open Food Facts](https://world.openfoodfacts.org) (CC BY-SA).
