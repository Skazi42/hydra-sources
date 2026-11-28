const https = require('https');
const http = require('http');
const { URL } = require('url');
const fs = require('fs');
const path = require('path');

const OUTPUT_FILE = path.join(__dirname, 'gamebounty.json');
const SITEMAP_INDEX = 'https://gamebounty.st/sitemap.xml';
const CONCURRENCY = 5;
const DELAY_MS = 500;

function fetch(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': 'HydraSourceBot/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(fetch(res.headers.location));
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function extractFromSitemap(xml) {
  const urls = [];
  const re = /<loc>(.*?)<\/loc>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    urls.push(m[1]);
  }
  return urls;
}

function extractGameSlug(url) {
  const m = url.match(/gamebounty\.st\/([a-z0-9-]+)-free-pc-download/);
  return m ? m[1] : null;
}

function extractDownloads(html, pageUrl) {
  const downloads = [];
  const linkRe = /\/api\/dl\/[^"]+/g;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const apiPath = m[0];
    const parts = apiPath.split('/');
    const encoded = parts[parts.length - 1];
    try {
      const decoded = Buffer.from(encoded, 'base64').toString('utf-8');
      if (decoded.includes('gofile.io') || decoded.includes('vikingfile.com') || decoded.includes('datanodes.to') || decoded.includes('pixeldrain.com') || decoded.includes('mediafire.com')) {
        downloads.push(decoded);
      }
    } catch {}
  }
  return downloads;
}

function extractTitle(html) {
  const m = html.match(/<title>([^<]+)/);
  if (!m) return null;
  let title = m[1]
    .replace(/\s*Free Download.*$/i, '')
    .replace(/\s*\|.*$/, '')
    .replace(/\s*\(Build[^)]*\)/i, '')
    .replace(/\s*\(v[^)]*\)/i, '')
    .trim();
  return title || null;
}

function extractFileSize(html) {
  const m = html.match(/Size \(compressed\)[^<]*<[^>]*>[^<]*(\d+(?:\.\d+)?\s*(?:GB|MB|TB))/i)
    || html.match(/([\d.]+\s*(?:GB|MB|TB))/i);
  return m ? m[1].trim() : null;
}

function extractUploadDate(html) {
  const m = html.match(/"datePublished"\s*:\s*"([^"]+)"/);
  if (m) return m[1];
  const m2 = html.match(/Posted[^<]*<[^>]*>\s*([^<]+)/i);
  if (m2) {
    try {
      const d = new Date(m2[1].trim());
      if (!isNaN(d.getTime())) return d.toISOString();
    } catch {}
  }
  return new Date().toISOString();
}

async function processChunk(gameUrls, results) {
  for (const url of gameUrls) {
    try {
      const { status, body } = await fetch(url);
      if (status !== 200) {
        console.log(`  SKIP ${url} (${status})`);
        continue;
      }
      const title = extractTitle(body);
      if (!title) { console.log(`  SKIP ${url} (no title)`); continue; }

      const uris = extractDownloads(body, url);
      if (uris.length === 0) { console.log(`  SKIP ${title} (no compatible links)`); continue; }

      const fileSize = extractFileSize(body);
      const uploadDate = extractUploadDate(body);

      results.push({
        title,
        uris,
        uploadDate,
        fileSize: fileSize || '0 MB'
      });
      console.log(`  OK   ${title} (${uris.length} links, ${fileSize})`);
    } catch (err) {
      console.log(`  ERR  ${url}: ${err.message}`);
    }
    await sleep(DELAY_MS);
  }
}

async function main() {
  console.log('Fetching sitemap index...');
  const { body: indexXml } = await fetch(SITEMAP_INDEX);
  const sitemapUrls = extractFromSitemap(indexXml)
    .filter(u => u.includes('/posts-'));

  console.log(`Found ${sitemapUrls.length} post sitemaps`);

  let allGameUrls = [];
  for (const smUrl of sitemapUrls) {
    const { body: smXml } = await fetch(smUrl);
    const urls = extractFromSitemap(smXml)
      .filter(u => u.includes('-free-pc-download'));
    allGameUrls = allGameUrls.concat(urls);
    console.log(`  ${smUrl.split('/').pop()}: ${urls.length} games`);
  }

  console.log(`\nTotal game pages: ${allGameUrls.length}`);
  console.log('Scraping game pages...\n');

  const results = [];
  const chunks = [];
  for (let i = 0; i < allGameUrls.length; i += CONCURRENCY) {
    chunks.push(allGameUrls.slice(i, i + CONCURRENCY));
  }

  for (let i = 0; i < chunks.length; i++) {
    console.log(`Chunk ${i + 1}/${chunks.length} (${results.length} games found so far)`);
    await Promise.all(
      chunks[i].map(url => processChunk([url], results))
    );
  }

  results.sort((a, b) => new Date(b.uploadDate) - new Date(a.uploadDate));

  const output = {
    name: "GameBounty",
    downloads: results
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(output, null, 2), 'utf-8');
  console.log(`\nDone! ${results.length} games saved to ${OUTPUT_FILE}`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
