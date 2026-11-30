import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

export interface FetchedProductImage {
  buffer: Buffer;
  mimeType: string;
  sourceUrl: string;
  sourceTitle: string;
  searchQueries: string[];
}

export function detectImageMimeType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  const header6 = buf.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return 'image/gif';
  }
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function isRestrictedIp(ip: string): boolean {
  const clean = ip.toLowerCase();
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA
    if (clean.startsWith('fe80:')) return true; // Link-local
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice(7);
      if (net.isIPv4(mapped)) return isRestrictedIp(mapped);
    }
    return false;
  }
  return true;
}

async function validatePublicUrl(rawUrl: string): Promise<URL | null> {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return null;
    }
    if (net.isIP(host)) {
      return isRestrictedIp(host) ? null : parsed;
    }
    const records = await dns.lookup(host, { all: true });
    if (!records.length) return null;
    for (const rec of records) {
      if (isRestrictedIp(rec.address)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

async function safeFetch(
  rawUrl: string,
  accept: string,
  maxBytes: number,
  hops = 0
): Promise<{ ok: boolean; status: number; contentType: string; finalUrl: string; buffer: Buffer } | null> {
  if (hops > 3) return null;
  const validated = await validatePublicUrl(rawUrl);
  if (!validated) return null;

  try {
    const response = await fetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(7500),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BentosHardwareCatalogue/1.0)',
        Accept: accept,
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc) return null;
      const nextUrl = new URL(loc, validated).toString();
      return safeFetch(nextUrl, accept, maxBytes, hops + 1);
    }

    if (!response.ok) return null;

    const declaredLen = Number(response.headers.get('content-length') || '0');
    if (declaredLen > maxBytes) return null;

    const arr = await response.arrayBuffer();
    if (arr.byteLength > maxBytes) return null;

    return {
      ok: true,
      status: response.status,
      contentType: (response.headers.get('content-type') || '').toLowerCase(),
      finalUrl: validated.toString(),
      buffer: Buffer.from(arr),
    };
  } catch {
    return null;
  }
}

function extractImageUrlsFromHtml(html: string, pageUrl: string): string[] {
  const candidates: string[] = [];
  const patterns = [
    /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/gi,
    /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/gi,
    /"image"\s*:\s*"(https?:\/\/[^"]+)"/gi,
  ];

  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      try {
        const resolved = new URL(m[1].replace(/&amp;/g, '&'), pageUrl).toString();
        candidates.push(resolved);
      } catch {
        // ignore invalid URL
      }
    }
  }
  return Array.from(new Set(candidates));
}

function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
  return Array.from(new Set(matches.map((u) => u.replace(/[.,;!?]+$/, ''))));
}

export async function fetchProductImageWithAi(params: {
  productName: string;
  sku?: string;
  categoryName?: string;
  customQuery?: string;
}): Promise<FetchedProductImage> {
  const apiKey = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.API_KEY ||
    ''
  ).trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'Gemini API key is not configured. Please add GEMINI_API_KEY in Settings > Secrets to fetch images with AI.'
    ) as Error & { statusCode?: number };
    err.statusCode = 422;
    throw err;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const searchSubject = (params.customQuery || params.productName).trim();
  const prompt = [
    `Find a clear, real product photograph on the public web for this hardware store item:`,
    `Product: ${searchSubject}`,
    params.categoryName ? `Category: ${params.categoryName}` : '',
    params.sku ? `SKU/Code: ${params.sku}` : '',
    `Use Google Search to locate reliable product pages or direct product image URLs (JPG, PNG, or WebP) showing the physical hardware item.`,
    `List up to 5 direct HTTPS image URLs or official product page URLs on separate lines.`,
  ]
    .filter(Boolean)
    .join('\n');

  let response;
  try {
    response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
  } catch (rawErr: unknown) {
    const msg = (rawErr as Error)?.message || 'Gemini search failed.';
    const lower = msg.toLowerCase();
    if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403') || lower.includes('400')) {
      const err = new Error(
        'Gemini API key could not be verified. Please check GEMINI_API_KEY in Settings > Secrets.'
      ) as Error & { statusCode?: number };
      err.statusCode = 403;
      throw err;
    }
    if (lower.includes('resource_exhausted') || lower.includes('429')) {
      const err = new Error(
        'AI image search quota reached. Please wait a moment or select a billing-enabled API key in Settings > Secrets.'
      ) as Error & { statusCode?: number };
      err.statusCode = 429;
      throw err;
    }
    if (lower.includes('not_found') || lower.includes('404')) {
      const err = new Error(
        'AI image search model is unavailable right now. Please upload a product image manually.'
      ) as Error & { statusCode?: number };
      err.statusCode = 422;
      throw err;
    }
    throw rawErr;
  }

  const text = response.text || '';
  const groundingMeta = response.candidates?.[0]?.groundingMetadata;
  const searchQueries = groundingMeta?.webSearchQueries || [];
  const chunks = groundingMeta?.groundingChunks || [];

  const directCandidates: Array<{ url: string; title: string; pageUrl: string }> = [];
  const pageCandidates: Array<{ url: string; title: string }> = [];

  for (const url of extractUrlsFromText(text)) {
    if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(url)) {
      directCandidates.push({ url, title: searchSubject, pageUrl: url });
    } else {
      pageCandidates.push({ url, title: searchSubject });
    }
  }

  for (const chunk of chunks) {
    const uri = chunk.web?.uri;
    const title = chunk.web?.title || searchSubject;
    if (!uri) continue;
    if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(uri)) {
      directCandidates.push({ url: uri, title, pageUrl: uri });
    } else {
      pageCandidates.push({ url: uri, title });
    }
  }

  const triedImages = new Set<string>();
  const maxBytes = 5 * 1024 * 1024;

  // 1. Try direct image URLs first
  for (const cand of directCandidates.slice(0, 8)) {
    if (triedImages.has(cand.url)) continue;
    triedImages.add(cand.url);
    const res = await safeFetch(cand.url, 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5', maxBytes);
    if (!res || res.buffer.length < 2048) continue;
    const mimeType = detectImageMimeType(res.buffer);
    if (mimeType) {
      return {
        buffer: res.buffer,
        mimeType,
        sourceUrl: res.finalUrl,
        sourceTitle: cand.title,
        searchQueries,
      };
    }
  }

  // 2. Fetch grounded web pages and inspect OpenGraph/meta product images
  const triedPages = new Set<string>();
  for (const page of pageCandidates.slice(0, 6)) {
    if (triedPages.has(page.url)) continue;
    triedPages.add(page.url);
    const pageRes = await safeFetch(page.url, 'text/html,application/xhtml+xml,image/*;q=0.5', 1024 * 1024);
    if (!pageRes) continue;

    // Grounding redirect URL might itself return an image
    const directMime = detectImageMimeType(pageRes.buffer);
    if (directMime && pageRes.buffer.length >= 2048) {
      return {
        buffer: pageRes.buffer,
        mimeType: directMime,
        sourceUrl: pageRes.finalUrl,
        sourceTitle: page.title,
        searchQueries,
      };
    }

    if (!pageRes.contentType.includes('text/html')) continue;
    const html = pageRes.buffer.toString('utf8');
    const imgUrls = extractImageUrlsFromHtml(html, pageRes.finalUrl);

    for (const imgUrl of imgUrls.slice(0, 4)) {
      if (triedImages.has(imgUrl)) continue;
      triedImages.add(imgUrl);
      const imgRes = await safeFetch(imgUrl, 'image/webp,image/png,image/jpeg,*/*;q=0.5', maxBytes);
      if (!imgRes || imgRes.buffer.length < 2048) continue;
      const mimeType = detectImageMimeType(imgRes.buffer);
      if (mimeType) {
        return {
          buffer: imgRes.buffer,
          mimeType,
          sourceUrl: pageRes.finalUrl,
          sourceTitle: page.title,
          searchQueries,
        };
      }
    }
  }

  const notFound = new Error(
    `AI search could not retrieve a downloadable product photo for "${searchSubject}". Try refining the product name or upload an image manually.`
  ) as Error & { statusCode?: number };
  notFound.statusCode = 404;
  throw notFound;
}
