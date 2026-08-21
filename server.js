const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

// Legacy fallback origin — only used by the old-style domain-swap route
// below. The new /proxy?url= route (used by the player) doesn't need
// this at all, so CDN domain mismatches can't happen anymore.
const CDN_ORIGIN = (process.env.CDN_ORIGIN || 'https://d3m1sq3dodf0v9.cloudfront.net').replace(/\/+$/, '');

// ---- CORS (allow the player, hosted anywhere, to fetch through us) ----
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }
    next();
});

app.get('/', (req, res) => {
    res.json({
        status: 'ok',
        message: 'HLS proxy is running',
        mode: 'dynamic (?url=) — no fixed CDN_ORIGIN required'
    });
});

app.get('/health', (req, res) => res.send('ok'));

// ---- NEW: dynamic proxy route ----
// Player sends the FULL original URL (any CDN/domain) as ?url=...
// so this server always fetches the right origin, no matter which
// CloudFront distribution or domain the stream happens to use.
app.get('/proxy', async (req, res) => {
    // Don't rely on express's parsed req.query.url — if the caller
    // forgot to encodeURIComponent() the target URL, express's query
    // parser truncates at the first unescaped '&' (e.g. CloudFront's
    // own &Key-Pair-Id=...&Policy=... get cut off, breaking the
    // signature). Instead, grab everything after "url=" as one piece,
    // then decode it. Works whether the caller sent it encoded or raw.
    const rawQuery = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
    const marker = 'url=';
    const markerIdx = rawQuery.indexOf(marker);
    if (markerIdx === -1) {
        return res.status(400).send('Missing ?url= parameter');
    }

    let targetUrl = rawQuery.slice(markerIdx + marker.length);
    try {
        targetUrl = decodeURIComponent(targetUrl);
    } catch (e) {
        // Not percent-encoded (or malformed) — use as received
    }

    if (!targetUrl) {
        return res.status(400).send('Missing ?url= parameter');
    }

    try {
        const upstreamHeaders = {};
        if (req.headers.range) upstreamHeaders['Range'] = req.headers.range;

        const upstream = await fetch(targetUrl, { headers: upstreamHeaders });

        if (!upstream.ok && upstream.status !== 206) {
            res.status(upstream.status);
            const errText = await upstream.text().catch(() => '');
            return res.send(errText || `Upstream returned ${upstream.status}`);
        }

        const contentType = upstream.headers.get('content-type') || '';
        const isPlaylist = targetUrl.split('?')[0].endsWith('.m3u8') || contentType.includes('mpegurl') || contentType.includes('vnd.apple.mpegurl');

        if (isPlaylist) {
            const text = await upstream.text();
            const rewritten = rewritePlaylist(text, targetUrl);
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            return res.send(rewritten);
        }

        // Segments, keys, etc. — stream through as-is
        res.status(upstream.status);
        if (contentType) res.setHeader('Content-Type', contentType);
        const contentLength = upstream.headers.get('content-length');
        if (contentLength) res.setHeader('Content-Length', contentLength);
        const contentRange = upstream.headers.get('content-range');
        if (contentRange) res.setHeader('Content-Range', contentRange);
        const acceptRanges = upstream.headers.get('accept-ranges');
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.send(buffer);

    } catch (err) {
        console.error('Proxy error for', targetUrl, err.message);
        res.status(502).send('Bad gateway: ' + err.message);
    }
});

// Rewrites every relative/absolute reference inside an m3u8 playlist
// (segments, sub-playlists, keys) so they route back through THIS
// proxy's /proxy?url= endpoint, resolved to an absolute URL first —
// keeps the signed query string alive and works for any domain.
function rewritePlaylist(text, sourceUrl) {
    let sourceQuery = '';
    try {
        sourceQuery = new URL(sourceUrl).search; // e.g. "?Signature=...&Key-Pair-Id=...&Policy=..."
    } catch (e) { /* ignore, leave sourceQuery empty */ }

    return text
        .split('\n')
        .map((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return line; // comments/tags untouched

            let absolute;
            try {
                absolute = new URL(trimmed, sourceUrl);
            } catch (e) {
                return line; // not a URL-like line, leave untouched
            }

            // Relative lines (segments, sub-playlists) don't inherit the
            // parent m3u8's query string automatically. CloudFront signed
            // URLs here use a wildcard resource policy, so the SAME
            // signature works for every file under that path — reattach
            // it when the line doesn't already have its own query.
            if (!absolute.search && sourceQuery) {
                absolute.search = sourceQuery;
            }

            return '/proxy?url=' + encodeURIComponent(absolute.toString());
        })
        .join('\n');
}

// ---- LEGACY: old domain-swap route (kept for backward compatibility) ----
// Only used if something still calls the proxy without /proxy?url=.
// Forwards path+query straight to the fixed CDN_ORIGIN above.
app.get(/^\/(.+\.(m3u8|ts|key))$/i, async (req, res) => {
    const targetPath = req.params[0] || '';
    const queryString = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const targetUrl = `${CDN_ORIGIN}/${targetPath}${queryString}`;

    try {
        const upstream = await fetch(targetUrl);
        if (!upstream.ok && upstream.status !== 206) {
            res.status(upstream.status);
            return res.send(await upstream.text().catch(() => `Upstream returned ${upstream.status}`));
        }
        const contentType = upstream.headers.get('content-type') || '';
        const isPlaylist = targetPath.endsWith('.m3u8');
        if (isPlaylist) {
            const text = await upstream.text();
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            return res.send(rewritePlaylist(text, targetUrl));
        }
        res.status(upstream.status);
        if (contentType) res.setHeader('Content-Type', contentType);
        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.send(buffer);
    } catch (err) {
        res.status(502).send('Bad gateway: ' + err.message);
    }
});

app.listen(PORT, () => {
    console.log(`HLS proxy listening on port ${PORT}`);
    console.log(`Dynamic mode active — use /proxy?url=<encoded m3u8 url>`);
});
