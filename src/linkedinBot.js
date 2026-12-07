const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const { parseVoyagerApiResponse, extractEmailsFromText } = require('./apiExtractor');

const COOKIES_PATH = path.join(__dirname, '../data/cookies.json');
const JD_URLS_JSON_PATH = path.join(__dirname, '../data/extracted_jd_urls.json');
const JD_URLS_CSV_PATH = path.join(__dirname, '../data/extracted_jd_urls.csv');

function buildSearchUrl(queryText) {
  const encodedQuery = encodeURIComponent(queryText);
  const timeFilter = process.env.TIME_FILTER || 'past-24h';
  return `https://www.linkedin.com/search/results/content/?datePosted=%22${timeFilter}%22&keywords=${encodedQuery}&origin=FACETED_SEARCH&sortBy=%22date_posted%22`;
}

/**
 * Evaluates a LinkedIn post against Mohsin Patel Syed's SQL / Business Analyst profile
 * and assigns a quality tier: 'Best Match', 'Avg Match', or 'Low Match'.
 */
function evaluateCandidateMatch(text = '') {
  const lower = text.toLowerCase();

  const benchSpamPhrases = [
    'on my bench',
    'available on bench',
    'marketing my consultant',
    'hotlist available',
    'share requirements for my consultant',
    'do not contact me for bench sales',
  ];
  const isBenchSpam = benchSpamPhrases.some((phrase) => lower.includes(phrase));

  // Core skills from Mohsin's resume (2 points each)
  const coreSkills = [
    'Business Analyst',
    'Data Analyst',
    'BI Functional Analyst',
    'SQL',
    'Power BI',
    'Tableau',
    'ETL',
    'Data Modeling',
    'KPI',
  ];

  // Secondary skills & domain keywords from Mohsin's resume (1 point each)
  const secondarySkills = [
    'Python',
    'Excel',
    'Healthcare',
    'Biotech',
    'PostgreSQL',
    'Snowflake',
    'Azure',
    'AWS',
    'SSIS',
    'DAX',
    'Power Query',
    'Data Warehousing',
    'Reconciliation',
    'UAT',
    'Jira',
    'Agile',
    'C2C',
    'W2',
  ];

  const matchedCore = coreSkills.filter((kw) => lower.includes(kw.toLowerCase()));
  const matchedSecondary = secondarySkills.filter((kw) => lower.includes(kw.toLowerCase()));

  const score = matchedCore.length * 2 + matchedSecondary.length;
  const allMatched = [...new Set([...matchedCore, ...matchedSecondary])];

  let matchTier = 'Low Match';
  if (score >= 6 || matchedCore.length >= 3) {
    matchTier = 'Best Match';
  } else if (score >= 3 || matchedCore.length >= 2) {
    matchTier = 'Avg Match';
  }

  return {
    isBenchSpam,
    matchTier,
    matchScore: score,
    matchedKeywords: allMatched.length > 0 ? allMatched : ['SQL / Business Analyst', 'C2C'],
  };
}

/**
 * Saves extracted Job Description URLs and match quality breakdown to separate files.
 */
function saveJobDescriptionUrls(leads) {
  const dataDir = path.dirname(JD_URLS_JSON_PATH);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const jdRecords = leads.map((lead) => ({
    matchTier: lead.matchTier || 'Avg Match',
    matchScore: lead.matchScore ?? 0,
    email: lead.email,
    recruiterName: lead.recruiterName,
    postUrl: lead.postUrl,
    matchedKeywords: (lead.matchedKeywords || []).join(', '),
    sourceQuery: lead.source,
    jobDescription: lead.jobDescription || lead.snippet || '',
    extractedAt: lead.extractedAt,
  }));

  fs.writeFileSync(JD_URLS_JSON_PATH, JSON.stringify(jdRecords, null, 2), 'utf-8');

  const headers = [
    'Match Tier',
    'Match Score',
    'Recruiter Email',
    'Recruiter Name',
    'Job Description URL',
    'Matched Skills',
    'Search Query',
    'Extracted At',
  ];

  const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
  const rows = jdRecords.map((r) =>
    [
      r.matchTier,
      r.matchScore,
      r.email,
      r.recruiterName,
      r.postUrl,
      r.matchedKeywords,
      r.sourceQuery,
      r.extractedAt,
    ]
      .map(escapeCsv)
      .join(',')
  );

  fs.writeFileSync(JD_URLS_CSV_PATH, [headers.join(','), ...rows].join('\n'), 'utf-8');
  console.log(`📁 Saved ${jdRecords.length} direct Job Description URLs to:`);
  console.log(`   👉 ${JD_URLS_CSV_PATH}`);
  console.log(`   👉 ${JD_URLS_JSON_PATH}`);
}

async function loginToLinkedIn(page) {
  if (fs.existsSync(COOKIES_PATH)) {
    console.log('🔄 Loading saved session cookies...');
    try {
      const cookies = JSON.parse(fs.readFileSync(COOKIES_PATH, 'utf-8'));
      await page.setCookie(...cookies);
    } catch (_) {}
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });

    if (!page.url().includes('/login') && !page.url().includes('/uas/login')) {
      console.log('✅ Logged in automatically via saved session cookies.');
      return;
    }
    console.log('⚠️ Saved cookies expired. Proceeding with login...');
  }

  console.log('🔐 Navigating to LinkedIn login page...');
  await page.goto('https://www.linkedin.com/login', { waitUntil: 'networkidle2' });

  if (page.url().includes('/login') || page.url().includes('checkpoint') || page.url().includes('challenge')) {
    console.log('\n============================================================');
    console.log('👉 ACTION REQUIRED: Please log in to LinkedIn in the browser window!');
    console.log('⏳ Waiting up to 60 seconds for you to complete login...');
    console.log('============================================================\n');

    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      if (!page.url().includes('/login') && !page.url().includes('checkpoint') && !page.url().includes('challenge')) {
        console.log('✅ Login detected successfully!');
        break;
      }
    }
  }

  try {
    const currentCookies = await page.cookies();
    fs.writeFileSync(COOKIES_PATH, JSON.stringify(currentCookies, null, 2));
    console.log('✅ Session cookies successfully cached.');
  } catch (_) {}
}

/**
 * Clicks the Three-Dots menu on a specific card (by data-scraper-card-id) and reads "Copy link to post" from clipboard.
 */
async function copyPostUrlViaThreeDots(page, cardId) {
  try {
    const clickedMenu = await page.evaluate((id) => {
      const card = document.querySelector(`[data-scraper-card-id="${id}"]`);
      if (!card) return false;
      card.scrollIntoView({ behavior: 'instant', block: 'center' });

      // Find the three-dots control menu button inside the card
      const menuBtn =
        card.querySelector(
          'button[aria-label*="control menu"], button[aria-label*="Open control menu"], button.feed-shared-control-menu__trigger'
        ) ||
        Array.from(card.querySelectorAll('button')).find((b) => {
          const label = (b.getAttribute('aria-label') || '').toLowerCase();
          return label.includes('control menu') || label.includes('more actions');
        });

      if (menuBtn) {
        menuBtn.click();
        return true;
      }
      return false;
    }, cardId);

    if (!clickedMenu) return '';
    await new Promise((r) => setTimeout(r, 600));

    // Clear clipboard and click "Copy link to post"
    await page.evaluate(async () => {
      try {
        await navigator.clipboard.writeText('');
      } catch (_) {}
      const menuItems = Array.from(
        document.querySelectorAll('div[role="button"], li button, div.artdeco-dropdown__item, span')
      );
      const copyBtn = menuItems.find((el) => {
        const txt = (el.innerText || '').trim().toLowerCase();
        return txt === 'copy link to post' || txt === 'copy link';
      });
      if (copyBtn) copyBtn.click();
    });

    await new Promise((r) => setTimeout(r, 500));

    const copiedUrl = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch (_) {
        return '';
      }
    });

    if (copiedUrl && copiedUrl.startsWith('http')) {
      return copiedUrl.split('?')[0];
    }
  } catch (_) {}
  return '';
}

async function runLinkedInScraper({ maxScrolls = 20 } = {}) {
  const browser = await puppeteer.launch({
    headless: false,
    defaultViewport: { width: 1366, height: 850 },
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-notifications'],
  });

  const leadsMap = new Map();
  let isSearching = false;

  try {
    const context = browser.defaultBrowserContext();
    await context.overridePermissions('https://www.linkedin.com', ['clipboard-read', 'clipboard-write']);

    const page = await browser.newPage();
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    );

    // Intercept Voyager API responses and extract exact activity URNs when present
    page.on('response', async (response) => {
      if (!isSearching) return;
      const url = response.url();
      if (url.includes('/voyager/api/graphql') || url.includes('/voyager/api/search/')) {
        try {
          const text = await response.text();
          const apiLeads = parseVoyagerApiResponse(text);
          for (const lead of apiLeads) {
            if (lead.postUrl && lead.postUrl.includes('/feed/update/') && leadsMap.has(lead.email)) {
              const existing = leadsMap.get(lead.email);
              if (!existing.postUrl || existing.postUrl.includes('/search/results/')) {
                existing.postUrl = lead.postUrl;
              }
            }
          }
        } catch (_) {}
      }
    });

    await loginToLinkedIn(page);
    isSearching = true;

    const searchQueries = [
      'Business Analyst SQL C2C',
      'Data Analyst Power BI C2C',
      'SQL Business Analyst W2',
      'Healthcare Data Analyst C2C',
      'Power BI Developer SQL C2C',
      'Data Analyst C2C Requirement',
    ];

    const scrollsPerQuery = Math.max(3, Math.ceil(maxScrolls / searchQueries.length));

    for (const queryText of searchQueries) {
      const searchUrl = buildSearchUrl(queryText);
      console.log(`\n🔍 Searching keywords: "${queryText}"`);
      console.log(`   URL: ${searchUrl}`);

      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await new Promise((r) => setTimeout(r, 5000));

      for (let i = 1; i <= scrollsPerQuery; i++) {
        // 1. Expand all "... more" / "…more" buttons (handles spaces before "more")
        await page.evaluate(() => {
          const candidates = Array.from(
            document.querySelectorAll(
              'button, span[role="button"], .feed-shared-inline-show-more-text__see-more-less-toggle'
            )
          );
          candidates.forEach((btn) => {
            const txt = (btn.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
            if (/^(\.\.\.|…)?\s*(see\s+)?more$/.test(txt)) {
              try {
                btn.click();
              } catch (_) {}
            }
          });
        });

        await new Promise((r) => setTimeout(r, 1800));

        // 2. Locate every post card on the page (supports both classic & new LinkedIn search DOM)
        const domPosts = await page.evaluate(() => {
          const results = [];
          const seenElements = new Set();

          const rawContainers = Array.from(
            document.querySelectorAll(
              'div.feed-shared-update-v2, li.reusable-search__result-container, div[data-urn^="urn:li:"], div[data-chameleon-result-urn^="urn:li:"], div[data-view-name="feed-full-update"], article'
            )
          );

          // Also find cards by walking up from any "/in/" actor link in the main feed if needed
          const actorLinks = Array.from(document.querySelectorAll('main a[href*="/in/"]'));
          actorLinks.forEach((a) => {
            const card =
              a.closest('li') ||
              a.closest('div[data-urn]') ||
              a.closest('div[data-view-name]') ||
              a.parentElement?.parentElement?.parentElement?.parentElement;
            if (card && !rawContainers.includes(card)) {
              rawContainers.push(card);
            }
          });

          rawContainers.forEach((post, idx) => {
            if (!post || seenElements.has(post)) return;
            seenElements.add(post);

            const postText = (post.innerText || '').trim();
            if (!postText || !postText.includes('@')) return;

            const cardId = `card-${idx}-${Date.now()}`;
            post.setAttribute('data-scraper-card-id', cardId);

            // Extract Recruiter Name & Profile Link
            const profileLinkEl = post.querySelector('a[href*="/in/"]');
            const authorNameEl = post.querySelector(
              '.update-components-actor__title span[aria-hidden="true"], .update-components-actor__name span[aria-hidden="true"], a[href*="/in/"] span[aria-hidden="true"], a[href*="/in/"]'
            );
            const authorDescEl = post.querySelector(
              '.update-components-actor__description span[aria-hidden="true"], .update-components-actor__sub-description'
            );

            // Layer 1 & 2: Extract URN or direct permalink from attributes or outerHTML
            let resolvedPostUrl = '';
            const html = post.outerHTML || '';
            const urnMatch =
              html.match(/urn:li:(?:activity|ugcPost|share):\d{18,20}/) ||
              (post.closest('[data-urn]')?.getAttribute('data-urn') || '').match(
                /urn:li:(?:activity|ugcPost|share):\d{18,20}/
              );

            if (urnMatch) {
              resolvedPostUrl = `https://www.linkedin.com/feed/update/${urnMatch[0]}/`;
            } else {
              const directLink = post.querySelector('a[href*="/feed/update/"], a[href*="/posts/"]');
              if (directLink && directLink.href) {
                resolvedPostUrl = directLink.href.split('?')[0];
              }
            }

            let recruiterName = authorNameEl
              ? authorNameEl.innerText.trim().split('\n')[0].replace(/\s*•.*$/, '').trim()
              : 'US IT Recruiter';
            if (!recruiterName || recruiterName.length > 60) recruiterName = 'US IT Recruiter';

            results.push({
              cardId,
              recruiterName,
              recruiterHeadline: authorDescEl ? authorDescEl.innerText.trim().split('\n')[0] : 'US IT Recruiter',
              profileUrl: profileLinkEl ? profileLinkEl.href.split('?')[0] : '',
              postUrl: resolvedPostUrl,
              postText,
            });
          });

          return results;
        });

        for (const item of domPosts) {
          const emails = extractEmailsFromText(item.postText);
          if (emails.length === 0) continue;

          const evalResult = evaluateCandidateMatch(item.postText);
          if (evalResult.isBenchSpam) {
            console.log(`⏭️ Skipping bench/warning post from ${item.recruiterName}`);
            continue;
          }

          // Layer 3: If DOM did not expose the URN, use the Three-Dots "Copy link to post" button!
          let finalPostUrl = item.postUrl;
          if (!finalPostUrl) {
            finalPostUrl = await copyPostUrlViaThreeDots(page, item.cardId);
          }

          for (const email of emails) {
            if (!leadsMap.has(email)) {
              leadsMap.set(email, {
                email,
                recruiterName: item.recruiterName,
                recruiterHeadline: item.recruiterHeadline,
                profileUrl: item.profileUrl,
                postUrl: finalPostUrl || item.profileUrl || searchUrl,
                matchTier: evalResult.matchTier,
                matchScore: evalResult.matchScore,
                matchedKeywords: evalResult.matchedKeywords,
                jobDescription: item.postText,
                snippet: item.postText.replace(/\s+/g, ' ').slice(0, 220) + '...',
                source: `LinkedIn Search (${queryText})`,
                extractedAt: new Date().toISOString(),
              });
              console.log(
                `🎯 [${evalResult.matchTier}] ${email} (${item.recruiterName}) -> ${
                  finalPostUrl || 'Profile Link'
                }`
              );
            }
          }
        }

        console.log(
          `📜 [${queryText}] Batch ${i}/${scrollsPerQuery} (${domPosts.length} email cards | ${leadsMap.size} quality leads extracted)`
        );

        await page.evaluate(() => {
          window.scrollBy(0, window.innerHeight * 2);
          const mainScroll = document.querySelector('main, .scaffold-layout__main');
          if (mainScroll) mainScroll.scrollBy(0, 1200);
        });

        await new Promise((r) => setTimeout(r, 3000));
      }
    }

    const sortedLeads = Array.from(leadsMap.values()).sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));

    const bestCount = sortedLeads.filter((l) => l.matchTier === 'Best Match').length;
    const avgCount = sortedLeads.filter((l) => l.matchTier === 'Avg Match').length;
    const lowCount = sortedLeads.filter((l) => l.matchTier === 'Low Match').length;
    console.log(
      `\n📊 QUALITY BREAKDOWN: 🔥 Best Match: ${bestCount} | ⚡ Avg Match: ${avgCount} | ⚠️ Low Match: ${lowCount}`
    );

    saveJobDescriptionUrls(sortedLeads);

    return sortedLeads;
  } finally {
    await browser.close();
  }
}

module.exports = {
  runLinkedInScraper,
  buildSearchUrl,
  evaluateCandidateMatch,
};