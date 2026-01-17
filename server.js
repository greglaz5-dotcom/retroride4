import express from 'express';
import cors from 'cors';
import NodeCache from 'node-cache';
import fetch from 'node-fetch';
import * as cheerio from 'cheerio';
import Parser from 'rss-parser';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Cache listings for 15 minutes
const cache = new NodeCache({ stdTTL: 900 });

app.use(cors());
app.use(express.json());

// Serve static frontend files
app.use(express.static(join(__dirname, 'public')));

// Popular 90s MTB brands
const BRANDS_90S = [
  'Klein', 'Yeti', 'GT', 'Specialized Stumpjumper', 'Trek 950',
  'Ritchey', 'Bontrager', 'Salsa', 'Bridgestone', 'Kona',
  'Marin', 'Santa Cruz', 'Rocky Mountain', 'Cannondale', 'Fat Chance',
  'Ibis', 'Proflex', 'Manitou', 'Gary Fisher', 'Schwinn Homegrown'
];

// Keywords for modern upgrades
const MODERN_UPGRADE_KEYWORDS = [
  '1x', 'dropper', 'tubeless', 'hope', 'paul components', 'white industries',
  'chris king', 'velocity', 'maxxis', 'rebuilt', 'restored', 'upgraded',
  'modern', 'refresh', 'new components', 'new drivetrain', 'restomod'
];

function detectModernBuild(title, description = '') {
  const text = `${title} ${description}`.toLowerCase();
  return MODERN_UPGRADE_KEYWORDS.some(keyword => text.includes(keyword.toLowerCase()));
}

function enrichListing(listing) {
  return {
    ...listing,
    isModernBuild: detectModernBuild(listing.title, listing.description),
    decade: '90s'
  };
}

// ============ SCRAPERS ============

// eBay Scraper
async function searchEbay(query, isDE = false) {
  const baseUrl = isDE ? 'https://www.ebay.de/sch/i.html' : 'https://www.ebay.com/sch/i.html';
  const searchQuery = `${query} vintage 90s mountain bike`;
  
  const params = new URLSearchParams({
    _nkw: searchQuery,
    _sacat: '177831',
    LH_TitleDesc: '1',
    _sop: '10'
  });

  try {
    const response = await fetch(`${baseUrl}?${params}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });

    if (!response.ok) return [];

    const html = await response.text();
    const $ = cheerio.load(html);
    const listings = [];

    $('.s-item__wrapper').each((i, el) => {
      if (i === 0) return;

      const $item = $(el);
      const title = $item.find('.s-item__title').text().trim();
      const priceText = $item.find('.s-item__price').text().trim();
      const link = $item.find('.s-item__link').attr('href');
      const image = $item.find('.s-item__image-img').attr('src');
      const location = $item.find('.s-item__location').text().replace('from ', '').trim();

      const priceMatch = priceText.match(/[\d,.]+/);
      const price = priceMatch ? parseFloat(priceMatch[0].replace(/,/g, '')) : 0;
      const currency = priceText.includes('€') ? 'EUR' : 'USD';

      if (title && title !== 'Shop on eBay' && link) {
        listings.push({
          id: `ebay-${Buffer.from(link).toString('base64').slice(0, 20)}`,
          title, price, currency,
          location: location || (isDE ? 'Germany' : 'USA'),
          url: link, image: image || null,
          source: 'eBay',
          date: new Date().toISOString(),
          description: ''
        });
      }
    });

    return listings;
  } catch (error) {
    console.error(`eBay error:`, error.message);
    return [];
  }
}

async function fetchEbayListings(brands) {
  const allListings = [];
  const brandsToSearch = brands.slice(0, 5);
  
  for (const brand of brandsToSearch) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const listings = await searchEbay(brand);
    allListings.push(...listings);
  }

  const seen = new Set();
  return allListings.filter(listing => {
    const key = listing.title.toLowerCase().slice(0, 50);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Pinkbike Scraper
async function fetchPinkbikeListings() {
  const listings = [];
  const searchTerms = ['vintage', 'retro', '90s'];
  
  for (const term of searchTerms) {
    try {
      await new Promise(resolve => setTimeout(resolve, 300));
      
      const params = new URLSearchParams({
        q: `${term} mountain bike`,
        category: '2',
        region: '3'
      });

      const response = await fetch(`https://www.pinkbike.com/buysell/list/?${params}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      });

      if (!response.ok) continue;

      const html = await response.text();
      const $ = cheerio.load(html);

      $('.bsitem').each((i, el) => {
        const $item = $(el);
        const $link = $item.find('.bsitem-title a');
        const title = $link.text().trim();
        const url = $link.attr('href');
        const priceText = $item.find('.bsitem-price').text().trim();
        const location = $item.find('.bsitem-location').text().trim();
        const image = $item.find('.bsitem-photo img').attr('src');

        const priceMatch = priceText.match(/[\d,.]+/);
        const price = priceMatch ? parseFloat(priceMatch[0].replace(/,/g, '')) : 0;
        const currency = priceText.includes('€') ? 'EUR' : priceText.includes('£') ? 'GBP' : 'USD';

        if (title && url) {
          listings.push({
            id: `pinkbike-${Buffer.from(url).toString('base64').slice(0, 20)}`,
            title, price, currency,
            location: location || 'Unknown',
            url: url.startsWith('http') ? url : `https://www.pinkbike.com${url}`,
            image: image || null,
            source: 'Pinkbike',
            date: new Date().toISOString(),
            description: ''
          });
        }
      });
    } catch (error) {
      console.error(`Pinkbike error:`, error.message);
    }
  }

  const seen = new Set();
  return listings.filter(l => { if (seen.has(l.url)) return false; seen.add(l.url); return true; });
}

// Craigslist Scraper
async function fetchCraigslistListings() {
  const parser = new Parser();
  const listings = [];
  const cities = [
    { name: 'San Francisco', url: 'sfbay' },
    { name: 'Portland', url: 'portland' },
    { name: 'Denver', url: 'denver' }
  ];

  const brandKeywords = ['klein', 'yeti', 'gt', 'stumpjumper', 'trek', 'ritchey', 'kona', 'marin', 'cannondale', 'gary fisher'];
  const eraKeywords = ['vintage', 'retro', '90s', '1990', '1991', '1992', '1993', '1994', '1995', '1996', '1997', '1998', '1999'];

  for (const city of cities) {
    try {
      await new Promise(resolve => setTimeout(resolve, 500));
      const rssUrl = `https://${city.url}.craigslist.org/search/bia?format=rss&query=vintage+mountain+bike`;
      
      const response = await fetch(rssUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RetroRide/1.0)' }
      });

      if (!response.ok) continue;
      const xml = await response.text();
      if (xml.includes('blocked')) continue;

      const feed = await parser.parseString(xml);
      
      for (const item of feed.items || []) {
        const title = item.title || '';
        const lower = title.toLowerCase();
        const hasBrand = brandKeywords.some(b => lower.includes(b));
        const hasEra = eraKeywords.some(e => lower.includes(e));
        
        if (hasBrand || hasEra) {
          const priceMatch = title.match(/\$\s*([\d,]+)/);
          listings.push({
            id: `craigslist-${Buffer.from(item.link || '').toString('base64').slice(0, 20)}`,
            title: title.replace(/\$\s*[\d,]+/, '').trim(),
            price: priceMatch ? parseFloat(priceMatch[1].replace(/,/g, '')) : 0,
            currency: 'USD',
            location: city.name,
            url: item.link,
            image: null,
            source: 'Craigslist',
            date: item.isoDate || new Date().toISOString(),
            description: ''
          });
        }
      }
    } catch (error) {
      console.error(`Craigslist error:`, error.message);
    }
  }

  const seen = new Set();
  return listings.filter(l => { if (seen.has(l.url)) return false; seen.add(l.url); return true; });
}

// Kleinanzeigen Scraper
async function fetchKleinanzeigenListings() {
  const listings = [];
  const queries = ['vintage mountainbike', 'retro mtb', '90er mountainbike'];
  const brandKeywords = ['klein', 'yeti', 'gt', 'stumpjumper', 'trek', 'kona', 'cannondale', 'scott'];
  const eraKeywords = ['vintage', 'retro', '90er', '90s', 'klassiker'];

  for (const query of queries.slice(0, 2)) {
    try {
      await new Promise(resolve => setTimeout(resolve, 500));
      const searchUrl = `https://www.kleinanzeigen.de/s-fahrraeder/${encodeURIComponent(query)}/k0c217`;
      
      const response = await fetch(searchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept-Language': 'de-DE,de;q=0.9'
        }
      });

      if (!response.ok) continue;

      const html = await response.text();
      const $ = cheerio.load(html);

      $('article.aditem').each((i, el) => {
        const $item = $(el);
        const $link = $item.find('a.ellipsis');
        const title = $link.text().trim();
        const relativeUrl = $link.attr('href');
        const priceText = $item.find('.aditem-main--middle--price-shipping--price').text().trim();
        const location = $item.find('.aditem-main--top--left').text().trim();

        const lower = title.toLowerCase();
        const hasBrand = brandKeywords.some(b => lower.includes(b));
        const hasEra = eraKeywords.some(e => lower.includes(e));

        if (title && relativeUrl && (hasBrand || hasEra)) {
          const priceMatch = priceText.match(/([\d.]+)\s*€/);
          listings.push({
            id: `kleinanzeigen-${Buffer.from(relativeUrl).toString('base64').slice(0, 20)}`,
            title,
            price: priceMatch ? parseFloat(priceMatch[1].replace(/\./g, '')) : 0,
            currency: 'EUR',
            location: location || 'Germany',
            url: `https://www.kleinanzeigen.de${relativeUrl}`,
            image: null,
            source: 'Kleinanzeigen',
            date: new Date().toISOString(),
            description: ''
          });
        }
      });
    } catch (error) {
      console.error(`Kleinanzeigen error:`, error.message);
    }
  }

  const seen = new Set();
  return listings.filter(l => { if (seen.has(l.url)) return false; seen.add(l.url); return true; });
}

// ============ API ROUTES ============

app.get('/api/listings', async (req, res) => {
  const { brand, minPrice, maxPrice, source, modernOnly, search } = req.query;

  try {
    const cacheKey = 'all_listings';
    let allListings = cache.get(cacheKey);

    if (!allListings) {
      console.log('Fetching fresh listings...');
      
      const results = await Promise.allSettled([
        fetchEbayListings(BRANDS_90S),
        fetchPinkbikeListings(),
        fetchCraigslistListings(),
        fetchKleinanzeigenListings()
      ]);

      allListings = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled' && Array.isArray(result.value)) {
          allListings.push(...result.value.map(enrichListing));
        }
      });

      allListings.sort((a, b) => new Date(b.date) - new Date(a.date));
      cache.set(cacheKey, allListings);
      console.log(`Cached ${allListings.length} listings`);
    }

    let filtered = [...allListings];

    if (brand) filtered = filtered.filter(l => l.title.toLowerCase().includes(brand.toLowerCase()));
    if (minPrice) filtered = filtered.filter(l => l.price >= parseFloat(minPrice));
    if (maxPrice) filtered = filtered.filter(l => l.price <= parseFloat(maxPrice));
    if (source) filtered = filtered.filter(l => l.source.toLowerCase() === source.toLowerCase());
    if (modernOnly === 'true') filtered = filtered.filter(l => l.isModernBuild);
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(l => l.title.toLowerCase().includes(s));
    }

    res.json({ total: filtered.length, listings: filtered, brands: BRANDS_90S });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ error: 'Failed to fetch listings' });
  }
});

app.get('/api/brands', (req, res) => res.json(BRANDS_90S));
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.post('/api/refresh', (req, res) => { cache.flushAll(); res.json({ message: 'Cache cleared' }); });

// SPA fallback
app.get('*', (req, res) => res.sendFile(join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`RetroRide running on port ${PORT}`));
