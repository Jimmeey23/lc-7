const axios = require('axios');

const TOKEN_URL = 'https://api.momence.com/api/v2/auth/token';
const COOKIE_TTL_MS = 6 * 60 * 60 * 1000;

// Turn whatever the cookie webhook returned into a "name=value; name2=value2" header.
// Accepts a raw string, { cookies | allCookies | cookie | Cookie | data: ... },
// an array of strings, or an array of { name, value } objects (n8n may wrap in [ ]).
function parseCookies(data) {
    if (data == null) return '';
    if (typeof data === 'string') {
        const text = data.trim();
        if (text.startsWith('{') || text.startsWith('[')) {
            try { return parseCookies(JSON.parse(text)); } catch { /* plain string */ }
        }
        return text;
    }
    if (Array.isArray(data)) {
        if (data.length === 1 && data[0] && typeof data[0] === 'object' && !('name' in data[0])) return parseCookies(data[0]);
        return data
            .map(item => (typeof item === 'string' ? item.trim() : item?.name ? `${item.name}=${item.value ?? ''}` : ''))
            .filter(Boolean)
            .join('; ');
    }
    if (typeof data === 'object') {
        for (const key of ['allCookies', 'cookies', 'cookie', 'Cookie', 'MOMENCE_ALL_COOKIES', 'data', 'json']) {
            if (data[key] != null) {
                const found = parseCookies(data[key]);
                if (found) return found;
            }
        }
    }
    return '';
}

// Supplies the Momence host-API bearer token and session cookies for one location.
// Static values from env win; otherwise the token comes from the OAuth password
// grant and the cookies from the location's cookie webhook (n8n), both cached and
// refreshed on demand (e.g. after a 401/403).
function createMomenceAuth(config, httpClient = axios) {
    const creds = config.momenceV2 || {};
    const canFetchToken = Boolean(creds.clientId && creds.clientSecret && creds.username && creds.password);
    const cookieWebhookUrl = config.cookieWebhookUrl || '';

    let token = config.accessToken ? { value: config.accessToken, expiresAt: Infinity, refreshToken: null } : null;
    let cookies = config.allCookies ? { value: config.allCookies, expiresAt: Infinity } : null;
    let tokenPending = null;
    let cookiePending = null;

    async function requestToken(body) {
        const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
        const response = await httpClient.post(TOKEN_URL, new URLSearchParams(body).toString(), {
            headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            timeout: 30000
        });
        const data = response.data || {};
        const value = data.access_token || data.accessToken;
        if (!value) throw new Error('Momence token response had no access_token');
        const expiresAt = data.accessTokenExpiresAt ? new Date(data.accessTokenExpiresAt).getTime() : Date.now() + 50 * 60 * 1000;
        token = { value, expiresAt, refreshToken: data.refresh_token || data.refreshToken || null };
        return value;
    }

    async function fetchToken() {
        if (token?.refreshToken) {
            try {
                return await requestToken({ grant_type: 'refresh_token', refresh_token: token.refreshToken });
            } catch (error) {
                console.warn(`Momence token refresh failed for ${config.locationId}, logging in again: ${error.message}`);
            }
        }
        return requestToken({ grant_type: 'password', username: creds.username, password: creds.password });
    }

    async function getAccessToken(force = false) {
        const fresh = token && token.expiresAt - Date.now() > 60 * 1000;
        if (fresh && !(force && canFetchToken)) return token.value;
        if (!canFetchToken) {
            if (token) return token.value;
            throw new Error(`No Momence access token for ${config.locationId}: set the access token or the API client ID/secret/username/password`);
        }
        if (!tokenPending) tokenPending = fetchToken().finally(() => { tokenPending = null; });
        return tokenPending;
    }

    async function fetchCookies() {
        const response = await httpClient.post(cookieWebhookUrl, { locationId: config.locationId, hostId: config.hostId }, {
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/plain' },
            timeout: 120000
        });
        const value = parseCookies(response.data);
        if (!value || /workflow was started/i.test(value)) {
            throw new Error('Cookie webhook returned no cookies — set the n8n Webhook node to respond with the cookie string when the workflow finishes');
        }
        cookies = { value, expiresAt: Date.now() + COOKIE_TTL_MS };
        console.log(`🍪 Refreshed Momence cookies for ${config.locationId}`);
        return value;
    }

    async function getCookies(force = false) {
        const fresh = cookies && cookies.expiresAt > Date.now();
        if (fresh && !(force && cookieWebhookUrl)) return cookies.value;
        if (!cookieWebhookUrl) {
            if (cookies) return cookies.value;
            throw new Error(`No Momence cookies for ${config.locationId}: set the cookies or the cookie webhook URL`);
        }
        if (!cookiePending) cookiePending = fetchCookies().finally(() => { cookiePending = null; });
        return cookiePending;
    }

    return {
        getAccessToken,
        getCookies,
        // True when a 401/403 could be fixed by fetching new credentials.
        canRefresh: canFetchToken || Boolean(cookieWebhookUrl),
        async refresh() {
            await Promise.all([
                canFetchToken ? getAccessToken(true) : null,
                cookieWebhookUrl ? getCookies(true) : null
            ]);
        }
    };
}

module.exports = { createMomenceAuth, parseCookies };
