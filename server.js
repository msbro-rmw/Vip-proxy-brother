const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

// The CDN origin to forward requests to. Change this in Render's
// environment variables (CDN_ORIGIN) whenever the source changes —
// no code edit needed.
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
        forwarding_to: CDN_ORIGIN
    });
});

// Health check (useful for Render's health check config)
app.get('/health', (req, res) => res.send('ok'));

// ---- Main proxy handler ----
// Forwards any path+query straight to CDN_ORIGIN.
// If the response is an .m3u8 playlist, rewrite relative lines so
// they keep the original signed query string (needed because
// CloudFront signed-URL policies usually cover the whole path with
// a wildcard, and relative segment/sub-playlist lines in the
// manifest don't carry the signature by themselves).
app.get(/^\/(.*)/, async (req, res) => {
    const targetPath = req.params[0] || '';
    const queryString = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const targetUrl = `${CDN_ORIGIN}/${targetPath}${queryString}`;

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
        const isPlaylist = targetPath.endsWith('.m3u8') || contentType.includes('mpegurl') || contentType.includes('vnd.apple.mpegurl');

        if (isPlaylist) {
            const text = await upstream.text();
            const rewritten = rewritePlaylist(text, queryString);
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            return res.send(rewritten);
        }

        // Non-playlist (segments, keys, etc.) — stream through as-is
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

// Appends the original query string to any relative (non-comment,
// non-absolute-URL) line in an HLS playlist so segments and
// sub-playlists keep the signature when the browser resolves them
// against this proxy's URL.
function rewritePlaylist(text, queryString) {
    if (!queryString) return text;

    return text
        .split('\n')
        .map((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return line; // comments/tags untouched
            if (/^https?:\/\//i.test(trimmed)) return line;       // already absolute, leave it
            if (trimmed.includes('?')) return line;                // already has its own query

            return trimmed + queryString;
        })
        .join('\n');
}

app.listen(PORT, () => {
    console.log(`HLS proxy listening on port ${PORT}`);
    console.log(`Forwarding to: ${CDN_ORIGIN}`);
});
