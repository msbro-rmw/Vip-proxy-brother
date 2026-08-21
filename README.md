# HLS Proxy Backend

CloudFront (ya kisi bhi CDN) ke HLS stream (m3u8 + segments) ko forward karta hai,
CORS headers add karta hai, aur signed URLs ke relative segment/sub-playlist
lines mein original query (signature) daal deta hai.

## Local test

```bash
npm install
CDN_ORIGIN=https://d3m1sq3dodf0v9.cloudfront.net npm start
```

Phir browser mein: `http://localhost:3000/index_8.m3u8?Signature=...&Key-Pair-Id=...&Policy=...`
— proxy isi query ke saath CDN se fetch karke serve karega.

## Render par deploy

1. Ye repo GitHub par push karo.
2. Render dashboard → **New +** → **Web Service** → apna repo select karo.
3. Settings:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
4. **Environment** tab mein add karo:
   - `CDN_ORIGIN` = `https://d3m1sq3dodf0v9.cloudfront.net` (jab CDN domain change ho, sirf ye value update karo — code touch nahi karna)
5. Deploy hone ke baad Render tumhe URL dega jaise:
   `https://your-service-name.onrender.com`

Ye URL hi **PW Live Player** ke "Proxy Base" field mein daalna hai.

## Kaam kaise karta hai

- Player, original CloudFront URL ka path + query nikal ke proxy base ke saath bhejta hai
  (e.g. `https://your-proxy.onrender.com/index_8.m3u8?Signature=...`).
- Ye server wahi path + query CDN_ORIGIN par forward karta hai.
- Agar response `.m3u8` playlist hai, toh usme jo bhi relative lines hain
  (jaise `segment_1.ts` ya kisi variant playlist ka naam), unme original
  query string add kar di jaati hai — taaki wo bhi authorized rahen jab
  browser unhe proxy ke through fetch kare.
- `.ts` segments aur baaki files seedha stream ho jaate hain, CORS headers ke saath.

## Note

- Signed URL khud expire ho sakta hai (CloudFront Policy ke andar date). Wo isi
  proxy se fix nahi hota — expire hone par player mein naya signed URL daalna
  padega (`ORIGINAL_URL` variable, player wale HTML file mein).
- Agar kabhi CDN change ho (naya CloudFront distribution, ya koi aur provider),
  bas Render ke Environment tab mein `CDN_ORIGIN` update kar dena — dobara
  deploy nahi karna padega, Render apne aap restart kar dega.
