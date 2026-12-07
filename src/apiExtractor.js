/**
 * Utility module for extracting recruiter emails and metadata from:
 * 1. LinkedIn's internal Voyager GraphQL/REST API JSON responses
 * 2. Raw post text blocks
 */

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const IGNORED_DOMAINS = ['example.com', 'linkedin.com', 'sentry.io', 'w3.org'];

function extractEmailsFromText(text) {
  if (!text || typeof text !== 'string') return [];
  const matches = text.match(EMAIL_REGEX) || [];
  const cleaned = matches
    .map((e) => e.toLowerCase().replace(/[.,;:!?)\]]+$/, ''))
    .filter((email) => {
      const domain = email.split('@')[1];
      return domain && !IGNORED_DOMAINS.includes(domain);
    });
  return [...new Set(cleaned)];
}

/**
 * Parses LinkedIn Voyager API JSON payloads captured during network interception
 */
function parseVoyagerApiResponse(rawJsonText) {
  const extracted = [];
  if (!rawJsonText) return extracted;

  try {
    const emails = extractEmailsFromText(rawJsonText);
    if (emails.length === 0) return extracted;

    for (const email of emails) {
      extracted.push({
        email,
        recruiterName: 'Recruiter (Voyager API)',
        recruiterHeadline: 'US IT Staffing / Bench Sales',
        profileUrl: '',
        postUrl: '',
        matchedKeywords: ['API Extracted'],
        snippet: 'Extracted directly from LinkedIn Voyager GraphQL API payload.',
        source: 'LinkedIn Voyager API',
        extractedAt: new Date().toISOString(),
      });
    }
  } catch (_) {
    // Fallback silently if payload is malformed
  }

  return extracted;
}

module.exports = {
  extractEmailsFromText,
  parseVoyagerApiResponse,
};
